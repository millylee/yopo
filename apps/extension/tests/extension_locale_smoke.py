# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Verify extension language changes do not rename native or logical bookmarks."""

from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, work / "profile", extension, host) as browser:
            popup = browser.popup
            popup.set_viewport_size({"width":374,"height":600})
            browser.seed()
            browser.worker.evaluate("""async ()=> {
                await chrome.bookmarks.create({parentId:self.testBar,title:'管理书签',url:'https://example.test/mine'})
            }""")
            browser.bind(first=True)
            manager = browser.open_manager()
            manager.set_viewport_size({"width":360,"height":760})
            with browser.context.expect_page() as opened:
                popup.locator("#open-restore").click()
            recovery = opened.value
            recovery.wait_for_url(browser.origin + "/restore.html")
            recovery.set_viewport_size({"width":360,"height":760})
            before = browser.tree()
            rows = host({"action":"state"})["nodes"]
            for locale, manage, recover, quick, shared in [
                ("en","Manage bookmarks","Recovery and migration","Quick save","Shared"),
                ("zh-TW","管理書籤","還原與移轉","快速收藏","公共空間"),
                ("zh-CN","管理书签","恢复与迁移","快捷收藏","公共空间"),
            ]:
                popup.evaluate("locale => chrome.storage.local.set({locale})",locale)
                for page in [popup,manager,recovery]:
                    expect(page.locator("html")).to_have_attribute("lang",locale)
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (locale,page.url)
                expect(popup.locator("#open-manager")).to_have_text(manage)
                expect(popup.locator("#public-count")).to_contain_text(shared)
                expect(manager.locator("h1")).to_have_text(manage)
                expect(manager.locator("#tree").get_by_text("管理书签",exact=True)).to_be_visible()
                expect(recovery.locator("h1")).to_have_text(recover)
                browser.click("#quick")
                expect(popup.locator("#quick-form h1")).to_have_text(quick)
                assert popup.evaluate("document.documentElement.scrollWidth <= innerWidth")
                expect(popup.locator('#quick-space option[value="public"]')).to_contain_text(shared)
                popup.locator('#quick-form button[type="button"]').click()
                expect(popup.locator("#manage")).to_be_visible()
                assert browser.tree() == before and host({"action":"state"})["nodes"] == rows
    print("PASS: live zh-CN / zh-TW / en popup, recovery, manager and quick save. Native and library labels unchanged")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-extension-locale-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
