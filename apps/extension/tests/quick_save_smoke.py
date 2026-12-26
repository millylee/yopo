# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise explicit popup saving, archived-space protection and local labels."""

from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, work / "profile", extension, host) as browser:
            popup = browser.popup
            browser.seed()
            browser.click("#preview")
            popup.locator("#active").select_option("work")
            popup.locator("#entries label").filter(has_text="Code").locator("input").check()
            browser.click("#bind")
            before = browser.tree()

            def save(space, title, folder=None):
                browser.click("#quick")
                expect(popup.locator("#quick-form")).to_be_visible()
                popup.locator('#quick-form input[name="title"]').fill(title)
                popup.locator('#quick-form input[name="url"]').fill("https://example.test/"+title)
                popup.locator("#quick-space").select_option(space)
                if folder:
                    popup.locator("#quick-folder").select_option(label=folder)
                browser.click("#quick-save")
                expect(popup.locator("#quick-saved")).to_be_visible()

            save("work","nested","Code / Nested")
            save("home","home-link")
            save("public","shared")
            result = browser.tree()
            assert result["bar"] == [*before["bar"],"shared"]
            rows = host({"action":"state"})["nodes"]
            ids = {r["title"]: r["id"] for r in rows}
            assert [r["parentId"] for r in rows if r["title"]=="nested"] == [ids["Nested"]]
            assert [r["spaceId"] for r in rows if r["title"]=="home-link"] == ["home"]

            def edit(space, **changes):
                state = host({"action":"state"})
                assert state["url"].startswith("http://127.0.0.1:")
                response = popup.request.post(
                    state["url"]+"/api/command", headers={"X-Yopo":"1"},
                    data={"action":"spacePrefs", "spaceId":space, "revision":state["revision"], **changes},
                    max_redirects=0,
                )
                assert response.ok and response.json()["ok"], response.text()
                browser.click("#sync")

            edit("home",name="Family",color="#7744aa",icon="H",order=["home","work"])
            expect(popup.locator("#spaces button").first).to_have_attribute("title","Family")
            expect(popup.locator("#spaces button").first.locator(".space-color")).to_have_count(1)
            edit("work",archived=True,confirmed=True)
            expect(popup.get_by_text("当前空间已归档",exact=False)).to_be_visible()
            browser.switch("Family")
            expect(popup.locator("#spaces button")).to_have_count(1)
            assert "home-link" in browser.tree()["bar"] and "shared" in browser.tree()["bar"]
            edit("work",archived=False)
            browser.switch("工作")
            assert [n["id"] for n in host({"action":"state"})["nodes"]] == [n["id"] for n in rows]
            assert browser.tree()["deletions"] == []
    print("PASS: popup quick save, nested and public destinations, labels, sort, archive and restore")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-quick-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
