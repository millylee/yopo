# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Prove the optional dashboard reads only the local profile, with no host."""

import json
import os
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, isolated_copy


def exercise(work):
    ext = isolated_copy(work)
    path = ext / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf8"))
    assert "chrome_url_overrides" not in manifest
    assert manifest["options_ui"]["page"] == "options.html"
    manifest["chrome_url_overrides"] = {"newtab": "dashboard.html"}
    path.write_text(json.dumps(manifest), encoding="utf8")
    with sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            work / "profile", headless=True, executable_path=os.getenv("YOPO_TEST_CHROMIUM"),
            args=["--disable-extensions-except=" + str(ext), "--load-extension=" + str(ext),
                  "--disable-background-networking", "--disable-sync"])
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            origin = worker.url.rsplit("/", 1)[0]
            calls = []
            context.on("request", lambda req: calls.append(req.url) if req.url.startswith(("http:", "https:")) else None)
            await_data = """async () => {
              if (chrome.runtime.getManifest().permissions.includes("nativeMessaging")) throw Error("real host")
              const spaces=[{id:'work',name:'Studio'},{id:'home',name:'Home'},{id:'old',name:'Old',archived:true}]
              const make = (id,spaceId,title,url='',parentId=null) => ({
                native:id, node:{id,spaceId,title,url,type:url?'bookmark':'folder',parentId,sort:1,deletedAt:null}
              })
              const links=[make('d','work','Folder'), make('b','work','Bookmark','https://example.test/book','d'),
                make('p','public','Shared page','https://example.test/shared'),make('h','home','Plants','https://example.test/garden'),
                make('o','old','Archived page','https://example.test/old'),make('x','work','Unsafe','javascript:alert(1)')]
              const peer={links:[make('a','work','Hidden account','https://example.test/private')]}
              await chrome.storage.local.set({paused:true,transferVersion:1,
                binding:{active:'work',spaces,links,accountOffline:true,peer},available:spaces,lastSync:Date.now()})
            }"""
            worker.evaluate(await_data)
            page = context.new_page()
            page.goto(origin + "/dashboard.html")
            expect(page.locator(".tile")).to_have_count(2)
            page.get_by_text("Folder", exact=True).click()
            expect(page.locator('a[href="https://example.test/book"]')).to_be_visible()
            page.locator("#query").fill("Shared")
            expect(page.locator(".tile")).to_have_count(1)
            expect(page.locator(".tile b")).to_have_text("Shared page")
            page.get_by_role("button", name="Home", exact=True).click()
            expect(page.get_by_text("Plants",exact=True)).to_be_visible()
            assert worker.evaluate("async()=> (await chrome.storage.local.get('binding')).binding.active") == 'work'
            page.locator("#hide").click()
            expect(page.locator(".tile")).to_have_count(0)
            page.add_init_script("""if (location.pathname === '/options.html') {
              self.versionChecks = []
              chrome.runtime.sendNativeMessage = async (name, message) => {
                self.versionChecks.push([name, message])
                if (message.action === 'checkDesktopUpdate')
                  return {ok:true, version:'7.3.1', buildChannel:'release', buildId:'abcd4567'}
                if (self.versionChecks.length === 1 || self.versionChecks.length === 3)
                  return {ok:true, hostVersion:'0.9.0'}
                return {ok:true, hostVersion:'7.3.1', buildChannel:'preview', buildId:'abcdef12',desktopUpdateVersion:1}
              }
            }""")
            page.goto(origin + "/options.html")
            expect(page.locator("header")).to_contain_text(manifest["version"])
            assert page.evaluate("self.versionChecks") == []
            for expected in ["v0.9.0", "v7.3.1 · 预览版 · abcdef12"]:
                page.locator("#check-version").click()
                expect(page.locator("#host-version")).to_have_text(expected)
            assert page.evaluate("self.versionChecks") == [
                ["app.yopo.native", {"action": "hostInfo", "wake": False, "protocolVersion": 1}]
            ] * 2
            expect(page.locator('.desktop-version a[target="_blank"]')).to_have_count(2)
            update = page.locator("#check-desktop-update")
            update.click()
            expect(page.locator('[data-update="legacy"]')).to_be_visible()
            assert len(page.evaluate("self.versionChecks")) == 3
            update.click()
            expect(page.locator('[data-update="available"]')).to_contain_text("7.3.1")
            assert page.evaluate("self.versionChecks.at(-1)") == [
                "app.yopo.native", {"action": "checkDesktopUpdate", "wake": False, "protocolVersion": 1}]
            expect(page.locator("#extension-updates")).to_contain_text("本地开发")
            for lang, title in [("zh-TW", "擴充功能設定"), ("en", "Extension settings"), ("zh-CN", "扩展设置")]:
                page.locator("#language").select_option(lang)
                page.locator("#shared").uncheck()
                page.locator("#save").click()
                expect(page.locator("h1")).to_have_text(title)
                expect(page.locator("html")).to_have_attribute("lang",lang)
            page.set_viewport_size({"width":360,"height":760})
            page.goto(origin + "/dashboard.html")
            expect(page.locator(".tile")).to_have_count(1)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert not calls, calls
            print("PASS: offline dashboard, private and archived items excluded, local-only navigation and three languages")
        finally:
            context.close()


if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="dashboard-",dir=ROOT / "work") as temp:
        exercise(Path(temp).resolve())
