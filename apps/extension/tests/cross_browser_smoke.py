# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Share a real, disposable Yopo daemon between Chromium and Firefox MV3.

Build both extensions first. See management_smoke.py and firefox_smoke.py for
the binary overrides. Both disposable copies lack nativeMessaging permission.
Only native transport is redirected, using the test executable's framed stdin.
"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from queue import Queue
import secrets
import tempfile
from threading import Event, Thread
import time
from unittest.mock import patch

from playwright.sync_api import sync_playwright

import firefox_smoke
from management_smoke import ROOT, daemon, isolated_copy, move, profile, verify_daemon, verify_profile


# As in firefox_smoke.py, run our assertions in the disposable extension page.
# GeckoDriver cannot execute WebDriver scripts inside privileged pages.
RELAY = """
async (message) => {
  const response = await fetch(RELAY_URL, {
    method:'POST', credentials:'omit', redirect:'error', body:JSON.stringify(message),
  })
  if (!response.ok) throw Error('Test relay failed: ' + response.status)
  const answer = await response.json()
  if (message.phase && !answer.ok) throw Error('Test timed out at ' + message.phase)
  return answer
}
"""

FIREFOX_HOST = """
(() => {
  const relay = RELAY_FUNCTION
  browser.runtime.sendNativeMessage = async (name, request) => {
    if (name !== 'app.yopo.native') throw Error('Unexpected native host')
    return relay({request})
  }
  browser.runtime.connectNative = () => ({
    onMessage:{addListener(){}}, onDisconnect:{addListener(){}}, postMessage(){}, disconnect(){}
  })
  browser.runtime.onInstalled.addListener(() =>
    browser.tabs.create({url:browser.runtime.getURL('/popup.html')}))
})()
"""

FIREFOX_POPUP = """
(async () => {
  const relay = RELAY_FUNCTION
  const check = (ok, msg) => { if (!ok) throw Error(msg) }
  const query = selector => document.querySelector(selector)
  const delay = () => new Promise(resolve => setTimeout(resolve, 40))
  async function wait(selector) {
    for(let i=0;i<300;i++) {
      const error=query('#error:not([hidden])')
      if (error) throw Error(error.innerText)
      if (query('#loading[hidden]') && query(selector)) return query(selector)
      await delay()
    }
    throw Error('Missing ' + selector)
  }
  async function click(selector) {
    (await wait(selector + ':enabled')).click()
    await delay()
    await wait('#loading[hidden]')
  }
  const bar='toolbar_____'
  const original=(await browser.bookmarks.getChildren(bar)).map(n=>n.id)
  const titles=['Code','Nested','Alpha','Beta','Docs','Chat','Work']
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  const ids={}
  async function verify(space, moved, added=false) {
    const {result:s}=await browser.runtime.sendMessage({cmd:'status'})
    check(s.active===space && !s.problem && !s.pending && !s.paused && !s.missing.length, JSON.stringify(s))
    const all=[]
    const visit=n=>{ all.push(n); n.children?.forEach(visit) }
    visit((await browser.bookmarks.getTree())[0])
    check(!all.some(n=>n.title==='Private'),'Unselected Chrome pin leaked')
    for(const title of [...titles,...(added?['GeckoLink']:[])]) {
      const matches=all.filter(n=>n.title===title)
      check(matches.length===1, title+' appears '+matches.length+' times')
      ids[title] ??= matches[0].id
      check(matches[0].id===ids[title], title+' was recreated')
    }
    const children=id=>all.filter(n=>n.parentId===id)
    const toolbar=children(bar)
    check(original.every(id=>toolbar.some(n=>n.id===id)), 'Original Firefox pin moved')
    const managed=toolbar.filter(n=>!original.includes(n.id)).map(n=>n.title).sort()
    const expected=['Code']
    if (space==='work') expected.push('Work')
    if (space==='home' && moved) expected.push('Beta')
    check(same(managed,expected.sort()),'Firefox toolbar: '+JSON.stringify(managed))
    check(same(children(ids.Code).map(n=>n.title),['Docs','Nested','Chat']),'Folder order changed')
    const nested=added?['Alpha','GeckoLink']:moved?['Alpha']:['Alpha','Beta']
    check(same(children(ids.Nested).map(n=>n.title),nested),'Nested folder differs')
  }

  await click('#preview')
  const select=await wait('#active')
  check(select.options.length===2 && !query('#active option[value=public]'),'Public is not switchable')
  select.value='home'
  select.dispatchEvent(new Event('change',{bubbles:true}))
  check(query('#bind').disabled && !query('#allow-firefox').checked, 'Firefox consent missing')
  query('#allow-firefox').click()
  await click('#bind')
  await wait('#manage')
  await verify('home',false)
  await relay({phase:'bound'})

  await click('#sync')
  await click('#sync')
  await verify('home',true)
  await click('#spaces button[title="工作"]')
  await verify('work',true)
  await browser.bookmarks.create({parentId:ids.Nested,title:'GeckoLink',url:'https://example.org/gecko'})
  await click('#sync')
  await verify('work',true,true)
  await relay({phase:'edited'})
  await click('#sync')
  await verify('work',true,true)
  await click('#spaces button[title="家庭"]')
  await verify('home',true,true)
  await click('#spaces button[title="工作"]')
  await verify('work',true,true)
  return 'PASS'
})().catch(error=>String(error)).then(result=>browser.tabs.create({
  url:CALLBACK + '?result=' + encodeURIComponent(result)
}))
"""


