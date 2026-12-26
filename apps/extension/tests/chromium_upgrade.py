# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Reload an old unpacked build in place, always in a new disposable profile."""

import json
import os
from pathlib import Path
import shutil
import tempfile

from playwright.sync_api import sync_playwright


PROJECT = Path(__file__).resolve().parents[1]
NEW_BUILD = PROJECT / ".output" / "chrome-mv3"


def exercise(folder, old_build):
    extension = folder / "extension"
    profile = folder / "profile"
    old_manifest = json.loads((old_build / "manifest.json").read_text(encoding="utf8"))
    assert old_manifest["version"].startswith("0.1.")
    shutil.copytree(old_build, extension)
    with sync_playwright() as pw:
        def start():
            ctx = pw.chromium.launch_persistent_context(
                profile, headless=True,
                executable_path=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path,
                args=["--disable-extensions-except=" + str(extension), "--load-extension=" + str(extension),
                      "--disable-sync", "--disable-background-networking"],
            )
            worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
            return ctx, worker

        ctx, worker = start()
        try:
            original = worker.evaluate("""async () => {
              const {bookmarks,storage,runtime}=chrome
              const [root]=await bookmarks.getTree()
              const folder=type=>root.children.find(n=>n.folderType===type).id
              const bar=folder('bookmarks-bar'),other=folder('other')
              await storage.local.set({paused:true})
              const fixed=await bookmarks.create({parentId:bar,title:"Fixed",url:"https://fixed.test/"})
              const store=await bookmarks.create({parentId:other,title:"Yopo"})
              const home=await bookmarks.create({parentId:store.id,title:"Home"})
              const work=await bookmarks.create({parentId:store.id,title:"Work"})
              const archive=await bookmarks.create({parentId:store.id,title:"Archive"})
              const binding={clientId:"test-profile",active:"work",fixed:[fixed.id],bar,other,store:store.id,
                archive:archive.id,links:[],spaces:[{id:"work",name:"Work",folder:work.id},
                  {id:"home",name:"Home",folder:home.id}]}
              const after={id:"new",type:"bookmark",spaceId:"home",title:"offline",url:"https://offline.test/",
                sort:1,parentId:null,deletedAt:null}
              const outbox=[{action:"apply",clientId:binding.clientId,id:"pending",changes:[{before:null,after}]}]
              await storage.local.set({binding,outbox,revision:27,available:binding.spaces,
                initialBackup:{at:123,bar:root.children.find(n=>n.id===bar),binding}})
              return {id:runtime.id, data:await storage.local.get(null),
                children:(await bookmarks.getChildren(bar)).map(n=>n.id)}
            }""")
        finally:
            ctx.close()
        shutil.copytree(NEW_BUILD, extension, dirs_exist_ok=True)
        ctx, worker = start()
        try:
            assert worker.evaluate("chrome.runtime.id") == original["id"]
            assert worker.evaluate("chrome.runtime.onMessage.hasListeners()")
            page = ctx.new_page()
            page.goto(worker.url.rsplit("/",1)[0]+"/popup.html")
            page.locator("#loading").wait_for(state="hidden", timeout=12000)
            if not page.locator("#manage").is_visible():
                raise AssertionError(page.locator("body").inner_text())
            page.locator("#manage").wait_for(timeout=10000)
            state = worker.evaluate("""async () => {
              const data=await chrome.storage.local.get(null)
              return {id:chrome.runtime.id,data,
                children:(await chrome.bookmarks.getChildren(data.binding.bar)).map(n=>n.id)}
            }""")
            assert state == original, "Extension ID, queue, binding, backup or native IDs changed"
            assert worker.evaluate("chrome.runtime.getManifest().version") == json.loads(
                (NEW_BUILD / "manifest.json").read_text(encoding="utf8"))["version"]
            assert page.locator("#pause").inner_text() == "继续"
            print("PASS: unpacked in-place upgrade retains ID, bookmarks, binding, pause, offline queue and backup")
        finally:
            ctx.close()


if __name__ == "__main__":
    scratch=PROJECT.parents[1]/"work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        exercise(Path(tmp).resolve(), Path(os.environ["YOPO_OLD_EXTENSION"]).resolve())
