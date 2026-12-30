# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Store handoff and same-ID reinstallation with independent additions on each side.

This uses an isolated Chromium tree and a disposable daemon. The relay hosts
Native Messaging in the test process, never in the user's registration. Set
YOPO_PRIOR_EXTENSION to a prior unpacked build to test a cross-version handoff.
"""

import os
import tempfile
import time
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, isolated_copy, profile
from profile_migration_smoke import target_browser


def state(host):
    result = host({"action": "state"})
    assert result["ok"] and not result.get("nextOffset")
    return result


def add_remote(host, parent, title="FromYopo", slug="daemon"):
    item = dict(type="bookmark", spaceId="work", parentId=parent, id=str(uuid4()),
                title=title, url="https://example.org/" + slug, sort=90000, deletedAt=None)
    result = host({"action": "apply", "id": str(uuid4()), "clientId": "review",
                   "changes": [{"before": None, "after": item}]})
    assert result["status"] == "committed"
    return item


def tree(page):
    return page.evaluate("""async () => {
      const rows = []
      function walk(n) {
        rows.push([n.id, n.parentId, n.title, n.url])
        n.children?.forEach(walk)
      }
      walk((await chrome.bookmarks.getTree())[0])
      return rows
    }""")


def new_bookmark(page, parent, title):
    return page.evaluate("""([parentId,title]) => chrome.bookmarks.create({
        parentId, title, url: 'https://example.org/' + title
    })""", [parent, title])["id"]


def attach_relay(page, host):
    page.expose_function("qaRelay", host)
    page.evaluate("""() => chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
        if (!msg.testFrame || sender.id !== chrome.runtime.id) return false
        window.qaRelay(msg.testFrame).then(respond, e=>respond({ok:false,error:e.message}))
        return true
    })""")


def uninstall_test_copy(old):
    # Only this temporary extension can uninstall itself. Require its own page
    # and an unprivileged test manifest. Never invoke another extension by ID.
    assert old.popup.url == old.origin + "/popup.html"
    old.popup.evaluate("""() => {
      if (chrome.runtime.getManifest().permissions.includes('nativeMessaging')) throw Error('Host enabled')
      const button = document.createElement('button')
      button.id = 'uninstall-test-extension'
      button.onclick = () => chrome.management.uninstallSelf()
      document.body.appendChild(button)
    }""")
    with old.popup.expect_event("close"):
        old.popup.locator("#uninstall-test-extension").click(no_wait_after=True)
    deadline = time.monotonic() + 8
    while old.context.service_workers:
        assert time.monotonic() < deadline, "The old background worker is still active"
        old.context.pages[0].wait_for_timeout(100)


def exercise(work, reinstall):
    prior = os.environ.get("YOPO_PRIOR_EXTENSION")
    source = isolated_copy(work, Path(prior).resolve()) if prior and not reinstall else isolated_copy(work)
    replacement = source if reinstall else isolated_copy(work / "replacement")
    user_data = work / "profile"
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, user_data, source, host) as old:
            old.seed()
            old.click("#preview")
            old.popup.locator("#active").select_option("work")
            for name in ("Work", "Code"):
                old.popup.locator("#entries label").filter(has_text=name).locator("input").check()
            old.click("#bind")
            original = old.worker.evaluate("async () => (await chrome.storage.local.get('binding')).binding")
            new_bookmark(old.popup, original["archive"], "NotForUpload")
            expect(old.popup.locator("#native-review-list")).to_contain_text("NotForUpload", timeout=12000)
            old.popup.locator("#native-review-confirm").check()
            old.click("#native-review-keep")
            expect(old.popup.locator("#native-review")).to_be_hidden()
            old.switch("家庭")
            old.switch("工作")
            old.click("#pause")
            origin = old.origin
            binding = old.worker.evaluate("async () => (await chrome.storage.local.get('binding')).binding")
            nested = next(x for x in binding["links"] if x["node"]["title"] == "Nested")
            old_ids = {x["native"]: x["node"]["id"] for x in binding["links"]}
            # The latest switch backup is for Home. Recovery must check the
            # actual active tree instead of assuming the newest file is right.
            old.popup.wait_for_timeout(150)
            added = new_bookmark(old.popup, binding["bar"], "FromChrome")
            remote = add_remote(host, nested["node"]["id"])
            before = tree(old.popup)
            saved = state(host)
            assert not any(n["title"] in {"Private", "NotForUpload", "FromChrome"} for n in saved["nodes"])
            if reinstall:
                uninstall_test_copy(old)
        with target_browser(pw, user_data, replacement, host, origin, same_id=reinstall) as (popup, manager):
            assert tree(manager) == before
            expect(popup.locator("#unbound-recovery")).to_be_visible()
            manager.locator("#discover-binding").click()
            expect(manager.locator("#recovery-preview")).to_be_visible()
            expect(manager.locator("#recovery-preview")).to_contain_text("FromChrome")
            assert tree(manager) == before and state(host)["revision"] == saved["revision"]
            manager.locator("#accept").check()
            expect(manager.locator("#apply")).to_be_disabled()
            manager.locator("#old-disabled").check()
            manager.locator("#apply").click()
            expect(manager.locator("#notice")).to_be_visible()
            restored = manager.evaluate("chrome.storage.local.get(['binding','paused'])")
            assert restored["paused"] and restored["binding"]["active"] == "work"
            assert {x["native"]: x["node"]["id"] for x in restored["binding"]["links"]} == old_ids
            assert tree(manager) == before and state(host)["revision"] == saved["revision"]

            worker = popup.context.service_workers[0]
            worker.evaluate("() => self.enableTestSync()")
            # Move the test relay away from the popup before closing it.
            popup.close()
            attach_relay(manager, host)
            new = popup.context.new_page()
            new.goto(manager.url.rsplit("/", 1)[0] + "/popup.html")
            expect(new.locator("#pause")).to_have_text("继续")
            if reinstall:
                # A second device saved the same URL after the original preview.
                # The extension must not upload a second copy or silently adopt it.
                extra = add_remote(host, None, "FromChrome", "FromChrome")
                changed = state(host)
                new.locator("#pause").click()
                expect(new.locator("#error")).to_be_visible()
                expect(new.locator("#pause")).to_have_text("继续")
                assert tree(manager) == before and state(host)["revision"] == changed["revision"]
                manager.locator("#refresh").click()
                manager.locator("#discover-binding").click()
                expect(manager.locator("#binding-reused")).to_contain_text("FromChrome")
                expect(manager.locator("#accept")).not_to_be_checked()
                expect(manager.locator("#old-disabled")).not_to_be_checked()
                manager.locator("#accept").check()
                manager.locator("#old-disabled").check()
                manager.locator("#apply").click()
                expect(manager.locator("#notice")).to_be_visible()
                assert tree(manager) == before and state(host)["revision"] == changed["revision"]
            new.locator("#pause").click()
            expect(new.locator("#pause")).to_have_text("暂停")
            expect(new.locator("#error")).to_be_hidden()
            after = tree(manager)
            assert sum(r[0] == added and r[1] == binding["bar"] for r in after) == 1
            assert sum(r[2] == remote["title"] and r[1] == nested["native"] for r in after) == 1
            assert [r for r in after if r[2] != remote["title"]] == before
            synced = state(host)
            assert len(synced["nodes"]) == len(saved["nodes"]) + 1
            assert all(n in synced["nodes"] for n in saved["nodes"])
            assert sum(n["title"] == "FromChrome" and n["spaceId"] == "work" for n in synced["nodes"]) == 1
            if reinstall:
                assert extra in synced["nodes"] and synced["revision"] == changed["revision"]
            new.locator("#sync").click()
            expect(new.locator("#loading")).to_be_hidden()
            assert tree(manager) == after and state(host)["revision"] == synced["revision"]
            new.close()
            new_bookmark(manager, nested["native"], "AfterResume")
            deadline = time.monotonic() + 15
            while True:
                manager.wait_for_timeout(250)
                nodes = state(host)["nodes"]
                if len(nodes) > len(synced["nodes"]):
                    break
                assert time.monotonic() < deadline, "No automatic writeback with popup closed"
            assert len(nodes) == len(synced["nodes"]) + 1
            assert sum(n["title"] == "AfterResume" and n["parentId"] == nested["node"]["id"]
                       and n["spaceId"] == "work" for n in nodes) == 1
            assert not any(n["title"] in {"NotForUpload", "Private"} for n in nodes)
    print("PASS:", "same-ID reinstall" if reinstall else "new extension ID",
          "rediscovered old IDs, both directions, repeated sync, private archive and popup closed")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    for reinstall in (True, False):
        with tempfile.TemporaryDirectory(prefix="yopo-rebind-", dir=scratch) as tmp:
            exercise(Path(tmp).resolve(), reinstall)
