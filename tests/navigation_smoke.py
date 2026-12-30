# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise the embedded navigation page with a disposable library and no external sites.

Set YOPO_TEST_BIN and optionally YOPO_PRIOR_BIN to exercise an older writer on
the same temporary database. YOPO_NAV_LARGE=1 adds a 50,000-node render check.
"""
from base64 import b64decode
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import time
from urllib.request import ProxyHandler, Request, build_opener
import json

from playwright.sync_api import expect, sync_playwright
from web_smoke import EXE, ROOT, daemon

HTTP = build_opener(ProxyHandler({}))
PNG = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


def api(origin, **payload):
    url = origin + ("/api/command" if payload else "/api/state")
    request = Request(url, json.dumps(payload).encode() if payload else None,
                      headers={"X-Yopo": "1", "Content-Type": "application/json"})
    with HTTP.open(request, timeout=30) as reply:
        result = json.load(reply)
        assert result["ok"], result.get("error")
        return result


def stage_build(work, binary):
    # Replace the private test executable by name. Windows can keep the
    # previous image mapped after process exit and reject an in-place copy.
    staged = work / (EXE + ".next")
    shutil.copy2(binary, staged)
    deadline = time.monotonic() + 5
    while True:
        try:
            staged.replace(work / EXE)
            return
        except OSError as error:
            if getattr(error, "winerror", None) not in (5, 32, 1224) or time.monotonic() >= deadline:
                raise
            time.sleep(0.1)


def seed(work, binary, rows):
    stage_build(work, binary)
    with daemon(work) as base:
        api(base, action="preferences", syncPaused=True, locale="zh-CN")
        api(base, action="configure", spaceId="home", kind="local")
    with sqlite3.connect(work / "data" / "yopo.db") as db:
        db.executemany("INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)", rows)
        db.commit()
    db.close()


def exercise(work, browser, binary, prior):
    url = "https://site.invalid/guide"
    seed(work, prior or binary, [
        ("folder", "work", None, "folder", "项目", "", 1, None),
        ("project", "work", "folder", "bookmark", "Project", url, 2, None),
        ("guide", "work", None, "bookmark", "Guide", url, 1, None),
        ("team", "public", None, "bookmark", "Team", "https://team.invalid/", 1, None),
        ("home", "home", None, "bookmark", "Home", "https://test:dummy@home.invalid/", 1, None),
    ])
    with daemon(work) as base:
        api(base, action="snapshot")
        before = api(base)
    if prior:
        stage_build(work, binary)
    with daemon(work) as base, browser.new_context(service_workers="block") as context:
        errors = []
        actions = []

        def guard(route):
            request = route.request
            if not request.url.startswith(base + "/"):
                errors.append("unexpected external request")
                return route.abort()
            if request.method == "POST":
                actions.append(request.post_data_json)
            route.continue_()

        context.route("**/*", guard)
        page = context.new_page()
        page.set_default_timeout(8000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base)
        cards = page.locator(".navigator article")
        item = page.locator('article[data-id="project"]')
        expect(cards).to_have_count(4)
        expect(page.locator('[data-view="mixed"]')).to_have_attribute("aria-pressed", "true")
        assert "dummy" not in page.locator("body").inner_text()
        page.locator(".spaces [data-id=work]").click()
        expect(cards).to_have_count(3)
        page.locator("[data-folder=folder]").click()
        expect(cards).to_have_count(1)
        item.locator(".edit").click()
        dialog = page.get_by_role("dialog")
        dialog.locator("[name=description]").fill("Release notes")
        dialog.locator("[name=pin]").check()
        for kind in ("icon", "cover"):
            dialog.locator(f"input[name={kind}]").set_input_files(
                {"name": kind+".png", "mimeType": "image/png", "buffer": PNG})
            expect(dialog.locator(".nav-upload img")).to_have_count(1 if kind == "icon" else 2)
        dialog.locator("[type=submit]").click()
        expect(dialog).to_be_hidden()
        expect(item.locator(".preview img")).to_be_visible()
        page.locator(".spaces [data-id=work]").click()
        expect(cards).to_have_count(3)
        expect(page.locator(".featured .site")).to_have_text("Project")
        page.locator("#query").fill("release notes")
        expect(cards).to_have_count(1)
        expect(item).to_contain_text("Release notes")
        page.locator("#query").fill("")
        expect(cards).to_have_count(3)
        expect(page.locator("article[data-id=guide]")).not_to_contain_text("Release notes")
        for view in ("gallery", "compact", "mixed"):
            page.locator(f'[data-view="{view}"]').click()
            page.reload()
            expect(page.locator(f".results.{view}")).to_be_visible()
            expect(item.locator(".preview img")).to_have_count(0 if view == "compact" else 1)
            for width in (375, 760, 1440):
                page.set_viewport_size({"width": width, "height": 850})
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (view, width)
        page.locator("[data-act=manage]").click()
        expect(page.locator("#view")).to_be_visible()
        expect(page.locator("#sidebar")).to_be_visible()
        page.locator("#sidebar [data-act=nav]").click()
        expect(cards).to_have_count(4)
        assert not errors, errors
        reads = [m for m in actions if m["action"] == "navigationImages"]
        assert reads and all(0 < len(m["images"]) <= 8 for m in reads)
        assert {m["action"] for m in actions} == {"navigationMeta", "navigationImages", "navigationSave"}
        after = api(base)
        for key in ("revision", "nodes", "spaces", "sync", "defaultSync", "locale", "syncPaused", "snapshots"):
            assert before[key] == after[key], key
        meta = api(base, action="navigationMeta")
        assert len(meta["items"]) == len(meta["pins"]) == 1
        assert "data:image" not in json.dumps([after, meta])
        page.goto(base + "/#sync/navigation")
        panel = page.locator("#navigation")
        transfer = panel.locator("[data-act=navigation-transfer]")
        panel.locator("[name=navSpace]").select_option("work")
        expect(panel.locator("[name=screenshots]")).not_to_be_checked()
        with page.expect_download() as exported:
            transfer.click()
        archive = work / "navigation.json"
        exported.value.save_as(archive)
        assert "site.invalid" not in archive.read_text(encoding="utf8")
        api(base, action="navigationSave", id="project", description="Changed", cover=None,
            revision=meta["revision"], navigationRevision=meta["navigationRevision"])
        page.reload()
        panel.locator("[name=navSpace]").select_option("work")
        mode = panel.locator("[name=navMode]")
        mode.select_option("upload")
        expect(transfer).to_be_disabled()
        mode.select_option("import")
        panel.locator('input[type="file"]').set_input_files(archive)
        transfer.click()
        expect(panel.locator(".move-summary")).to_contain_text("冲突 1")
        assert api(base, action="navigationMeta")["items"][0]["description"] == "Changed"
        transfer.click()
        expect(panel.locator(".move-summary")).to_be_hidden()
        assert api(base, action="navigationMeta")["items"] == meta["items"]
        assert api(base)["nodes"] == before["nodes"] and not errors
    if prior:
        stage_build(work, prior)
        with daemon(work) as base:
            state = api(base)
            assert state["nodes"] == before["nodes"] and state["sync"] == before["sync"]
            node = next(n for n in state["nodes"] if n["id"] == "project")
            api(base, action="apply", clientId="old", id="legacy-edit", changes=[
                {"before": node, "after": {**node, "title": "Renamed"}}])
        stage_build(work, binary)
    with daemon(work) as base:
        reloaded = api(base, action="navigationMeta")
        assert reloaded["items"] == meta["items"] and reloaded["pins"] == meta["pins"]
        if prior:
            assert any(n["title"] == "Renamed" for n in api(base)["nodes"])
    print("PASS: mixed navigation, card editing, search, layout, management and restart",
          "including legacy writer" if prior else "")


def large(work, browser, binary, selector):
    seed(work, binary, ((f"n{i}", "work", None, "bookmark", f"Example {i}",
                         f"https://sample.invalid/{i}", i, None) for i in range(50_000)))
    with daemon(work) as base, browser.new_context(service_workers="block") as context:
        page = context.new_page()
        requests = []
        page.on("request", lambda req: requests.append(req.url))
        context.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort())
        start = time.perf_counter()
        page.goto(base)
        page.locator(selector).first.click(trial=True, timeout=60_000)
        elapsed = time.perf_counter() - start
        count = page.locator("article").count()
        assert 0 < count <= 100 and all(url.startswith(base + "/") for url in requests)
        print(f"PASS: 50,000 nodes, {count} rendered, {selector} actionable in {elapsed:.2f}s")


if __name__ == "__main__":
    new = Path(os.environ.get("YOPO_TEST_BIN", ROOT / "target" / "debug" / EXE)).resolve()
    old = os.environ.get("YOPO_PRIOR_BIN")
    os.environ["YOPO_TRAY"] = "0"
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(executable_path=os.environ.get("YOPO_TEST_CHROMIUM"))
        with tempfile.TemporaryDirectory(prefix="nav-web-") as tmp:
            exercise(Path(tmp), chrome, new, old)
        if os.environ.get("YOPO_NAV_LARGE") == "1":
            for binary, selector in [(old, "#view article a"), (new, ".results article a")]:
                if binary:
                    with tempfile.TemporaryDirectory(prefix="nav-large-") as tmp:
                        large(Path(tmp), chrome, binary, selector)
        chrome.close()
