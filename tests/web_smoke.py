# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Run the embedded Yopo UI against a disposable daemon, database and browser.

Build Yopo, then use `uv run tests/web_smoke.py`. Set YOPO_TEST_BIN for another
binary. YOPO_TEST_BROWSER selects chromium (default), firefox or webkit.
YOPO_TEST_CHROMIUM / YOPO_TEST_FIREFOX / YOPO_TEST_WEBKIT can name a local
Playwright browser. Never uses a running Yopo instance or a real provider.
"""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import threading
import time

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
EXE = "yopo.exe" if os.name == "nt" else "yopo"


def wait_until(condition, message, timeout=12):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if condition():
            return
        time.sleep(0.1)
    raise AssertionError(message)


@contextmanager
def daemon(work):
    data = work / "data"
    session = data / "session.json"
    assert not session.exists(), "Expected an isolated, stopped test instance"
    env = {**os.environ, "YOPO_PORT": "0", "YOPO_DATA_DIR": str(data), "YOPO_TRAY": "0"}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    exe = work / EXE
    process = subprocess.Popen(
        [exe, "serve"], cwd=work, env=env, creationflags=flags, stdout=subprocess.DEVNULL,
    )
    try:
        wait_until(lambda: session.exists() or process.poll() is not None, "Daemon startup timeout")
        assert process.poll() is None, "Test daemon exited during startup"
        port = json.loads(session.read_text(encoding="utf-8"))["port"]
        assert isinstance(port, int) and 0 < port <= 65535
        yield f"http://127.0.0.1:{port}"
    finally:
        try:
            if process.poll() is None and session.exists():
                subprocess.run(
                    [exe, "stop"], cwd=work, env=env, creationflags=flags,
                    check=True, capture_output=True, timeout=10,
                )
                assert process.wait(timeout=10) == 0
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=5)


@contextmanager
def mock_storage():
    """A loopback object store supporting the real daemon's conditional-write probe."""
    files = {}

    class Store(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path not in files:
                return self.send_error(404)
            tag, data = files[self.path]
            self.send_response(200)
            self.send_header("ETag", tag)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_PUT(self):
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            previous = files.get(self.path)
            if self.headers.get("If-None-Match") == "*":
                allowed = not previous
            else:
                allowed = previous and previous[0] == self.headers.get("If-Match")
            if not allowed:
                return self.send_error(412)
            files[self.path] = ('"' + secrets.token_hex(8) + '"', body)
            self.send_response(204)
            self.end_headers()

        def do_DELETE(self):
            previous = files.get(self.path)
            if not previous or previous[0] != self.headers.get("If-Match"):
                return self.send_error(412)
            del files[self.path]
            self.send_response(204)
            self.end_headers()

    with ThreadingHTTPServer(("127.0.0.1", 0), Store) as srv:
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{srv.server_port}", files
        finally:
            srv.shutdown()
            thread.join()


def button(parent, label):
    return parent.get_by_role("button", name=label, exact=True)


class Web:
    def __init__(self, page, origin):
        self.page = page
        self.origin = origin
        self.sidebar = page.locator("#sidebar")
        self.view = page.locator("#view")
        self.dialog = page.get_by_role("dialog")
        self.heading = page.get_by_role("heading", level=1)
        self.titles = self.view.locator("article strong")
        self.search = page.get_by_role("searchbox")
        self.errors = []
        page.on("pageerror", lambda error: self.errors.append(error.name))
        page.context.route("**/*", lambda route: (
            route.continue_() if route.request.url.startswith(origin + "/") else route.abort()
        ))

    def state(self):
        response = self.page.request.get(self.origin + "/api/state", headers={"X-Yopo": "1"}, max_redirects=0)
        assert response.ok
        return response.json()

    def visit(self, fragment, title):
        self.page.goto(self.origin + "/#" + fragment)
        expect(self.heading).to_have_text(title)

    def nav(self, label):
        if not self.sidebar.is_visible():
            button(self.page, "打开侧栏").click()
        self.sidebar.get_by_text(label, exact=True).click()
        expect(self.heading).to_have_text(label)

    def field(self, name):
        return self.dialog.locator(f'[name="{name}"]')

    def save(self):
        self.dialog.locator('[type="submit"]').click()
        expect(self.dialog).to_be_hidden()

    def add(self, title, url=None):
        if url:
            self.page.locator("#add").click()
            self.field("url").fill(url)
        else:
            button(self.view, "新建文件夹").click()
        self.field("title").fill(title)
        self.save()
        expect(button(self.view, title + " 的选项")).to_be_visible()

    def menu(self, title, action):
        button(self.view, title + " 的选项").click()
        button(self.page, action).click()

    def enter_folder(self, name):
        self.view.get_by_text(name, exact=True).click()
        expect(self.heading).to_have_text(name)
        return self.page.url.split("#", 1)[1]

    def check_width(self):
        assert self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Horizontal overflow"


def tree_and_navigation(ui):
    page = ui.page
    ui.visit("all", "全部收藏")
    button(ui.sidebar, "新建空间").click()
    ui.field("name").fill("资料库")
    ui.save()
    expect(ui.heading).to_have_text("资料库")
    sid = next(s["id"] for s in ui.state()["spaces"] if s["name"] == "资料库")
    assert page.url.endswith("#space/" + sid)
    ui.add("工具")
    outer = ui.enter_folder("工具")
    ui.add("开发")
    inner = ui.enter_folder("开发")
    assert inner.startswith("space/" + sid + "/") and inner != outer
    # An invalid URL must keep the editor open and leave the database unchanged.
    revision = ui.state()["revision"]
    page.locator("#add").click()
    ui.field("url").fill("file:///sample.html")
    ui.dialog.locator('[type="submit"]').click()
    expect(ui.dialog.get_by_role("alert")).to_be_visible()
    assert ui.state()["revision"] == revision
    button(ui.dialog, "取消").click()
    ui.add("Alpha", "example.org/alpha")
    test_url = "https://qa:dummy%40example@example.org/beta"
    ui.add("Beta", test_url)
    anchor = ui.view.locator('a[href="' + test_url + '"]')
    expect(anchor).to_be_visible()
    assert "dummy" not in anchor.get_attribute("title")
    assert "dummy" not in ui.view.inner_text()
    ui.menu("Beta", "编辑与移动")
    expect(ui.field("url")).to_have_value(test_url)
    button(ui.dialog, "取消").click()
    expect(ui.titles).to_have_text(["Alpha", "Beta"])
    ui.menu("Beta", "上移")
    expect(ui.titles).to_have_text(["Beta", "Alpha"])
    button(ui.view, "列表视图").click()
    button(page, "切换为深色").click()
    page.reload()
    expect(ui.titles).to_have_text(["Beta", "Alpha"])
    assert page.url.endswith("#" + inner)
    assert page.evaluate("[localStorage['yopo.theme'],localStorage['yopo.layout']]") == ["dark", "list"]
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    assert "list" in ui.view.get_attribute("class").split()
    ui.menu("Alpha", "编辑与移动")
    ui.field("title").fill("Alpha updated")
    ui.field("parentId").select_option("")
    ui.save()
    expect(ui.titles).to_have_text(["Beta"])
    ui.nav("资料库")
    expect(ui.titles).to_have_text(["工具", "Alpha updated"])
    expect(ui.view.locator('a[href="https://example.org/alpha"]')).to_be_visible()
    ui.menu("工具", "编辑与移动")
    # Its own descendants cannot be offered as move destinations.
    expect(ui.field("parentId").locator("option")).to_have_count(1)
    button(ui.dialog, "取消").click()
    ui.nav("家庭")
    ui.search.fill("/beta")
    button(ui.view, "在全部收藏中搜索").click()
    expect(ui.titles).to_have_text(["Beta"])
    assert page.url.endswith("#all")
    button(ui.view, "清空搜索").click()
    expect(ui.heading).to_have_text("全部收藏")
    return sid, inner


def history(ui, inner):
    ui.nav("历史快照")
    button(ui.view, "创建快照").click()
    expect(ui.view.get_by_text("手动备份", exact=True)).to_be_visible()
    ui.nav("资料库")
    ui.menu("工具", "移入回收站")
    ui.save()
    expect(ui.titles).to_have_text(["Alpha updated"])
    assert {n["title"] for n in ui.state()["nodes"] if n["deletedAt"]} == {"工具", "开发", "Beta"}
    ui.nav("回收站")
    expect(ui.titles).to_have_text(["工具"])
    ui.visit(inner, "资料库")  # A bookmarked hash must not open a trashed folder.
    ui.nav("回收站")
    button(ui.view, "恢复 工具").click()
    expect(ui.titles).to_have_count(0)
    ui.visit(inner, "开发")
    expect(ui.titles).to_have_text(["Beta"])
    ui.add("After snapshot", "https://example.org/draft")
    ui.nav("历史快照")
    button(ui.view.locator("article").filter(has_text="手动备份"), "恢复快照").click()
    expect(ui.dialog.locator('[data-testid="restore-counts"]')).to_be_visible()
    expect(ui.dialog).to_contain_text("After snapshot")
    ui.save()
    expect(ui.view.get_by_text("恢复快照前", exact=True)).to_be_visible()
    ui.nav("回收站")
    expect(ui.titles).to_have_text(["After snapshot"])
    ui.visit(inner, "开发")
    expect(ui.titles).to_have_text(["Beta"])


def public_transfer(ui, sid):
    ui.nav("资料库")
    before = ui.state()
    rows = [n for n in before["nodes"] if n["spaceId"] == sid and n["deletedAt"] is None]
    assert {n["title"] for n in rows} == {"工具", "开发", "Beta", "Alpha updated"}
    for to, title in [("public", "公共空间"), (sid, "资料库")]:
        ui.page.locator("[data-act=bulk]").click()
        ui.page.locator("[data-act=select-all]").click()
        ui.page.locator("[data-act=bulk-move]").click()
        ui.page.locator("#move-target").select_option(to)
        expect(ui.dialog).to_contain_text("2 个书签 · 2 个文件夹")
        ui.save()
        expect(ui.heading).to_have_text(title)
        after = ui.state()
        moved = {n["id"]: n for n in after["nodes"] if n["deletedAt"] is None}
        for row in rows:
            item = moved[row["id"]]
            assert item["spaceId"] == to and row["parentId"] == item["parentId"]
            assert item["url"] == row["url"] and item["title"] == row["title"]
        expected = sorted((n for n in rows if n["parentId"] is None), key=lambda n: n["sort"])
        assert sorted((n["id"] for n in expected), key=lambda i: moved[i]["sort"]) == [n["id"] for n in expected]
        assert len(after["nodes"]) == len(before["nodes"])


def narrow_layout(ui):
    ui.page.set_viewport_size({"width": 375, "height": 812})
    ui.nav("家庭")
    expect(ui.sidebar).to_be_hidden()
    ui.add("Mobile", "https://example.org/mobile")
    ui.check_width()
    ui.nav("同步设置")
    ui.check_width()
    ui.page.set_viewport_size({"width": 1280, "height": 880})


def settings(ui, sid, endpoint, files):
    def panel(space):
        return ui.view.locator("section").filter(has=ui.page.get_by_role("heading", name=space, exact=True))

    button(panel("家庭"), "更改设置").click()
    ui.field("kind").select_option("local")
    ui.save()
    expect(panel("家庭")).to_contain_text("仅本地")
    # Only write credentials on Unix when the caller supplies an isolated test keyring.
    if os.name != "nt" and os.getenv("YOPO_TEST_KEYRING") != "1":
        return
    secret = secrets.token_hex(16)

    def provider(kind, address):
        ui.field("kind").select_option(kind)
        ui.field("endpoint").fill(address)
        ui.field("username").fill("fixture")
        if kind == "s3":
            ui.field("bucket").fill("bookmarks")
        ui.field("password").fill(secret)
        ui.save()

    button(panel("资料库"), "更改设置").click()
    provider("s3", endpoint)
    expect(panel("资料库")).to_contain_text("独立配置")
    button(panel("资料库"), "首次同步").click()
    expect(panel("资料库")).to_contain_text("已同步")
    custom = json.loads(files[f"/bookmarks/yopo/v1/{sid}.json"][1])
    assert custom["space"]["id"] == sid
    button(ui.view, "配置默认存储").click()
    provider("webdav", endpoint + "/dav/")
    expect(button(ui.view, "更改默认存储")).to_be_visible()
    wait_until(lambda: ui.state()["defaultSync"]["lastSync"], "Default WebDAV sync did not finish")
    library = json.loads(files["/dav/yopo-library.json"][1])
    assert library["schema"] == 2 and library["spaces"]["public"]["builtin"] is True
    assert set(library["spaces"]) == {"work", "public"}
    assert secret not in json.dumps(ui.state()) and secret not in ui.page.content()
    button(ui.view, "更改默认存储").click()
    expect(ui.field("password")).to_have_value("")
    button(ui.dialog, "取消").click()


def navigation_settings(ui):
    """Open existing settings from the homepage without relying on the tray."""
    page = ui.page
    before = ui.state()
    stored = before["defaultSync"]
    page.goto(ui.origin + "/")
    page.locator("[data-act=settings]").click()
    panel = page.locator("#settings-panel")
    expect(panel).to_contain_text(before["daemonVersion"])
    panel.locator("[data-act=sync]").click()
    expect(page).to_have_url(ui.origin + "/#sync")
    expect(ui.heading).to_have_text("同步设置")
    ui.view.locator("[data-act=default-config]").click()
    kind = "webdav" if stored["kind"] == "local" else stored["kind"]
    expect(ui.field("kind")).to_have_value(kind)
    expect(ui.field("endpoint")).to_have_value(stored["endpoint"])
    expect(ui.field("password")).to_have_value("")
    button(ui.dialog, "取消").click()
    after = ui.state()
    for field in ("revision", "nodes", "spaces", "locale", "syncPaused", "navigationRevision"):
        assert before[field] == after[field], field
    for field in ("kind", "endpoint", "username", "bucket", "region"):
        assert stored[field] == after["defaultSync"][field], field


def exercise(work):
    shutil.copy2(os.environ.get("YOPO_TEST_BIN", ROOT / "target" / "debug" / EXE), work / EXE)
    with sync_playwright() as p, mock_storage() as (endpoint, files):
        name = os.getenv("YOPO_TEST_BROWSER", "chromium")
        engine = {"chromium": p.chromium, "firefox": p.firefox, "webkit": p.webkit}[name]
        if name == "webkit" and os.name == "nt":
            # Windows WebKit can take several seconds to render a dialog save
            # and its subsequent state refresh, even on a local connection.
            expect.set_options(timeout=20_000)
        browser = engine.launch(executable_path=os.getenv("YOPO_TEST_" + name.upper()), headless=True)
        try:
            with daemon(work) as origin, browser.new_context(color_scheme="light", service_workers="block") as ctx:
                ui = Web(ctx.new_page(), origin)
                sid, inner = tree_and_navigation(ui)
                history(ui, inner)
                public_transfer(ui, sid)
                narrow_layout(ui)
                settings(ui, sid, endpoint, files)
                navigation_settings(ui)
                before = ui.state()
                assert not ui.errors, ui.errors
            with daemon(work) as origin, browser.new_context(service_workers="block") as ctx:
                ui = Web(ctx.new_page(), origin)
                navigation_settings(ui)
                ui.visit(inner, "开发")
                expect(ui.titles).to_have_text(["Beta"])
                after = ui.state()
                assert after["nodes"] == before["nodes"] and after["spaces"] == before["spaces"]
                assert [(s["spaceId"], s["mode"], s["kind"]) for s in after["sync"]] == [
                    (s["spaceId"], s["mode"], s["kind"]) for s in before["sync"]
                ]
                assert not ui.errors, ui.errors
        finally:
            browser.close()


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="web-smoke-", dir=scratch) as directory:
        exercise(Path(directory).resolve())
    print("PASS: embedded Web UI, bookmark tree, history, mobile layout, settings and restart")
