# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Optional GeckoDriver smoke test for WXT's Firefox MV2 and MV3 builds.

Set YOPO_TEST_FIREFOX and YOPO_GECKODRIVER to executable paths, or put both
on PATH. Run with uv run tests/firefox_smoke.py after building both targets.
Each run uses a fresh temporary Firefox profile. The test archive has no
nativeMessaging permission and mocks only the unavailable native transport.
"""

import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer


EXTENSION = Path(__file__).resolve().parents[1]
SCRATCH = EXTENSION.parents[1] / "work" / "firefox"
ADDON_ID = "yopo@local.yopo.app"

# The original background and popup bundles run unmodified. Firefox deliberately
# prohibits WebDriver script execution in privileged pages, so a test-only script
# exercises the actual popup DOM and reports assertions to a loopback listener.
NATIVE_FIXTURE = """
(() => {
  const nodes = new Map([['nas', {id:'nas', title:'NAS', spaceId:'home', parentId:null,
    type:'bookmark', url:'https://example.org/nas', sort:1, deletedAt:null}]])
  let revision = 1
  browser.runtime.sendNativeMessage = async (host, action) => {
    if (host !== 'app.yopo.native') throw Error('Unexpected host')
    if (action.action === 'state') return {
      ok:true, revision, nextOffset:null, nodes:[...nodes.values()],
      spaces:[{id:'work',name:'Work'}, {id:'home',name:'Home'}],
    }
    if (action.action === 'apply') {
      for (const {after} of action.changes) nodes.set(after.id,after)
      return {ok:true, status:'committed', revision:++revision}
    }
    if (action.action === 'backup') return {ok:true}
    throw Error('Unexpected native operation')
  }
  browser.runtime.connectNative = () => ({
    onDisconnect:{addListener(){}}, onMessage:{addListener(){}}, postMessage(){}, disconnect(){},
  })
  browser.runtime.onInstalled.addListener(() => {
    browser.tabs.create({url:browser.runtime.getURL('/popup.html')})
  })
})()
"""

POPUP_TEST = """
(async () => {
  const query = selector => document.querySelector(selector)
  const check = (condition, label) => { if (!condition) throw Error(label) }
  async function wait(selector) {
    for (let i=0; i<150; i++) {
      const error = query('#error:not([hidden])')
      if (error) throw Error(error.innerText)
      if (query('#loading[hidden]') && query(selector)) return query(selector)
      await new Promise(resolve => setTimeout(resolve,50))
    }
    throw Error('Timed out waiting for ' + selector)
  }
  const toolbar = 'toolbar_____'
  const bar = async () => (await browser.bookmarks.getChildren(toolbar)).map(n => [n.id,n.title])
  const entry = fields => browser.bookmarks.create({parentId:toolbar,...fields})
  await wait('#preview')
  const original = await bar()
  const fixed = await entry({title:'Fixed',url:'https://example.org/fixed'})
  const folder = await entry({title:'Code'})
  const child = await entry({parentId:folder.id,title:'GitLab',url:'https://example.org/gitlab'})
  const chat = await entry({title:'Chat',url:'https://example.org/chat'})
  const before = await bar()
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
  query('#preview').click()
  await wait('#setup')
  check(query('#scope').value === 'firefox', 'Firefox toolbar not recognised')
  check(query('#firefox-warning') && query('#bind').disabled, 'missing Firefox consent gate')
  check(same(await bar(), before), 'preview modified bookmarks')
  for (const item of [folder,chat]) {
    const box = query('#entries input[value="' + item.id + '"]')
    check(box && !box.disabled, 'missing selectable ' + item.title)
    box.click()
  }
  query('#allow-firefox').click()
  await wait('#bind:enabled')
  query('#bind').click()
  await wait('#spaces button[title=Work][aria-pressed=true]')
  check(same(await bar(),before),'binding changed toolbar')
  query('#spaces button[title=Home]').click()
  await wait('#spaces button[title=Home][aria-pressed=true]')
  const home = await bar()
  check(same(home.slice(0,-1), [...original,[fixed.id,fixed.title]]) &&
    home.at(-1)[1] === 'NAS', 'bad home projection: '+JSON.stringify(home))
  query('#spaces button[title=Work]').click()
  await wait('#spaces button[title=Work][aria-pressed=true]')
  check(same(await bar(),before), 'bookmark IDs or order changed')
  const [restored] = await browser.bookmarks.get(child.id)
  check(restored.parentId === folder.id && restored.url === child.url, 'nested bookmark changed')
  return 'PASS'
})().catch(error=>String(error)).then(result=>browser.tabs.create({
  url:CALLBACK + '?result=' + encodeURIComponent(result)
}))
"""


def archive(work, version, callback):
    output = EXTENSION / ".output" / f"firefox-mv{version}"
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf8"))
    assert manifest["manifest_version"] == version
    assert manifest["browser_specific_settings"]["gecko"]["id"] == ADDON_ID
    assert manifest["action" if version == 3 else "browser_action"]["default_popup"] == "popup.html"
    manifest["permissions"].remove("nativeMessaging")
    manifest["background"]["scripts"].insert(0, "native-fixture.js")
    addon = work / "smoke.xpi"
    with zipfile.ZipFile(addon, "w") as package:
        for path in output.rglob("*"):
            if path.is_file() and path.name not in ("manifest.json", "popup.html"):
                package.write(path, path.relative_to(output))
        package.writestr("manifest.json", json.dumps(manifest))
        package.writestr("native-fixture.js", NATIVE_FIXTURE)
        package.writestr("popup-test.js", POPUP_TEST.replace("CALLBACK", json.dumps(callback)))
        html = (output / "popup.html").read_text(encoding="utf8")
        package.writestr("popup.html", html.replace("</body>", '<script src="popup-test.js"></script></body>'))
    return addon


def exercise(work, version):
    token = "/" + secrets.token_hex(16)
    results = []

    class Result(BaseHTTPRequestHandler):
        def do_GET(self):
            url = urllib.parse.urlsplit(self.path)
            if url.path == token:
                results.extend(urllib.parse.parse_qs(url.query).get("result", []))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    driver = os.getenv("YOPO_GECKODRIVER") or shutil.which("geckodriver")
    if not driver:
        raise RuntimeError("Provide YOPO_GECKODRIVER or install geckodriver on PATH")
    options = {"args": ["-headless", "-no-remote"]}
    if os.getenv("YOPO_TEST_FIREFOX"):
        options["binary"] = os.environ["YOPO_TEST_FIREFOX"]
    http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def command(method, path, payload=None):
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}", method=method,
            data=None if payload is None else json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with http.open(req, timeout=60) as response:
                return json.load(response)["value"]
        except urllib.error.HTTPError as error:
            raise RuntimeError(error.read().decode()) from error

    with HTTPServer(("127.0.0.1", 0), Result) as callback:
        addon = archive(work, version, f"http://127.0.0.1:{callback.server_port}{token}")
        proc = subprocess.Popen(
            [driver, "--host", "127.0.0.1", "--port", str(port), "--profile-root", str(work)],
            cwd=work, env={**os.environ, "TMP": str(work), "TEMP": str(work)},
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        session = None
        try:
            for _ in range(5):
                if proc.poll() is not None:
                    raise RuntimeError("GeckoDriver exited unexpectedly")
                try:
                    if command("GET", "/status")["ready"]:
                        break
                except urllib.error.URLError:
                    time.sleep(0.1)
            info = command("POST", "/session", {"capabilities": {"alwaysMatch": {
                "browserName": "firefox", "acceptInsecureCerts": False, "moz:firefoxOptions": options,
            }}})
            session = "/session/" + info["sessionId"]
            caps = info["capabilities"]
            assert Path(caps["moz:profile"]).resolve().is_relative_to(work)
            installed = command("POST", session + "/moz/addon/install", {"temporary": True, "path": str(addon)})
            assert installed == ADDON_ID
            callback.timeout = 30
            callback.handle_request()
            if results != ["PASS"]:
                raise RuntimeError(f"Firefox MV{version}: {results or 'no popup response'}")
            print(f"PASS: Firefox {caps['browserVersion']} MV{version}, popup, preview, consent, bind, work → home → work")
        finally:
            try:
                if session:
                    command("DELETE", session)
            finally:
                proc.terminate()
                proc.wait(timeout=10)


if __name__ == "__main__":
    SCRATCH.mkdir(exist_ok=True, parents=True)
    for version in (2, 3):
        with tempfile.TemporaryDirectory(dir=SCRATCH) as directory:
            exercise(Path(directory).resolve(), version)
