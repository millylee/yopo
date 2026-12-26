# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Two temporary Chromium profiles, a disposable daemon and the real management UI.

Use YOPO_TEST_BIN / YOPO_TEST_EXTENSION / YOPO_TEST_CHROMIUM as in chromium_smoke.py.
The copied extension has no nativeMessaging permission. Relay request-response
frames to the test binary only, and explicitly sync in place of watch notifications.
"""

from collections import Counter
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

from chromium_smoke import EXE, ROOT
from scope_change_smoke import isolated_copy


@contextmanager
def daemon(work):
    exe = shutil.copy2(os.environ.get("YOPO_TEST_BIN", ROOT / "target" / "debug" / EXE), work / EXE)
    data = work / "data"
    session = data / "session.json"
    assert not data.exists()
    options = dict(
        cwd=work,
        env={**os.environ, "YOPO_PORT": "0", "YOPO_DATA_DIR": str(data)},
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )

    def host(message):
        raw = json.dumps(message).encode()
        reply = subprocess.run(
            [exe, "native"], input=len(raw).to_bytes(4, sys.byteorder) + raw,
            capture_output=True, timeout=20, check=True, **options,
        ).stdout
        assert len(reply) > 4 and int.from_bytes(reply[:4], sys.byteorder) == len(reply) - 4
        return json.loads(reply[4:])

    process = subprocess.Popen([exe, "serve"], stdout=subprocess.DEVNULL, **options)
    try:
        deadline = time.monotonic() + 12
        while not session.exists():
            assert process.poll() is None and time.monotonic() < deadline, "Test daemon did not start"
            time.sleep(0.05)
        state = host({"action": "state"})
        assert state["ok"] and not state["nodes"] and state["transferVersion"] == 1, state
        yield host
    finally:
        try:
            if process.poll() is None and session.exists():
                subprocess.run([exe, "stop"], capture_output=True, timeout=10, check=True, **options)
                process.wait(timeout=10)
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=5)


class Profile:
    def __init__(self, context, host):
        self.context = context
        self.worker = context.service_workers[0] if context.service_workers else context.wait_for_event(
            "serviceworker", timeout=10000,
        )
        self.origin = self.worker.url.rsplit("/", 1)[0]
        self.popup = context.new_page()
        self.popup.expose_function("testFrame", host)
        self.popup.goto(self.origin + "/popup.html")
        self.popup.evaluate("""() => {
          chrome.runtime.onMessage.addListener((message, sender, answer) => {
            if (!message.testFrame || sender.id !== chrome.runtime.id) return false
            window.testFrame(message.testFrame).then(answer, e => answer({ok:false,error:e.message}))
            return true
          })
        }""")
        self.worker.evaluate("""async () => {
          const {runtime, bookmarks, storage} = chrome
          if (runtime.getManifest().permissions.includes('nativeMessaging')) throw Error('Host enabled')
          if (Object.keys(await storage.local.get(null)).length) throw Error('Expected empty storage')
          const [root] = await bookmarks.getTree()
          const bar = root.children.find(n => n.folderType === 'bookmarks-bar' && !n.syncing)
          if (!bar || root.children.some(n => n.syncing || n.children?.length)) throw Error('Not a fresh tree')
          self.testBar = bar.id
          runtime.connectNative = () => ({
            onDisconnect:{addListener(){}},onMessage:{addListener(){}},postMessage(){},disconnect(){}
          })
          runtime.sendNativeMessage = (name, request) => {
            if (name !== 'app.yopo.native') throw Error('Unexpected native host')
            return runtime.sendMessage({testFrame:request})
          }
          self.deleteAttempts = []
          for (const method of ['remove', 'removeTree']) {
            bookmarks[method] = async id => {
              self.deleteAttempts.push(id)
              throw Error('Native deletion is forbidden')
            }
          }
        }""")

    def seed(self):
        self.worker.evaluate("""async () => {
          const folder = (title,parentId=self.testBar) => chrome.bookmarks.create({parentId,title})
          const link = (title,parentId=self.testBar) => chrome.bookmarks.create({
            parentId,title,url:'https://example.org/'+title
          })
          await link('Private')
          const code = await folder('Code')
          await link('Docs',code.id)
          const nested = await folder('Nested',code.id)
          await link('Alpha',nested.id)
          await link('Beta',nested.id)
          await link('Chat',code.id)
          await link('Work')
        }""")

    def click(self, selector):
        self.popup.locator(selector).click()
        self.popup.locator("#loading").wait_for(state="hidden")
        expect(self.popup.locator("#error")).to_be_hidden()

    def bind(self, first=False):
        self.click("#preview")
        self.popup.locator("#active").select_option("work")
        expect(self.popup.locator('#active option[value="public"]')).to_have_count(0)
        expect(self.popup.locator("#entries input:checked")).to_have_count(0)
        if first:
            self.popup.locator("#entries label").filter(has_text="Work").locator("input").check()
        self.click("#bind")
        expect(self.popup.locator("#manage")).to_be_visible()
        expect(self.popup.locator("#spaces button")).to_have_count(2)

    def switch(self, title):
        selector = f'#spaces button[title="{title}"]'
        self.click(selector)
        expect(self.popup.locator(selector)).to_have_attribute("aria-pressed", "true")

    def tree(self):
        # A status response comes after the writes already queued in this worker.
        reply = self.popup.evaluate("chrome.runtime.sendMessage({cmd:'status'})")
        state = reply["result"]
        assert not any(state.get(k) for k in ("job", "missing", "pending", "problem", "paused")), state
        result = self.worker.evaluate("""async () => {
          const [root] = await chrome.bookmarks.getTree()
          const bar = root.children.find(n=>n.id===self.testBar)
          const nodes = []
          const visit = node => {
            nodes.push([node.title,node.id,node.parentId])
            node.children?.forEach(visit)
          }
          visit(root)
          return {nodes,bar:bar.children.map(n=>n.title),deletions:self.deleteAttempts}
        }""")
        assert result["deletions"] == []
        return result

    def open_manager(self):
        with self.context.expect_page() as opened:
            self.popup.locator("#open-manager").click()
        page = opened.value
        page.wait_for_url(self.origin + "/manage.html")
        expect(page.locator("#source")).to_be_visible()
        return page


@contextmanager
def profile(pw, path, extension, host):
    assert not path.exists()
    context = pw.chromium.launch_persistent_context(
        path, executable_path=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path,
        headless=True, args=[
            "--disable-extensions-except=" + str(extension), "--load-extension=" + str(extension),
            "--disable-sync", "--disable-background-networking",
        ],
    )
    try:
        context.set_default_timeout(12000)
        yield Profile(context, host)
    finally:
        context.close()


def move(page, profile, host, source, title, destination):
    page.locator("#source").select_option(source)
    expect(page.locator("#tree input:checked")).to_have_count(0)
    before = profile.tree()
    remote = host({"action": "state"})
    row = page.locator("#tree li").filter(has=page.get_by_text(title, exact=True))
    row.locator("input").check()
    page.locator("#destination").select_option(destination)
    page.locator("#preview-move").click()
    expect(page.locator("#move-preview")).to_be_visible()
    consent = page.locator("#confirm-move")
    apply = page.locator("#apply-move")
    expect(consent).not_to_be_checked()
    expect(apply).to_be_disabled()
    if source == "$fixed":
        expect(page.locator("#move-preview")).to_contain_text("坚果云")
    consent.check()
    expect(apply).to_be_enabled()
    assert profile.tree() == before, "Preview or checkbox changed the native tree"
    assert host({"action": "state"})["nodes"] == remote["nodes"], "Preview wrote to SQLite"
    apply.click()
    expect(page.locator("#move-preview")).to_be_hidden()
    expect(page.locator("#notice")).to_be_visible()
    expect(page.locator("#error")).to_be_hidden()


PUBLIC = {"Code", "Docs", "Nested", "Alpha", "Beta", "Chat"}


def verify_daemon(host, moved=False):
    state = host({"action": "state"})
    nodes = state["nodes"]
    assert Counter(n["title"] for n in nodes) == Counter(list(PUBLIC) + ["Work"]), nodes
    assert all(n["deletedAt"] is None for n in nodes)
    ids = {n["title"]: n["id"] for n in nodes}
    for n in nodes:
        expected = "work" if n["title"] == "Work" else "home" if moved and n["title"] == "Beta" else "public"
        assert n["spaceId"] == expected, n
        if n["title"] in {"Code", "Work"} or (moved and n["title"] == "Beta"):
            assert n["parentId"] is None, n
    for folder, expected in [
        ("Code", ["Docs", "Nested", "Chat"]),
        ("Nested", ["Alpha"] if moved else ["Alpha", "Beta"]),
    ]:
        children = [n for n in nodes if n["parentId"] == ids[folder]]
        assert [n["title"] for n in sorted(children, key=lambda child: child["sort"])] == expected
    return ids


def verify_profile(profile, active, first=False, moved=False):
    tree = profile.tree()
    relevant = PUBLIC | {"Work"} | ({"Private"} if first else set())
    items = [n for n in tree["nodes"] if n[0] in relevant]
    assert Counter(n[0] for n in items) == Counter(list(relevant)), tree
    ids = {name: key for name, key, _ in items}
    assert [name for name, _, parent in items if parent == ids["Code"]] == ["Docs", "Nested", "Chat"]
    assert [name for name, _, parent in items if parent == ids["Nested"]] == (
        ["Alpha"] if moved else ["Alpha", "Beta"]
    )
    assert set(tree["bar"]) == {"Code", active} | ({"Private"} if first else set()), tree
    return ids


def exercise(work):
    extension = isolated_copy(work)
    assert (extension / "manage.html").exists(), "Rebuild the Chrome extension before running this test"
    with daemon(work) as host, sync_playwright() as pw:
        with profile(pw, work / "profile-one", extension, host) as one:
            one.click("#check-host")
            expect(one.popup.locator("#host-check")).to_contain_text("已连接本机程序")
            assert not host({"action": "state"})["nodes"]
            one.seed()
            one.bind(first=True)
            assert [n["title"] for n in host({"action": "state"})["nodes"]] == ["Work"]
            original = one.tree()
            manager = one.open_manager()
            move(manager, one, host, "$fixed", "Code", "public")
            ids = verify_daemon(host)
            local_ids = verify_profile(one, "Work", first=True)
            assert all(local_ids[title] == node_id for title, node_id, _ in original["nodes"] if title in local_ids)
            with profile(pw, work / "profile-two", extension, host) as two:
                two.bind()
                second_ids = verify_profile(two, "Work")
                move(manager, one, host, "public", "Beta", "home")
                assert verify_daemon(host, moved=True) == ids
                two.click("#sync")
                for browser, first, previous in [(one, True, local_ids), (two, False, second_ids)]:
                    assert verify_profile(browser, "Work", first, moved=True) == previous
                    browser.switch("家庭")
                    assert verify_profile(browser, "Beta", first, moved=True) == previous
                    browser.click("#sync")
                    browser.click("#sync")
                    assert verify_profile(browser, "Beta", first, moved=True) == previous
                    browser.switch("工作")
                    assert verify_profile(browser, "Work", first, moved=True) == previous
                assert verify_daemon(host, moved=True) == ids
    print("PASS: fixed folder -> public, nested bookmark -> home, two profiles, stable IDs and order")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-management-test-", dir=scratch) as temporary:
        path = Path(temporary).resolve()
        assert path.parent == scratch.resolve()
        exercise(path)
