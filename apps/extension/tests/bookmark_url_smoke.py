# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Move an intact private folder with URL userinfo into an inactive space.

Use only synthetic .test URLs. No page is visited and no real host is registered.
"""

from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    urls = [f"https://example.test/{n}" for n in range(78)]
    urls[3] = "http://fixture:dummy%40value@localhost:8888/test?mode=qa#local"
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, work / "chromium", extension, host) as browser:
            ids = browser.worker.evaluate("""async urls => {
              const folder = await chrome.bookmarks.create({parentId:self.testBar, title:'Test folder'})
              for (const [i,url] of urls.entries()) {
                await chrome.bookmarks.create({parentId:folder.id, title:'Test '+i, url})
              }
              const children = await chrome.bookmarks.getChildren(folder.id)
              return {folder:folder.id, children:children.map(n=>n.id)}
            }""", urls)
            browser.bind()
            browser.switch("家庭")
            assert browser.tree()["bar"] == ["Test folder"]
            manager = browser.open_manager()
            expect(manager.locator("#source")).to_have_value("$fixed")
            expect(manager.locator("#tree")).not_to_contain_text("dummy%40value")
            manager.locator("#select-all").click()
            expect(manager.locator("#tree input:checked")).to_have_count(79)
            manager.locator("#destination").select_option("work")
            manager.locator("#preview-move").click()
            expect(manager.locator("#move-preview")).to_contain_text("78 个书签")
            assert host({"action": "state"})["nodes"] == []
            manager.locator("#confirm-move").check()
            manager.locator("#apply-move").click()
            expect(manager.locator("#notice")).to_be_visible()
            assert browser.tree()["bar"] == []
            browser.switch("工作")
            assert browser.tree()["bar"] == ["Test folder"]
            browser.switch("家庭")
            assert browser.tree()["bar"] == []
            browser.switch("工作")
            browser.click("#sync")
            children = browser.worker.evaluate("id => chrome.bookmarks.getChildren(id)", ids["folder"])
            assert [n["id"] for n in children] == ids["children"]
            assert [n["url"] for n in children] == urls
            nodes = host({"action": "state"})["nodes"]
            assert len(nodes) == 79 and all(n["spaceId"] == "work" and n["deletedAt"] is None for n in nodes)
            [folder] = [n for n in nodes if n["type"] == "folder"]
            saved = sorted((n for n in nodes if n["parentId"] == folder["id"]), key=lambda n:n["sort"])
            assert [n["url"] for n in saved] == urls
    print("PASS: select-all imported 78 original URLs, inactive space and toolbar round trip kept IDs and order")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-bookmark-url-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
