# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Compare the real Chromium tree to a disposable local library and a synthetic last-sync base."""

from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from threading import Thread
import time
from urllib.request import build_opener, ProxyHandler, Request

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def check_visibility(popup):
    # Playwright's visibility assertion alone passes for offscreen elements.
    popup.wait_for_function("""() => {
      const panel = document.querySelector('#audit-result')
      if (!panel) return false
      const start = document.querySelector('#sync-audit').getBoundingClientRect()
      const first = panel.querySelector('.audit-scope').getBoundingClientRect()
      const actions = document.querySelector('#manage .actions')
      return start.top >= 0 && first.bottom <= innerHeight &&
        getComputedStyle(actions).position === 'static' &&
        actions.getBoundingClientRect().top >= panel.getBoundingClientRect().bottom
    }""")


def live_remote(work, client, messages):
    # The daemon is paused while configuring the loopback fixture. Give its
    # sync scheduler a recent, clean baseline so only the button can issue a GET.
    seen = []
    payload = json.dumps({"schema": 1, "spaces": {"work": {
        "schema": 1, "space": {"id": "work", "name": "工作"},
        "nodes": {"external": {"id": "external", "title": "OnlyRemote", "parentId": None,
                               "spaceId": "work", "type": "bookmark", "sort": 1,
                               "deletedAt": None, "url": "https://external.invalid/"}}
    }}}).encode()

    class ReadOnly(BaseHTTPRequestHandler):
        def parse_request(self):
            if not super().parse_request():
                return False
            seen.append((self.command, self.path, int(self.headers.get('Content-Length', 0))))
            return True

        def do_GET(self):
            self.send_response(200)
            self.send_header("ETag", '"new"')
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    data = work / "data"
    port = json.loads((data / "session.json").read_text(encoding="utf-8"))["port"]
    http = build_opener(ProxyHandler({}))

    def command(**body):
        req = Request(f"http://127.0.0.1:{port}/api/command", data=json.dumps(body).encode(),
                      headers={"X-Yopo": "1", "Content-Type": "application/json"})
        with http.open(req, timeout=15) as response:
            assert json.load(response)["ok"]

    popup = client.popup
    with ThreadingHTTPServer(("127.0.0.1", 0), ReadOnly) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            command(action="configureDefault", kind="webdav", endpoint=f"http://127.0.0.1:{server.server_port}/dav/",
                    username="fixture", password="not-a-secret")
            with closing(sqlite3.connect(data / "yopo.db")) as db, db:
                now = round(time.time() * 1000)
                db.execute("UPDATE default_sync SET last_sync=?", [now])
                db.execute("UPDATE sync SET kind='inherit',dirty=0")
                db.execute("UPDATE app_preferences SET sync_paused=0")
                db.commit()
                def ledger():
                    return [db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
                            for table in ["sync", "default_sync", "operations", "pending_default_upload"]]
                previous = ledger()
                popup.locator("#sync-audit").click()
                button = popup.locator("#sync-audit-live")
                expect(button).to_be_visible()
                check_visibility(popup)
                # Span a full background scheduling interval before consent.
                popup.wait_for_timeout(5500)
                assert seen == []
                messages.clear()
                button.click()
                live = popup.locator('[data-audit="live"]')
                expect(live.first).to_contain_text("仅本机 1 · 仅远端 1 · 差异 0")
                expect(live.last).to_contain_text("未能确认")
                expect(popup.locator('#audit-result dd').nth(2)).to_have_text('0')
                assert seen == [("GET", "/dav/yopo-library.json", 0)]
                assert len(messages) == 1 and messages[0]["action"] == "syncAuditLive"
                assert messages[0]["confirmed"] and not messages[0]["wake"]
                assert not any(k in json.dumps(messages) for k in ("OnlyRemote", "BrowserOnly", "endpoint"))
                assert ledger() == previous
                assert popup.locator('#manage .actions').evaluate("el => getComputedStyle(el).position") == "static"
                popup.locator("#sync-audit").click()
                expect(button).to_be_visible()
                expect(live).to_have_count(0)
                assert seen == [("GET", "/dav/yopo-library.json", 0)]
                assert ledger() == previous
        finally:
            server.shutdown()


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
            popup.set_viewport_size({"width": 374, "height": 595})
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
            check_visibility(popup)
            expect(popup.locator("#sync-audit-live")).to_have_count(0)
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
            popup.evaluate("chrome.storage.local.set({locale:'zh-CN'})")
            expect(panel).to_contain_text("远端快照")
            popup.locator(".audit > button.text").last.click()
            expect(panel).to_have_count(0)
            assert popup.locator('#manage .actions').evaluate("el => getComputedStyle(el).position") == "sticky"
            if os.name == 'nt' or os.getenv("YOPO_TEST_KEYRING") == "1":
                live_remote(work, client, messages)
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
