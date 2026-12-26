# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise real native event ordering in a disposable Chrome profile.

The popup test page issues user changes; the worker retains its prohibition
on deletion. Inspect every outgoing write, including any later rolled back.
"""

from pathlib import Path
import tempfile
from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        writes = []

        def relay(message):
            if message["action"] == "apply":
                writes.append(message["changes"])
            return host(message)

        with profile(pw, work / "profile", extension, relay) as browser:
            browser.bind()
            popup = browser.popup
            do = popup.evaluate
            do("""async () => {
              const {binding:b} = await chrome.storage.local.get('binding')
              const s = id => b.spaces.find(n => n.id === id).folder
              self.ids = {bar:b.bar, home:s('home'), work:s('work'), store:b.store}
              const api=chrome.bookmarks
              const add = (parentId,title) => api.create({parentId,title,url:'https://example.test/'+title})
              const temp = await add(b.bar,'cancelled')
              await api.remove(temp.id)
              const item = await add(b.bar,'temporary-title')
              await api.update(item.id,{title:'final-title'})
              await api.move(item.id,{parentId:s('home')})
              const fromStore = await add(b.store,'corrected')
              await api.move(fromStore.id,{parentId:b.bar})
              self.corrected = fromStore.id
            }""")
            popup.wait_for_timeout(300)
            assert not writes
            popup.wait_for_function("() => document.querySelector('#count')?.textContent.trim().startsWith('2 ')")
            assert len(writes) == 1, writes
            assert sorted((c["after"]["title"], c["after"]["spaceId"]) for c in writes[0]) == [
                ("corrected", "work"), ("final-title", "home"),
            ], writes
            expect(popup.locator("#native-review")).to_have_count(0)
            original = browser.tree()
            before = host({"action": "state"})
            # Move, wait for review, then undo natively without confirming.
            do("() => chrome.bookmarks.move(self.corrected,{parentId:self.ids.home})")
            expect(popup.locator("#native-review")).to_have_attribute("data-kind","drag")
            do("() => chrome.bookmarks.move(self.corrected,{parentId:self.ids.bar})")
            expect(popup.locator("#native-review")).to_have_count(0)
            browser.click("#sync")
            assert len(writes) == 1
            assert host({"action":"state"})["nodes"] == before["nodes"]
            assert browser.tree() == original
    print("PASS: cancel, rename, correct temporary save location and undo a drag without publishing temporary values")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-input-",dir=scratch) as temp:
        exercise(Path(temp).resolve())
