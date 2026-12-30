# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Verify partial enrolment in a temporary profile with a disposable daemon."""

from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        rows = [
            dict(id="code", title="Code", parentId=None, type="folder", url=""),
            dict(id="docs", title="Docs", parentId="code", type="bookmark", url="https://example.org/Docs"),
            dict(id="remote", title="Remote", parentId="code", type="bookmark", url="https://example.org/server"),
        ]
        changes = [dict(before=None, after=dict(row, spaceId="work", sort=i * 1024, deletedAt=None))
                   for i, row in enumerate(rows, 1)]
        response = host(dict(action="apply", clientId="test", id="test-import", changes=changes))
        assert response.get("status") == "committed", response
        before = host({"action": "state"})["nodes"]
        with profile(pw, work / "profile", extension, host) as browser:
            browser.seed()
            page = browser.popup
            browser.click("#preview")
            expect(page.locator("#folder-matches")).to_contain_text("Code")
            details = page.locator(".folder-differences")
            expect(details.locator("ul")).to_be_hidden()
            details.locator("summary").click()
            expect(details.locator("ul")).to_be_visible()
            expect(details.locator('li[data-source="space"]')).to_contain_text("Code / Remote")
            expect(details.locator('li[data-source="browser"]')).to_have_count(4)
            expect(details.locator("ul")).to_contain_text("Code / Nested / Alpha")
            expect(page.locator("#bind")).to_be_disabled()
            page.locator("#select-overlaps").click()
            expect(page.locator("#bind")).to_be_disabled()
            page.locator("#confirm-folders").check()
            expect(page.locator("#bind")).to_be_enabled()
            page.locator("#active").select_option("home")
            expect(page.locator("#folder-matches")).to_have_count(0)
            page.locator("#active").select_option("work")
            expect(page.locator("#confirm-folders")).not_to_be_checked()
            browser.click("#cancel")
            assert host({"action": "state"})["nodes"] == before
            browser.click("#preview")
            expect(page.locator("#entries input:checked")).to_have_count(0)
            page.locator("#select-overlaps").click()
            page.locator("#confirm-folders").check()
            browser.click("#bind")
            browser.click("#sync")
            after = host({"action": "state"})["nodes"]
            assert all(row in after for row in before)
            assert sorted(n["title"] for n in after) == ["Alpha", "Beta", "Chat", "Code", "Docs", "Nested", "Remote"]
            assert browser.tree()["bar"] == ["Private", "Code", "Work"]
            assert browser.worker.evaluate("self.deleteAttempts") == []
        print("PASS: preview, consent reset, cancellation and partial merge without a duplicate folder")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="folder-merge-", dir=ROOT / "work") as temp:
        exercise(Path(temp).resolve())
