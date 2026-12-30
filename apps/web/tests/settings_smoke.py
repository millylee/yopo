# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise settings in a fresh browser with only built assets and a fake local service."""
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from public_smoke import BRAND, BUILD, ORIGIN, node

STATIC = Path(os.getenv("YOPO_TEST_BUILD", BUILD))
# Mirror the local service policy in src/server.rs, including restrictions on inline styles.
CSP = ("default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; "
       "base-uri 'none'; form-action 'self'")
DESKTOP = {"width": 1280, "height": 800}
MOBILE = {"width": 320, "height": 720}


def exercise(page):
    state = dict(
        ok=True, revision=1, daemonVersion="7.3.1", buildId="abcdef12", buildChannel="preview",
        desktopUpdateVersion=1,
        navigationVersion=1, navigationRevision=1,
        spacePrefsVersion=1, locale="zh-CN", syncPaused=False, snapshots=[], sync=[], nodes=[],
        spaces=[dict(id="work", name="工作"), dict(id="home", name="家庭")],
        defaultSync=dict(kind="local", lastSync=None, error=None, dirty=False,
                         endpoint="", username="", bucket="", region=""),
    )
    offline = False
    writes, errors, checks = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda msg: errors.append(msg.text) if "Content Security Policy" in msg.text else None)

    def respond(route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(ORIGIN + "/"):
            errors.append("unexpected external request")
            return route.abort()
        if path == "/api/state" and req.method == "GET":
            return route.abort("connectionrefused") if offline else route.fulfill(json=state)
        if path == "/api/command" and req.method == "POST":
            cmd = req.post_data_json
            if cmd == {"action": "checkDesktopUpdate"}:
                checks.append(cmd)
                if len(checks) > 1:
                    return route.abort("connectionrefused")
                return route.fulfill(json=dict(ok=True, version="7.3.1", buildChannel="release", buildId="12345678"))
            # Fetching navigation metadata is a read, even though it uses POST.
            if state.get("navigationVersion") and cmd == {"action": "navigationMeta"}:
                return route.fulfill(json=dict(ok=True, revision=state["revision"], items=[], pins=[],
                                               navigationRevision=state["navigationRevision"]))
            writes.append(cmd)
            if cmd.get("action") == "preferences" and set(cmd) == {"action", "locale"}:
                state["locale"] = cmd["locale"]
                return route.fulfill(json={"ok": True})
        if path in {"/", "/app.js", "/styles.css"} and req.method == "GET":
            return route.fulfill(path=STATIC / (path[1:] or "index.html"), headers={"Content-Security-Policy": CSP})
        if path.startswith("/brand/") and req.method == "GET":
            return route.fulfill(path=BRAND / Path(path).name)
        errors.append((req.method, path))
        return route.abort()

    page.context.route("**/*", respond)
    page.set_default_timeout(5000)
    page.goto(ORIGIN + "/")
    root = page.locator("html")
    trigger = page.locator("header button[data-act=settings]")
    panel = page.locator("#settings-panel")
    sync = panel.locator("[data-act=sync]")
    spaces = panel.locator("[data-act=workspaces]")
    language = panel.locator("#settings-language")
    status = panel.locator("[role=status]")
    retry = panel.locator("[data-act=settings-retry]")
    query = page.locator("#query")

    def open_settings():
        expect(trigger).to_be_in_viewport(ratio=1)
        expect(trigger.locator("svg")).to_be_visible()
        trigger.click()
        expect(trigger).to_have_attribute("aria-expanded", "true")
        expect(panel).to_have_role("dialog")
        expect(panel).to_be_visible()

    def check_layout():
        expect(panel).to_be_in_viewport(ratio=0.99)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")
        for control in (sync, spaces, language, panel.locator("[data-theme=dark]")):
            control.click(trial=True)

    def view_storage(kind, endpoint=""):
        sync.click()
        expect(page).to_have_url(ORIGIN + "/#sync")
        expect(panel).to_be_hidden()
        expect(page.locator("h1")).to_have_text("同步设置")
        expect(query).to_have_value("")
        page.locator("[data-act=default-config]").click()
        expect(page.locator("#provider-kind")).to_have_value(kind)
        expect(page.locator("#modal [name=endpoint]")).to_have_value(endpoint)
        expect(page.locator("#modal [name=password]")).to_have_value("")
        page.locator("#modal .actions [data-act=cancel]").click()
        page.go_back()
        expect(trigger).to_be_visible()

    # Empty library. Keyboard focus, light dismissal and search must continue to work.
    expect(page.locator(".results .empty")).to_be_visible()
    expect(trigger).to_have_accessible_name("设置")
    expect(trigger).to_have_text("设置", use_inner_text=True)
    trigger.press("Enter")
    expect(sync).to_be_focused()
    page.keyboard.press("Tab")
    expect(spaces).to_be_focused()
    page.keyboard.press("Escape")
    expect(trigger).to_be_focused()
    expect(trigger).to_have_attribute("aria-expanded", "false")
    expect(panel).to_be_hidden()
    trigger.press("Space")
    expect(sync).to_be_focused()
    query.click()
    expect(panel).to_be_hidden()
    open_settings()
    page.keyboard.press("/")
    expect(query).to_be_focused()
    expect(panel).to_be_hidden()
    query.fill("example")
    open_settings()
    expect(sync).to_contain_text("WebDAV")
    expect(sync).to_contain_text("S3")
    expect(status).to_contain_text("本地服务已连接")
    expect(panel).to_contain_text(state["daemonVersion"])
    expect(panel.locator(".settings-version")).to_contain_text("预览版 · v7.3.1 · abcdef12")
    links = panel.locator(".settings-updates a")
    expect(links.nth(0)).to_have_attribute("href", "https://yopo.milly.me/#install")
    expect(links.nth(1)).to_have_attribute("href", "https://github.com/millylee/yopo/releases")
    assert checks == []
    update = panel.locator("#check-desktop-update")
    update.click()
    expect(panel.locator('[data-update="available"]')).to_contain_text("官网正式版 · v7.3.1")
    update.click()
    expect(panel.locator('[data-update="offline"]')).to_contain_text("检查失败")
    assert len(checks) == 2
    expect(retry).to_have_count(0)
    check_layout()
    view_storage("webdav")

    # Inspect existing remote settings without submitting credentials or starting a sync.
    state["nodes"] = [node("example", "Example")]
    state["revision"] += 1
    endpoint = "https://storage.invalid/private/"
    state["defaultSync"].update(kind="webdav", endpoint=endpoint, username="test-only", lastSync=100)
    state["syncPaused"] = True
    page.set_viewport_size(MOBILE)
    page.reload()
    expect(page.locator(".site")).to_have_text("Example")
    expect(trigger).to_have_attribute("data-alert", "paused")
    open_settings()
    expect(sync.locator("[data-state=paused]")).to_be_visible()
    expect(panel).not_to_contain_text("test-only")
    expect(panel).not_to_contain_text(endpoint)
    check_layout()
    view_storage("webdav", endpoint)
    state["syncPaused"] = False
    state["defaultSync"].update(kind="s3", bucket="fixture", region="us-east-1", error="test failure")
    page.reload()
    expect(trigger).to_have_attribute("data-alert", "error")
    open_settings()
    expect(sync.locator("[data-state=error]")).to_be_visible()
    view_storage("s3", endpoint)
    assert not writes, writes

    # Local theme and service-backed locale are shared with the management UI.
    state["defaultSync"]["error"] = None
    page.reload()
    open_settings()
    panel.locator("[data-theme=dark]").click()
    expect(root).to_have_attribute("data-theme", "dark")
    expect(panel.locator("[data-theme=dark]")).to_have_attribute("aria-pressed", "true")
    page.reload()
    expect(root).to_have_attribute("data-theme", "dark")
    open_settings()
    panel.locator("[data-theme=light]").click()
    expect(root).to_have_attribute("data-theme", "light")
    assert not writes, writes
    for code, title, sync_label, spaces_label, language_label, connected in [
        ("en", "Settings", "Sync settings", "Manage spaces", "Language", "Local service connected"),
        ("zh-TW", "設定", "同步設定", "空間管理", "介面語言", "本機服務已連線"),
        ("zh-CN", "设置", "同步设置", "空间管理", "界面语言", "本地服务已连接"),
    ]:
        language.select_option(code)
        expect(root).to_have_attribute("lang", code)
        expect(language).to_have_value(code)
        expect(trigger).to_have_accessible_name(title)
        expect(sync).to_contain_text(sync_label)
        expect(spaces).to_contain_text(spaces_label)
        expect(language).to_have_accessible_name(language_label)
        expect(status).to_contain_text(connected)
        expect(language).to_be_enabled()
        check_layout()

    spaces.click()
    expect(page).to_have_url(ORIGIN + "/#workspaces")
    expect(page.locator("h1")).to_have_text("空间管理")
    expect(page.locator("[data-space=work]")).to_be_visible()
    page.set_viewport_size(DESKTOP)
    sidebar_language = page.locator("#sidebar #language")
    expect(sidebar_language).to_have_value("zh-CN")
    sidebar_language.select_option("en")
    expect(page.locator("h1")).to_have_text("Manage spaces")
    page.locator("#theme").click()
    expect(root).to_have_attribute("data-theme", "dark")
    page.locator("#sidebar [data-act=nav]").click()
    page.locator(".navigator button.theme").click()
    expect(root).to_have_attribute("data-theme", "light")
    page.reload()
    open_settings()
    expect(language).to_have_value("en")
    expect(panel.locator("[data-theme=light]")).to_have_attribute("aria-pressed", "true")
    check_layout()

    # Use the app's visibility refresh path, without waiting for a polling interval.
    state["daemonVersion"] = "7.3.2"
    state["buildChannel"] = "release"
    state["buildId"] = "12345678"
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(panel).to_contain_text("7.3.2")
    expect(panel).to_contain_text("Release · v7.3.2 · 12345678")
    del state["buildChannel"], state["buildId"], state["desktopUpdateVersion"]
    page.reload()
    open_settings()
    expect(panel.locator(".settings-version")).to_have_text("v7.3.2")
    update.click()
    expect(panel.locator('[data-update="legacy"]')).to_be_visible()
    assert len(checks) == 2
    offline = True
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(trigger).to_have_attribute("data-alert", "offline")
    expect(status).to_contain_text("Local service disconnected")
    expect(language).to_be_disabled()
    offline = False
    with page.expect_response(ORIGIN + "/api/state"):
        retry.click()
    expect(status).to_contain_text("Local service connected")
    expect(language).to_be_enabled()
    expect(retry).to_have_count(0)
    expect(page.locator("#banner")).to_be_hidden()

    # Legacy services omit these optional capabilities. Direct navigation remains usable.
    for key in ("locale", "daemonVersion", "spacePrefsVersion", "navigationVersion", "navigationRevision", "syncPaused"):
        del state[key]
    page.reload()
    open_settings()
    for unavailable in (spaces, language, panel.locator(".settings-version")):
        expect(unavailable).to_have_count(0)
    expect(sync).to_be_enabled()
    panel.locator("[data-theme=dark]").click()
    expect(root).to_have_attribute("data-theme", "dark")
    sync.click()
    expect(page.locator("[data-act=default-config]")).to_be_visible()
    expect(page.locator("#language")).to_have_count(0)
    assert writes == [dict(action="preferences", locale=code) for code in ("en", "zh-TW", "zh-CN", "en")], writes
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("YOPO_TEST_CHROMIUM"), headless=True)
        try:
            for fallback in (False, True):
                with browser.new_context(service_workers="block", viewport=DESKTOP, color_scheme="light",
                                         has_touch=fallback) as context:
                    if fallback:
                        # Simulate browsers without native popovers in a separate, touch-capable context.
                        context.add_init_script("delete HTMLElement.prototype.showPopover")
                    exercise(context.new_page())
        finally:
            browser.close()
    print("PASS: Settings navigation, storage, locales, theme, keyboard, mobile, reconnect and legacy service")