@contextmanager
def firefox(work, host):
    """The random loopback route is available only for this disposable profile."""
    secret = "/" + secrets.token_hex(32)
    phases = Queue()
    gates = {name: Event() for name in ("bound", "edited")}

    class Relay(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            origin = self.headers.get("Origin", "")
            length = int(self.headers.get("Content-Length", 0))
            if self.path != secret or not origin.startswith("moz-extension://") or not 0 < length < 1_000_000:
                return self.send_error(403)
            message = json.loads(self.rfile.read(length))
            if message.get("phase") in gates:
                phase = message["phase"]
                phases.put(phase)
                answer = {"ok": gates[phase].wait(20)}
            else:
                request = message["request"]
                if request["action"] not in ("state", "backup", "apply"):
                    return self.send_error(403)
                answer = host(request)
            body = json.dumps(answer).encode()
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with ThreadingHTTPServer(("127.0.0.1", 0), Relay) as http, ThreadPoolExecutor(max_workers=1) as pool:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{http.server_port}{secret}"
        relay = RELAY.replace("RELAY_URL", json.dumps(url))
        native = FIREFOX_HOST.replace("RELAY_FUNCTION", relay)
        popup = FIREFOX_POPUP.replace("RELAY_FUNCTION", relay)
        # Retain the normal Firefox harness, including its fresh-profile checks
        # and temporary XPI. These patches exist only for this Python process.
        with patch.object(firefox_smoke, "NATIVE_FIXTURE", native), patch.object(firefox_smoke, "POPUP_TEST", popup):
            firefox_dir = work / "gecko"
            firefox_dir.mkdir()
            session = pool.submit(firefox_smoke.exercise, firefox_dir, 3)

            def wait_for(phase, page):
                deadline = time.monotonic() + 40
                while phases.empty():
                    if session.done():
                        session.result()
                        raise AssertionError(f"Firefox exited before {phase}")
                    assert time.monotonic() < deadline, f"Firefox timed out before {phase}"
                    # Service Chromium's exposed native message transport while waiting.
                    page.wait_for_timeout(60)
                assert phases.get_nowait() == phase

            try:
                yield wait_for, gates
                session.result(timeout=40)
            finally:
                for gate in gates.values():
                    gate.set()
                http.shutdown()
                thread.join(timeout=5)


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, work / "chromium", extension, host) as chrome:
            chrome.seed()
            chrome.bind(first=True)
            manager = chrome.open_manager()
            move(manager, chrome, host, "$fixed", "Code", "public")
            library_ids = verify_daemon(host)
            original = verify_profile(chrome, "Work", first=True)
            with firefox(work, host) as (wait_for, gates):
                wait_for("bound", chrome.popup)
                # Firefox chose Home. Chromium must still be in Work.
                assert verify_profile(chrome, "Work", first=True) == original
                move(manager, chrome, host, "public", "Beta", "home")
                assert verify_daemon(host, moved=True) == library_ids
                chrome.switch("家庭")
                gates["bound"].set()
                wait_for("edited", chrome.popup)
                # Firefox switched to Work and inserted a public bookmark.
                chrome.click("#sync")
                chrome.click("#sync")
                tree = chrome.tree()
                assert set(tree["bar"]) == {"Private", "Code", "Beta"}, tree["bar"]
                for title, node_id in original.items():
                    assert [n[1] for n in tree["nodes"] if n[0] == title] == [node_id], title
                assert [n[0] for n in tree["nodes"] if n[2] == original["Nested"]] == ["Alpha", "GeckoLink"]
                assert [n[0] for n in tree["nodes"]].count("GeckoLink") == 1
                gates["edited"].set()
            nodes = host({"action": "state"})["nodes"]
            assert len(nodes) == len(library_ids) + 1
            assert all(n["deletedAt"] is None for n in nodes)
            [gecko] = [n for n in nodes if n["title"] == "GeckoLink"]
            assert gecko["spaceId"] == "public" and gecko["parentId"] == library_ids["Nested"]
    print("PASS: Chromium + Firefox, shared daemon, independent spaces, stable public tree and reverse edit")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-cross-", dir=scratch) as directory:
        path = Path(directory).resolve()
        assert path.parent == scratch.resolve()
        exercise(path)
