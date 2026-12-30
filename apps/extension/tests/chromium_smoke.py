# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Optional end-to-end test. No registry changes, user profile or external requests.

Chromium's registry-based lookup is substituted, and watch notifications
are disabled for this test of the request-response path. The real popup,
service worker, bookmark/storage APIs, native frame codec and daemon are used.
"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

from playwright.sync_api import sync_playwright
from scope_change_smoke import isolated_copy


PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT.parents[1]
EXE = "yopo.exe" if os.name == "nt" else "yopo"


def exercise(work):
    # Even a restarted worker must not contact the installed user's Host.
    extension = isolated_copy(work)
    built = Path(os.environ.get("YOPO_TEST_BIN", ROOT / "target" / "debug" / EXE))
    exe = shutil.copy2(built, work / EXE)
    data = work / "data"
    env = {**os.environ, "YOPO_PORT": "0", "YOPO_DATA_DIR": str(data)}

    def invoke(*args, payload=None, check=True):
        return subprocess.run(
            [exe, *args],
            env=env,
            input=payload,
            capture_output=True,
            check=check,
            timeout=15,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    def host(message):
        raw = json.dumps(message).encode()
        frame = len(raw).to_bytes(4, sys.byteorder) + raw
        with subprocess.Popen(
            [exe, "native"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
        ) as process:
            process.stdin.write(frame)
            process.stdin.close()
            size = process.stdout.read(4)
            assert len(size) == 4
            result = process.stdout.read(int.from_bytes(size, sys.byteorder))
            assert process.wait(timeout=10) == 0
            return json.loads(result)

    def stop():
        invoke("stop", check=False)
        for _ in range(100):
            if not (data / "session.json").exists():
                return
            time.sleep(0.05)
        raise RuntimeError("Test daemon did not stop")

    def click(selector):
        page.locator(selector).click()
        page.locator("#loading").wait_for(state="hidden")

    try:
        assert host({"action": "open"})["ok"]
        seed = dict(
            id=str(uuid.uuid4()), title="NAS", spaceId="home", parentId=None, deletedAt=None,
            type="bookmark", url="https://example.org/nas", sort=1,
        )
        assert host({
            "action": "apply", "id": str(uuid.uuid4()), "clientId": "test",
            "changes": [{"before": None, "after": seed}],
        })["ok"]
        with sync_playwright() as p:
            context = p.chromium.launch_persistent_context(
                work / "profile",
                executable_path=os.getenv("YOPO_TEST_CHROMIUM") or p.chromium.executable_path,
                headless=True,
                args=[
                    "--disable-extensions-except=" + str(extension),
                    "--load-extension=" + str(extension),
                    "--disable-sync",
                    "--disable-background-networking",
                ],
            )
            try:
                worker = context.service_workers[0] if context.service_workers else context.wait_for_event(
                    "serviceworker", timeout=10000
                )
                page = context.new_page()
                page.set_default_timeout(10000)
                page.expose_function("sendNativeFrame", host)
                page.goto(worker.url.rsplit("/", 1)[0] + "/popup.html")
                page.evaluate("""() => {
                  chrome.runtime.onMessage.addListener((message,sender,answer)=>{
                    if (!message.testNativeFrame) return false
                    window.sendNativeFrame(message.testNativeFrame).then(reply=>{
                      // A switch can also trigger trailing bookmark events. Wait for
                      // the exact offline edit, not an earlier queued operation.
                      if (reply.status==='queued' && message.testNativeFrame.changes?.some(
                          c=>c.after.title==='News' && c.after.spaceId==='home')) {
                        window.inboxAccepted=message.testNativeFrame.id
                      }
                      answer(reply)
                    })
                    return true
                  })
                }""")
                worker.evaluate("""async () => {
                  if (chrome.runtime.getManifest().permissions.includes('nativeMessaging')) throw Error('Host enabled')
                  chrome.runtime.connectNative=()=>({
                    onDisconnect:{addListener(){}},onMessage:{addListener(){}},
                    postMessage(){},disconnect(){}
                  })
                  chrome.runtime.sendNativeMessage=(name,request)=>{
                    if(name!=='app.yopo.native') throw Error('Unexpected native host')
                    return chrome.runtime.sendMessage({testNativeFrame:request})
                  }
                  const bar=(await chrome.bookmarks.getTree())[0].children.find(n=>n.folderType==='bookmarks-bar')
                  if (bar.syncing!==false || bar.children.length) throw Error('Expected an empty local profile')
                  const create=fields=>chrome.bookmarks.create({parentId:bar.id,...fields})
                  await create({title:'Fixed',url:'https://example.org/fixed'})
                  const folder=await create({title:'Code'})
                  await create({parentId:folder.id,title:'GitLab',url:'https://example.org/gitlab'})
                  await create({title:'Chat',url:'https://example.org/chat'})
                }""")

                def bar():
                    return worker.evaluate("""async () => (await chrome.bookmarks.getTree())[0]
                        .children.find(n=>n.folderType==='bookmarks-bar').children.map(n=>[n.id,n.title])""")

                original = bar()
                click("#preview")
                page.locator("#active").select_option("work")
                page.locator("#entries input").nth(1).check()
                page.locator("#entries input").nth(2).check()
                click("#bind")
                page.locator("#manage").wait_for()
                assert bar() == original
                click("#spaces button[aria-pressed=false]")
                assert [title for _, title in bar()] == ["Fixed", "NAS"], page.locator("body").inner_text()

                # Simulate a deliberate stop: edits should reach the durable inbox without waking Yopo.
                stop()
                worker.evaluate("""async () => {
                  const bar=(await chrome.bookmarks.getTree())[0].children.find(n=>n.folderType==='bookmarks-bar')
                  await chrome.bookmarks.create({parentId:bar.id,title:'News',url:'https://example.org/news'})
                }""")
                # Wait for the actual queued response before restarting the host.
                # An async predicate can return a truthy Promise before the
                # notification is processed. Status waits behind the event in
                # the worker's serial queue; then check the exact durable ID.
                page.wait_for_function("() => typeof window.inboxAccepted === 'string'")
                assert page.evaluate("""async () => {
                    const {result}=await chrome.runtime.sendMessage({cmd:'status'})
                    const {outbox}=await chrome.storage.local.get('outbox')
                    return Boolean(result.problem && outbox?.some(op=>op.id===window.inboxAccepted))
                }""")
                assert not (data / "session.json").exists()
                assert host({"action": "open"})["ok"]
                state = host({"action": "state"})
                assert {n["title"]: n["spaceId"] for n in state["nodes"]} == {
                    "Code": "work", "GitLab": "work", "Chat": "work", "NAS": "home", "News": "home",
                }, state
                click("#sync")
                click("#spaces button[aria-pressed=false]")
                assert bar() == original, page.locator("body").inner_text()
                assert len(list((data / "native-backups").glob("*.json"))) == 3
                assert len(host({"action": "state"})["nodes"]) == 5
                print("PASS: Chromium onboarding, real native frames, offline recovery, work → home → work")
            finally:
                context.close()
    finally:
        stop()


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-extension-test-",dir=scratch) as temporary:
        path = Path(temporary).resolve()
        assert path.parent == scratch.resolve()
        exercise(path)
