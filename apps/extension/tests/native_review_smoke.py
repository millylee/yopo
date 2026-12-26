# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise native misfiles and cross-space drops on a temporary Chromium tree.

Uses the real popup, worker, bookmarks API and isolated daemon from
management_smoke.py. The copied extension cannot reach the system native host.
"""

from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)
    with daemon(work) as host, sync_playwright() as pw:
        changes = []

        def relay(message):
            if message["action"] == "apply":
                changes.extend(message["changes"])
            return host(message)

        def library():
            state = host({"action": "state"})
            assert state["ok"], state
            assert all(n["deletedAt"] is None for n in state["nodes"]), state
            return state["nodes"]

        with profile(pw, work / "profile", extension, relay) as browser:
            browser.bind()
            page = browser.popup
            worker = browser.worker
            roots = worker.evaluate("""async () => {
              const {binding} = await chrome.storage.local.get('binding')
              const {bar, store, archive, spaces} = binding
              self.nativeReviewMoves = []
              const move = chrome.bookmarks.move
              chrome.bookmarks.move = (id, dest) => {
                self.nativeReviewMoves.push([id, dest.parentId])
                return move(id, dest)
              }
              return {bar, store, archive, ...Object.fromEntries(spaces.map(s => [s.id, s.folder]))}
            }""")

            def create(parent, title):
                return worker.evaluate("""([parentId, title]) => chrome.bookmarks.create({
                  parentId, title, url: 'https://example.test/' + title
                }).then(n => n.id)""", [roots[parent], title])

            def child_ids(parent):
                return worker.evaluate(
                    "parent => chrome.bookmarks.getChildren(parent).then(children=>children.map(n=>n.id))",
                    roots[parent],
                )

            def moves():
                return worker.evaluate("self.nativeReviewMoves")

            review = page.locator("#native-review")
            listing = page.locator("#native-review-list")
            consent = page.locator("#native-review-confirm")
            apply = page.locator("#native-review-apply")
            keep = page.locator("#native-review-keep")

            def check_review(kind, title):
                expect(review).to_have_attribute("data-kind", kind, timeout=10000)
                expect(listing).to_contain_text(title)
                expect(consent).not_to_be_checked()
                expect(apply).to_be_disabled()
                expect(page.locator('#spaces button[title="家庭"]')).to_be_disabled()
                expect(page.locator("#sync")).to_be_enabled()
                if kind == "drag":
                    expect(keep).to_have_count(0)
                    expect(listing).to_contain_text("工作")
                    expect(listing).to_contain_text("家庭")
                else:
                    expect(keep).to_be_disabled()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

            def resolve(choice):
                consent.check()
                button = page.locator("#native-review-" + choice)
                expect(button).to_be_enabled()
                browser.click("#native-review-" + choice)
                expect(review).to_be_hidden()
                browser.click("#sync")
                expect(review).to_be_hidden()

            # Changing the batch must revoke consent from the previous preview.
            first = create("store", "KeepPrivate")
            check_review("misplaced", "KeepPrivate")
            target = page.locator("#native-review-target")
            expect(target.locator("option")).to_have_count(3)
            expect(target).to_have_value("work")
            consent.check()
            target.select_option("public")
            expect(consent).not_to_be_checked()
            expect(apply).to_be_disabled()
            expect(listing).to_contain_text("公共空间")
            consent.check()
            second = create("store", "AlsoPrivate")
            check_review("misplaced", "AlsoPrivate")
            browser.click("#sync")
            check_review("misplaced", "KeepPrivate")
            assert moves() == [] and library() == [] and not changes
            resolve("keep")
            assert child_ids("archive") == [first, second]
            assert library() == [] and not changes

            # Explicitly keeping an archive entry must not move it a second time.
            third = create("archive", "AlreadyArchived")
            check_review("misplaced", "AlreadyArchived")
            previous = moves()
            resolve("keep")
            assert moves() == previous
            assert child_ids("archive") == [first, second, third]
            assert library() == [] and not changes

            # The empty storage folder for the active space is not the toolbar.
            link = create("work", "ForWork")
            check_review("misplaced", "ForWork")
            assert child_ids("bar") == [] and library() == []
            resolve("apply")
            assert child_ids("work") == [] and child_ids("bar") == [link]
            [record] = library()
            assert record["title"] == "ForWork" and record["spaceId"] == "work"

            # Moving a whole archive folder keeps its children's IDs and order.
            folder, children = worker.evaluate("""async parentId => {
              const folder = await chrome.bookmarks.create({parentId, title:'FromArchive'})
              const ids = []
              for (const title of ['FirstChild', 'LastChild']) {
                const item = await chrome.bookmarks.create({
                  parentId:folder.id, title, url:'https://example.test/'+title,
                })
                ids.push(item.id)
              }
              return [folder.id, ids]
            }""", roots["archive"])
            check_review("misplaced", "FromArchive")
            expect(page.locator("#native-review-count")).to_contain_text("2 个书签、1 个文件夹")
            assert library() == [record]
            resolve("apply")
            roots["adopted"] = folder
            assert child_ids("bar") == [link, folder] and child_ids("adopted") == children
            assert child_ids("archive") == [first, second, third]
            before_drag = library()
            assert len(before_drag) == 4 and all(n["spaceId"] == "work" for n in before_drag)

            # The browser has already moved this ID. Confirmation should change
            # only its logical ownership. Neither preview nor Sync may approve it.
            worker.evaluate("([id,parentId])=>chrome.bookmarks.move(id,{parentId})", [link, roots["home"]])
            after_drop = moves()
            check_review("drag", "ForWork")
            browser.click("#sync")
            check_review("drag", "ForWork")
            assert library() == before_drag
            resolve("apply")
            assert moves() == after_drop
            assert child_ids("home") == [link] and child_ids("bar") == [folder]
            after_drag = library()
            assert {n["id"] for n in before_drag} == {n["id"] for n in after_drag}
            assert [n["id"] for n in after_drag if n["spaceId"] == "home"] == [record["id"]]
            assert all(c["after"]["title"] not in {"KeepPrivate", "AlsoPrivate", "AlreadyArchived"}
                       for c in changes)
            browser.switch("家庭")
            assert child_ids("bar") == [link]
            browser.switch("工作")
            assert child_ids("bar") == [folder] and child_ids("adopted") == children
            assert library() == after_drag
            assert browser.tree()["deletions"] == []
    print("PASS: misfile preview, renewed consent, archive, toolbar, drag adoption without replay")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-native-review-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
