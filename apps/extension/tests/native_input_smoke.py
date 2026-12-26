# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise native create, reorder and private drag in an isolated Chromium profile.

Use the same build and binary overrides as management_smoke.py. Calling the
browser's bookmarks API produces the native tree changes and events of a drop.
This test does not drive the browser's toolbar UI.
"""

from pathlib import Path
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, isolated_copy, profile


def active_work(host):
    state = host({"action": "state"})
    assert state["ok"], state
    nodes = state["nodes"]
    assert all(n["spaceId"] == "work" and n["parentId"] is None for n in nodes), nodes
    assert all(n["deletedAt"] is None for n in nodes), nodes
    return sorted(nodes, key=lambda n: n["sort"])


def wait_for_order(browser, host, titles):
    deadline = time.monotonic() + 10
    while True:
        nodes = active_work(host)
        actual = [n["title"] for n in nodes]
        if actual == titles:
            return nodes
        assert time.monotonic() < deadline, (actual, titles)
        # Let Playwright service the temporary Native Messaging relay while the
        # worker captures changes in response to browser bookmark events.
        browser.popup.wait_for_timeout(75)


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        requests = []

        def relay(message):
            requests.append(message)
            return host(message)

        with profile(pw, work / "profile", extension, relay) as browser:
            browser.seed()
            browser.bind(first=True)
            original = browser.tree()
            ids = {title: node_id for title, node_id, _ in original["nodes"]}
            [work_bookmark] = active_work(host)

            created = browser.worker.evaluate("""async () => {
              const add = title => chrome.bookmarks.create({
                parentId: self.testBar,
                title,
                url: 'https://example.org/' + title,
              })
              return [await add('First'), await add('Second')]
            }""")
            added = wait_for_order(browser, host, ["Work", "First", "Second"])
            added_ids = {n["title"]: n["id"] for n in added}
            assert added_ids["Work"] == work_bookmark["id"]
            assert [n["url"] for n in added[1:]] == [n["url"] for n in created]

            # Move an existing native bookmark along the toolbar. Its logical
            # identity should survive the ordering change.
            browser.worker.evaluate("""id =>
              chrome.bookmarks.move(id, {parentId: self.testBar, index: 2})
            """, created[1]["id"])
            expected_order = ["Second", "Work", "First"]
            reordered = wait_for_order(browser, host, expected_order)
            assert {n["title"]: n["id"] for n in reordered} == added_ids
            assert browser.tree()["bar"] == ["Private", "Code", *expected_order]

            # The nested Alpha bookmark is in the old private Code folder.
            # Simulate a drag of this existing node to the toolbar root.
            writes_before_drag = sum(m.get("action") == "apply" for m in requests)
            browser.worker.evaluate("""id =>
              chrome.bookmarks.move(id, {parentId: self.testBar})
            """, ids["Alpha"])
            alert = browser.popup.locator("#error")
            expect(alert).to_contain_text("未上传")
            assert active_work(host) == reordered
            assert sum(m.get("action") == "apply" for m in requests) == writes_before_drag
            private = browser.worker.evaluate("id => chrome.bookmarks.get(id)", ids["Alpha"])
            assert private[0]["parentId"] == created[0]["parentId"]

            browser.worker.evaluate("""({id, parentId}) =>
              chrome.bookmarks.move(id, {parentId, index: 0})
            """, {"id": ids["Alpha"], "parentId": ids["Nested"]})
            browser.click("#sync")
            expect(alert).to_be_hidden()
            restored = browser.tree()
            assert restored["bar"] == ["Private", "Code", *expected_order]
            assert [
                (title, node_id)
                for title, node_id, parent in restored["nodes"]
                if parent == ids["Nested"]
            ] == [("Alpha", ids["Alpha"]), ("Beta", ids["Beta"])]
            assert active_work(host) == reordered
            assert sum(m.get("action") == "apply" for m in requests) == writes_before_drag

            browser.worker.evaluate("""() => chrome.bookmarks.create({
              parentId: self.testBar,
              title: 'After recovery',
              url: 'https://example.org/recovered',
            })""")
            recovered = wait_for_order(browser, host, [*expected_order, "After recovery"])
            assert recovered[:3] == reordered
    print("PASS: native create and reorder, private drag never submitted, sync recovered")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-native-input-test-", dir=scratch) as temporary:
        path = Path(temporary).resolve()
        assert path.parent == scratch.resolve()
        exercise(path)
