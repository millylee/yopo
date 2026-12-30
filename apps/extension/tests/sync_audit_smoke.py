# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Compare the real Chromium tree to a disposable local library and a synthetic last-sync base."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        messages = []

        def relay(request):
            messages.append(request)
            return host(request)

        with profile(pw, work / "profile", extension, relay) as client:
            client.seed()
            client.bind(first=True)
            client.click("#pause")
            popup = client.popup
            popup.set_viewport_size({"width": 374, "height": 600})
            before = host({"action": "state"})
            assert [n["title"] for n in before["nodes"]] == ["Work"]
            # This is a test-only, disconnected fixture. The daemon reads the
            # pause preference from SQLite before considering any provider.
            baseline = {"schema": 1, "space": {"id": "work", "name": "工作"}, "nodes": {}}
            with closing(sqlite3.connect(work / "data" / "yopo.db")) as db, db:
                db.execute("UPDATE app_preferences SET sync_paused=1")
                db.execute("UPDATE sync SET kind='webdav',base=?,last_sync=1700000000000 WHERE space_id='work'",
                           (json.dumps(baseline),))
            client.worker.evaluate("""async () => {
              const b = (await chrome.storage.local.get('binding')).binding
              await chrome.bookmarks.update(b.links.find(l => l.node.title === 'Work').native,{title:'Changed'})
              const add = (parentId,title) => chrome.bookmarks.create({ parentId,title,url:'https://private.invalid/' })
              await add(b.bar, 'BrowserOnly')
              await add(b.archive, 'ArchiveOnly')
            }""")
            popup.wait_for_timeout(1700)
            snap = "() => Promise.all([chrome.bookmarks.getTree(), chrome.storage.local.get(null)])"
            native_before = client.worker.evaluate(snap)
            messages.clear()
            popup.locator("#sync-audit").click()
            panel = popup.locator("#audit-result")
            expect(panel).to_contain_text("扩展已暂停")
            expect(panel).to_contain_text("未联网查询")
            expect(panel.locator("dd")).to_have_text(["2", "1", "0", "0", "0", "—"])
            expect(panel.locator('[data-audit="browser"]').first).to_have_text("仅浏览器 1 · 仅本机 0 · 差异 1")
            expect(panel.locator('[data-audit="remote"]').first).to_contain_text("仅本机 1 · 仅快照 0 · 差异 0")
            assert "private.invalid" not in panel.inner_text()
            assert len(messages) == 1 and messages[0]["action"] == "syncAudit" and not messages[0]["wake"], messages
            assert set(messages[0]) <= {"action", "spaceId", "offset", "protocolVersion", "revision", "wake"}
            assert client.worker.evaluate(snap) == native_before
            assert host({"action": "state"}) == before
            for locale, label in [("zh-TW", "遠端快照"), ("en", "Remote snapshot")]:
                popup.evaluate("locale=>chrome.storage.local.set({locale})", locale)
                expect(panel).to_contain_text(label)
                assert popup.evaluate("document.documentElement.scrollWidth<=innerWidth")
    # Even when the caller asks to wake, this audit must never launch a
    # stopped daemon. No real registration or regular browser profile is used.
    assert not (work / "data" / "session.json").exists()
    assert host({"action": "syncAudit", "spaceId": "work", "offset": 0, "wake": True})["ok"] is False
    assert not (work / "data" / "session.json").exists()
    print("PASS: live native tree, desktop and cached remote differences, read-only pause and stopped host")


if __name__ == "__main__":
    temporary = ROOT / "work"
    temporary.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="sync-audit-", dir=temporary) as temp:
        exercise(Path(temp).resolve())
