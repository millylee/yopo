# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Only the temporary browser simulates loss of an existing folder."""

import json
from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, work / "profile", extension, host) as browser:
            browser.seed()
            browser.click("#preview")
            popup = browser.popup
            popup.locator("#active").select_option("work")
            popup.locator("#entries label").filter(has_text="Code").locator("input").check()
            popup.locator("#entries label").filter(has_text="Work").locator("input").check()
            browser.click("#bind")
            expect(popup.locator("#manage")).to_be_visible()
            before = browser.tree()
            remote = host({"action":"state"})
            browser.click("#pause")
            with browser.context.expect_page() as opened:
                popup.locator("#open-restore").click()
            recovery = opened.value
            recovery.wait_for_url(browser.origin + "/restore.html")
            with recovery.expect_download() as downloading:
                recovery.locator("#export-profile").click()
            target = work / "profile-backup.json"
            downloading.value.save_as(target)
            backup = json.loads(target.read_text(encoding="utf-8"))
            assert backup["fingerprint"] and backup["paused"] and backup["format"] == "yopo-native-v1"
            # User-side loss in this test fixture only. The worker's remove API is blocked.
            folder_id = next(key for title, key, _ in before["nodes"] if title == "Code")
            popup.evaluate("id => chrome.bookmarks.removeTree(id)", folder_id)
            recovery.locator("#backup-file").set_input_files(target)
            expect(recovery.locator("#counts")).to_contain_text("2 个文件夹")
            expect(recovery.locator("#counts")).to_contain_text("4 个书签")
            expect(recovery.locator("#apply")).to_be_disabled()
            assert not popup.evaluate("async () => (await chrome.bookmarks.search({title:'Code'})).length")
            recovery.locator("#accept").check()
            recovery.locator("#apply").click()
            expect(recovery.locator("#notice")).to_contain_text("6")
            assert popup.evaluate("async () => (await chrome.storage.local.get('paused')).paused")
            browser.click("#pause")
            browser.click("#sync")
            after = browser.tree()
            assert before["bar"] == after["bar"]
            assert [n[0] for n in before["nodes"]] == [n[0] for n in after["nodes"]]
            assert remote["nodes"] == host({"action":"state"})["nodes"]
            assert after["deletions"] == []
            assert folder_id != next(key for title, key, _ in after["nodes"] if title == "Code")
            browser.switch("家庭")
            browser.switch("工作")
            assert browser.tree() == after
    print("PASS: native backup, exact diff, missing subtree recovery, retained IDs, no upload and ordered switch")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-recovery-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
