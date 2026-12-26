# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Run after building the Web UI. All assets and API calls are intercepted.

This test never opens the user's browser profile or connects to a running daemon.
"""

import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


PROJECT = Path(__file__).resolve().parents[1]
BUILD = PROJECT / ".output"
BRAND = PROJECT.parents[1] / "assets" / "brand"
ORIGIN = "http://127.0.0.1:48017"


def node(key, title, space="work", parent=None, folder=False, sort=1):
    return dict(id=key, title=title, type="folder" if folder else "bookmark", spaceId=space,
                parentId=parent, sort=sort, deletedAt=None,
                url="" if folder else f"https://example.org/{title.lower()}")


def exercise(page):
    state = {
        "ok": True, "revision": 7, "transferVersion": 1, "snapshots": [], "sync": [],
        "defaultSync": dict(kind="local", lastSync=None, error=None, dirty=False,
                            endpoint="", username="", bucket="", region=""),
        "spaces": [dict(id="work", name="工作"), dict(id="home", name="家庭"),
                   dict(id="public", name="公共空间")],
        "nodes": [
            node("shared", "Shared", space="public"),
            node("tools", "Tools", folder=True),
            node("build", "Build", parent="tools", folder=True),
            node("alpha", "Alpha", parent="build"),
            node("beta", "Beta", sort=2),
            node("duplicate", "Beta", space="home"),
        ],
    }
    test_url = "https://test-only:p%40ss@example.org/alpha"
    state["nodes"][3]["url"] = test_url
    writes = []
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def respond(route):
        req = route.request
        if not req.url.startswith(ORIGIN + "/"):
            return route.abort()
        path = urlsplit(req.url).path
        if path == "/api/state":
            return route.fulfill(json=state)
        if path == "/api/command":
            cmd = req.post_data_json
            writes.append(cmd)
            assert cmd["transfer"] and cmd["action"] == "apply" and cmd["clientId"] == "web"
            assert cmd["revision"] == state["revision"]
            for change in cmd["changes"]:
                old = state["nodes"].index(change["before"])
                state["nodes"][old] = change["after"]
            state["revision"] += 1
            return route.fulfill(json={"ok": True, "status": "committed", "revision": state["revision"]})
        if path in {"/", "/app.js", "/styles.css"}:
            return route.fulfill(path=BUILD / (path[1:] or "index.html"))
        if path.startswith("/brand/"):
            return route.fulfill(path=BRAND / Path(path).name)
        return route.abort()

    page.context.route("**/*", respond)
    page.set_default_timeout(6000)

    def check_width():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    titles = page.locator("#view article strong")
    page.goto(ORIGIN + "/#all")
    expect(titles).to_have_text(["Shared", "Tools", "Beta", "Beta"])
    expect(page.locator("#spaces [data-act=all] .count")).to_have_text("4")
    expect(page.locator('#spaces [data-id="work"] .count')).to_have_text("2")
    page.locator('#spaces [data-id="work"]').click()
    expect(titles).to_have_text(["Shared", "Tools", "Beta"])
    page.set_viewport_size({"width": 360, "height": 760})
    check_width()
    page.locator("[data-act=bulk]").click()
    rows = page.locator(".batch-list input")
    expect(rows).to_have_count(4)
    expect(page.locator('.batch-list input[data-id="shared"]')).to_have_count(0)
    check_width()
    page.locator("#query").fill("alpha")
    expect(rows).to_have_count(1)
    expect(page.locator(".batch-list")).not_to_contain_text("test-only")
    expect(page.locator(".batch-list")).to_contain_text("https://example.org/alpha")
    page.locator("[data-act=select-all]").click()
    expect(rows).to_be_checked()
    page.locator("[data-act=invert]").click()
    expect(rows).not_to_be_checked()
    page.locator("[data-act=clear]").click()
    page.locator('.batch-list input[data-id="alpha"]').check()
    page.locator('.batch-list input[data-id="tools"]').check()
    expect(page.locator('.batch-list input[data-id="alpha"]')).to_be_disabled()
    page.locator('.batch-list input[data-id="beta"]').check()
    page.locator("[data-act=bulk-move]").click()
    target = page.locator("#move-target")
    expect(target).to_have_value("public")
    expect(page.locator("#fields")).to_contain_text("保留完整网址")
    target.select_option("home")
    expect(page.locator("#save")).to_be_disabled()
    expect(page.locator("#fields [role=alert]")).to_be_visible()
    assert not writes
    target.select_option("public")
    expect(page.locator("#save")).to_be_enabled()
    check_width()
    page.locator("#save").click()
    expect(page.locator("h1")).to_have_text("公共空间")
    expect(titles).to_have_text(["Shared", "Tools", "Beta"])
    assert len(writes) == 1
    assert next(c["after"]["url"] for c in writes[0]["changes"] if c["after"]["id"] == "alpha") == test_url
    assert [(c["after"]["id"], c["after"]["parentId"]) for c in writes[0]["changes"]] == [
        ("tools", None), ("build", "tools"), ("alpha", "build"), ("beta", None)
    ]
    page.set_viewport_size({"width": 1240, "height": 860})
    page.locator("#query").fill("alpha")
    link = page.locator("#view article a.main")
    expect(link).to_have_attribute("href", test_url)
    expect(link).to_have_attribute("title", "Alpha · https://example.org/alpha")
    page.locator("[data-act=clear]").click()
    page.locator('[data-act=menu][data-id="shared"]').click()
    page.locator("[data-act=move-to-space]").click()
    target.select_option("home")
    page.locator("#save").click()
    expect(page.locator("h1")).to_have_text("家庭")
    expect(titles).to_have_text(["Tools", "Beta", "Beta", "Shared"])
    assert len(writes) == 2
    state["publicConflict"] = True
    page.reload()
    expect(titles).to_have_text(["Beta", "Shared"])
    expect(page.locator("[data-act=bulk]")).to_have_count(0)
    del state["transferVersion"], state["publicConflict"]
    page.reload()
    expect(titles).to_have_text(["Beta", "Shared"])
    expect(page.locator("[data-act=bulk]")).to_have_count(0)
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path, headless=True,
        )
        try:
            with browser.new_context(service_workers="block", color_scheme="dark") as context:
                exercise(context.new_page())
        finally:
            browser.close()
    print("PASS: Web public section, nested selection, duplicate rejection, cross-space move and legacy mode")
