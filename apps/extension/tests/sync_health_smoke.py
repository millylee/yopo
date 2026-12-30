# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise native writeback in a temporary Chromium profile without opening the real host."""

from pathlib import Path
import tempfile
import time

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        offline = False
        writes = []

        def relay(request):
            if request["action"] == "apply":
                writes.append(request)
                if offline:
                    return {"ok": True, "status": "queued"}
            return host(request)

        def data():
            return [n for n in host({"action": "state"})["nodes"] if n["deletedAt"] is None]

        with profile(pw, work / "profile", extension, relay) as client:
            client.seed()
            client.bind(first=True)
            popup = client.popup
            expect(popup.locator("#provider-health")).to_have_attribute("data-state", "local")
            expect(popup.locator("#info")).to_have_attribute("data-phase", "checked")
            client.click("#pause")
            expect(popup.locator("#info")).to_have_attribute("data-phase", "paused")
            before = data()
            create = """title => chrome.bookmarks.create({parentId:self.testBar, title,
                          url:'https://example.test/' + title})"""
            client.worker.evaluate(create, "Paused")
            popup.wait_for_timeout(1700)
            assert data() == before
            client.click("#pause")
            assert sum(n["title"] == "Paused" for n in data()) == 1

            # The relay lives on an independent page so the actual popup can
            # close while bookmarks are edited and while the retry alarm fires.
            transport = client.context.new_page()
            transport.expose_function("testFrame", relay)
            transport.goto(client.origin + "/options.html")
            transport.evaluate("""() => {
              chrome.runtime.onMessage.addListener((message, sender, reply) => {
                if (!message.testFrame || sender.id !== chrome.runtime.id) return false
                window.testFrame(message.testFrame).then(reply)
                return true
              })
            }""")
            popup.close()
            offline = True
            before = data()
            writes.clear()
            client.worker.evaluate(create, "Root")
            client.worker.evaluate("""async () => {
              const folder = await chrome.bookmarks.create({parentId:self.testBar,title:'Project'})
              await chrome.bookmarks.create({parentId:folder.id,title:'NestedWrite',url:'https://example.test/nested'})
            }""")
            # Await the real alarm record instead of a truthy JS Promise.
            deadline = time.monotonic() + 20
            while not transport.evaluate("() => chrome.alarms.get('yopo-retry-capture')"):
                transport.wait_for_timeout(100)
                assert time.monotonic() < deadline, "Missing writeback retry alarm"
            assert data() == before
            assert len(writes) == 1 and writes[0]["wake"] is False, [
                (r["id"],r.get("wake"),len(r["changes"])) for r in writes
            ]
            status = client.context.new_page()
            status.goto(client.origin + "/popup.html")
            expect(status.locator("#info")).to_contain_text("待确认")
            expect(status.locator("#info")).to_have_attribute("data-phase", "pending")
            assert len(writes) == 1
            status.close()
            offline = False
            # Fire the already scheduled retry early. No manual Sync command.
            transport.evaluate("""() => chrome.alarms.create('yopo-retry-capture',{when:Date.now()+100})""")
            deadline = time.monotonic() + 15
            while True:
                transport.wait_for_timeout(100)
                rows = data()
                if any(n["title"] == "NestedWrite" for n in rows):
                    break
                assert time.monotonic() < deadline, "Retry did not complete"
            assert len(writes) == 2 and writes[1] == writes[0]
            assert len(rows) == len(before) + 3
            added = {n["title"]: n for n in rows}
            assert added["Root"]["parentId"] is None
            assert added["NestedWrite"]["parentId"] == added["Project"]["id"]
            assert all(n["spaceId"] == "work" for n in rows)
            status = client.context.new_page()
            status.goto(client.origin + "/popup.html")
            expect(status.locator("#info")).to_have_attribute("data-phase", "checked")
            expect(status.locator("#writeback-time")).to_be_visible()
            assert not client.worker.evaluate("async () => (await chrome.storage.local.get('outbox')).outbox")
            assert data() == rows
    print("PASS: pause, restore, popup-closed root and nested writes, one-shot retry and scoped provider status")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-sync-health-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
