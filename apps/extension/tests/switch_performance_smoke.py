# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Measure Work ↔ empty Home with a large real Chromium bookmarks tree.

Use YOPO_TEST_BIN, YOPO_TEST_EXTENSION and YOPO_TEST_CHROMIUM as in
management_smoke.py. To compare builds, point YOPO_TEST_EXTENSION at each
unpacked build in turn. Native onMoved events measure the bookmark sequence
the toolbar receives. They do not measure actual rendering or frame rate.
Set YOPO_REQUIRE_SMOOTH_SWITCH=1 to verify the visible prefix remains stable
during the removal of overflow entries.
"""

from collections import Counter
import json
import os
from pathlib import Path
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, isolated_copy, profile

TOP_LEVEL = 750
VISIBLE = 10


def seed(browser):
    return browser.worker.evaluate(
        """async count => {
          let total = count
          for (let i = 0; i < count; i++) {
            const fields = {parentId: self.testBar, title: 'Sample ' + i}
            if (i % 75 !== 0) {
              await chrome.bookmarks.create({...fields, url: 'https://example.test/' + i})
              continue
            }
            const parent = await chrome.bookmarks.create(fields)
            await chrome.bookmarks.create({
              parentId: parent.id, title: 'Child 1', url: 'https://example.test/' + i + '/1',
            })
            const nested = await chrome.bookmarks.create({parentId: parent.id, title: 'Nested'})
            await chrome.bookmarks.create({
              parentId: nested.id, title: 'Child 2', url: 'https://example.test/' + i + '/2',
            })
            total += 3
          }
          return total
        }""",
        TOP_LEVEL,
    )


def benchmark(browser, destination):
    browser.worker.evaluate(
        """async visible => {
          const api = chrome.bookmarks
          const getTree = api.getTree
          const get = api.get
          const bar = (await api.getChildren(self.testBar)).map(node => node.id)
          const result = {
            treeReads: 0, pointReads: 0, moves: 0, firstMove: null, lastMove: null,
            frontChanges: 0, firstFrontChange: null, mismatchedEvents: 0,
          }
          function onMoved(id, info) {
            const now = performance.now()
            const oldFront = bar.slice(0, visible)
            result.moves++
            result.firstMove ??= now
            result.lastMove = now
            if (info.oldParentId === self.testBar && bar.splice(info.oldIndex, 1)[0] !== id) {
              result.mismatchedEvents++
            }
            if (info.parentId === self.testBar) bar.splice(info.index, 0, id)
            const newFront = bar.slice(0, visible)
            if (oldFront.length !== newFront.length || oldFront.some((id, i) => id !== newFront[i])) {
              result.frontChanges++
              result.firstFrontChange ??= result.moves
            }
          }
          api.getTree = (...args) => {
            result.treeReads++
            return getTree(...args)
          }
          api.get = (...args) => {
            result.pointReads++
            return get(...args)
          }
          api.onMoved.addListener(onMoved)
          self.finishSwitchMeasure = async () => {
            api.getTree = getTree
            api.get = get
            api.onMoved.removeListener(onMoved)
            const actual = (await api.getChildren(self.testBar)).map(node => node.id)
            result.matchesToolbar = JSON.stringify(actual) === JSON.stringify(bar)
            return {
              ...result,
              moveMs: result.moves ? Math.round(result.lastMove - result.firstMove) : null,
            }
          }
        }""",
        VISIBLE,
    )
    started = time.perf_counter()
    reply = browser.popup.evaluate("id => chrome.runtime.sendMessage({cmd:'switch', id})", destination)
    elapsed = time.perf_counter() - started
    assert "error" not in reply, reply
    assert reply["result"]["active"] == destination, reply
    result = browser.worker.evaluate("() => self.finishSwitchMeasure()")
    assert result["moves"] == TOP_LEVEL, result
    assert result["mismatchedEvents"] == 0 and result["matchesToolbar"], result
    result["requestMs"] = round(elapsed * 1000)
    del result["firstMove"], result["lastMove"], result["matchesToolbar"], result["mismatchedEvents"]
    return result


def exercise(work):
    extension = isolated_copy(work)
    version = json.loads((extension / "manifest.json").read_text(encoding="utf-8"))["version"]
    commands = Counter()
    with daemon(work) as host, sync_playwright() as pw:
        def relay(request):
            commands[request["action"]] += 1
            return host(request)

        with profile(pw, work / "profile", extension, relay) as browser:
            node_count = seed(browser)
            browser.click("#preview")
            browser.popup.locator("#active").select_option("work")
            browser.click("button:text-is('全选可导入项')")
            expect(browser.popup.locator("#entries input:checked")).to_have_count(TOP_LEVEL)
            browser.click("#bind")
            expect(browser.popup.locator("#manage")).to_be_visible()
            first = browser.tree()
            assert first["bar"] == [f"Sample {i}" for i in range(TOP_LEVEL)]
            bar_id = browser.worker.evaluate("self.testBar")
            original_toolbar_ids = [node_id for _, node_id, parent in first["nodes"] if parent == bar_id]
            assert commands["apply"] == 1
            original_state = host({"action": "state"})
            original_revision = original_state["revision"]

            home = benchmark(browser, "home")
            assert browser.tree()["bar"] == []
            stored = browser.worker.evaluate("""async () => {
              const {binding} = await chrome.storage.local.get('binding')
              const folder = binding.spaces.find(space => space.id === 'work').folder
              return (await chrome.bookmarks.getChildren(folder)).map(node => node.id)
            }""")
            assert stored == original_toolbar_ids
            work_result = benchmark(browser, "work")
            assert browser.tree() == first
            assert commands["apply"] == 1, commands
            final = host({"action": "state"})
            assert final["revision"] == original_revision and final["nodes"] == original_state["nodes"]
            assert all(node["spaceId"] == "work" for node in final["nodes"])
            print(json.dumps({
                "version": version, "topLevel": TOP_LEVEL, "nodes": node_count,
                "visibleSlots": VISIBLE, "workToHome": home, "homeToWork": work_result,
            }, ensure_ascii=False), flush=True)
            if os.getenv("YOPO_REQUIRE_SMOOTH_SWITCH") == "1":
                assert home["frontChanges"] == VISIBLE
                assert home["firstFrontChange"] == TOP_LEVEL - VISIBLE + 1
                assert work_result["frontChanges"] == VISIBLE
                assert work_result["firstFrontChange"] == 1
                assert max(home["treeReads"], work_result["treeReads"]) < TOP_LEVEL // 10


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-switch-measure-", dir=scratch) as directory:
        exercise(Path(directory).resolve())
