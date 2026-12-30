# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Move a binding to a second unpacked extension ID in one temporary profile."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import tempfile

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


@contextmanager
def target_browser(pw, user_data, extension, host, old_origin, *, same_id=False):
    context = pw.chromium.launch_persistent_context(
        user_data, executable_path=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path,
        headless=True, args=[
            "--disable-extensions-except=" + str(extension), "--load-extension=" + str(extension),
            "--disable-sync", "--disable-background-networking",
        ],
    )
    try:
        context.set_default_timeout(12000)
        worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
        origin = worker.url.rsplit("/", 1)[0]
        assert origin.startswith("chrome-extension://") and (origin == old_origin) == same_id
        popup = context.new_page()
        popup.expose_function("testFrame",host)
        popup.goto(origin + "/popup.html")
        popup.evaluate("""() => {
          chrome.runtime.onMessage.addListener((message, sender, respond)=>{
            if (!message.testFrame || sender.id !== chrome.runtime.id) return false
            window.testFrame(message.testFrame).then(respond)
            return true
          })
        }""")
        worker.evaluate("""async ()=>{
          const api=chrome.runtime
          if (api.getManifest().permissions.includes("nativeMessaging")) throw Error("Unexpected permission")
          if ((await chrome.storage.local.get('binding')).binding) throw Error("Expected a new extension ID")
          api.connectNative=()=>({onDisconnect:{addListener(){}},onMessage:{addListener(){}},postMessage(){},disconnect(){}})
          api.sendNativeMessage=(name,request)=>{
            if(name!=="app.yopo.native")throw Error("Unexpected native host")
            return api.sendMessage({testFrame:request})
          }
          const original={}
          for(const key of ['create','move','remove','removeTree','update']){
            original[key]=chrome.bookmarks[key]
            chrome.bookmarks[key]=async ()=>{throw Error("No bookmark writes allowed in this migration")}
          }
          // Only the recovery-and-resume test enables writes, after verifying a paused binding.
          self.enableTestSync=()=>{
            for(const key of ['create','move','update']) chrome.bookmarks[key]=original[key]
          }
        }""")
        manager=context.new_page()
        manager.goto(origin+"/restore.html")
        yield popup,manager
    finally:
        context.close()


def exercise(work):
    source=isolated_copy(work)
    second=work/"replacement"
    shutil.copytree(source,second)
    assert "key" not in json.loads((source/"manifest.json").read_text(encoding="utf8"))
    user_data=work/"profile"
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw,user_data,source,host) as old:
            old.seed()
            old.bind(first=True)
            origin=old.origin
            old.click("#pause")
            snapshot=old.worker.evaluate("()=>chrome.storage.local.get('binding')")
            with old.context.expect_page() as opened:
                old.popup.locator("#open-restore").click()
            manager=opened.value
            manager.wait_for_url(origin+"/restore.html")
            with manager.expect_download() as download:
                manager.locator("#export-profile").click()
            file=work/"migration.json"
            download.value.save_as(file)
            state=host({"action":"state"})
        # An unrelated profile may not adopt the old binding.
        with target_browser(pw,work/"other",second,host,origin) as (popup,manager):
            manager.locator("#backup-file").set_input_files(file)
            expect(manager.locator("#error")).to_be_visible()
            expect(manager.locator("#apply")).to_have_count(0)
            assert popup.evaluate("async()=>!(await chrome.storage.local.get('binding')).binding")
        # The old worker is no longer running and is excluded from this session.
        with target_browser(pw,user_data,second,host,origin) as (popup,manager):
            manager.locator("#backup-file").set_input_files(file)
            expect(manager.locator("#recovery-preview")).to_be_visible()
            manager.locator("#accept").check()
            expect(manager.locator("#apply")).to_be_disabled()
            manager.locator("#old-disabled").check()
            manager.locator("#apply").click()
            expect(manager.locator("#notice")).to_contain_text("迁移完成")
            result=popup.evaluate("()=>chrome.storage.local.get(['binding','paused'])")
            assert result['paused'] and result['binding']==snapshot['binding']
            popup.reload()
            # The fixture's loopback relay lives in the popup document.
            popup.evaluate("""() => {
              chrome.runtime.onMessage.addListener((message,sender,respond)=>{
                if (!message.testFrame || sender.id !== chrome.runtime.id) return false
                window.testFrame(message.testFrame).then(respond)
                return true
              })
            }""")
            expect(popup.locator("#pause")).to_have_text("继续")
            popup.locator("#pause").click()
            expect(popup.locator("#pause")).to_have_text("暂停")
            expect(popup.locator("#error")).to_be_hidden()
            after=host({"action":"state"})
            assert after['nodes']==state['nodes'] and after['revision']==state['revision']
    print("PASS: same-profile handoff across two actual extension IDs, different profile rejected, no writes")


if __name__ == '__main__':
    scratch=ROOT/"work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-handoff-",dir=scratch) as temp:
        exercise(Path(temp).resolve())
