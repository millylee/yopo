# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Isolated browser smoke. All requests are fulfilled locally or rejected."""
import base64
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from public_smoke import node, BUILD, BRAND, ORIGIN

STATIC = Path(os.getenv("YOPO_TEST_BUILD", BUILD))
PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="


def exercise(page):
    state = {
        "ok": True, "revision": 9, "navigationVersion": 1, "navigationRevision": 1, "navigationTransferVersion": 1,
        "transferVersion": 1, "snapshots": [], "sync": [], "locale": "zh-CN",
        "defaultSync": dict(kind="local", lastSync=None, error=None, dirty=False,
                            endpoint="", username="", bucket="", region=""),
        "spaces": [dict(id="work", name="工作"), dict(id="home", name="家庭"), dict(id="public", name="公共空间")],
        "nodes": [
            node("shared", "Shared", space="public"), node("tools", "Tools", folder=True),
            node("build", "Build", parent="tools", folder=True), node("alpha", "Alpha", parent="build"),
            node("beta", "Beta"), node("duplicate", "Beta", space="home"),
            *[node(f"x{i}", f"Another title {i}", sort=i+5) for i in range(160)],
        ],
    }
    state["nodes"][3]["url"] = "https://fixture:secret@example.org/alpha"
    cards = {f"x{i}": dict(id=f"x{i}", icon='b'*64) for i in range(160)}
    for i in (5, 6, 7):
        del cards[f"x{i}"]
        state["nodes"][6+i]["url"] = f"https://site{i}.org/path"
    held, sites = [], []
    transfers, archive = [], {"version": 1, "spaceId": "work"}
    cards["alpha"] = dict(id="alpha", description="Map colors", cover="a"*64)
    pins = [dict(id="beta", spaceId="work", rank=0)]
    images, errors, writes = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def respond(route):
        req = route.request
        if not req.url.startswith(ORIGIN + "/"):
            errors.append("unexpected external request")
            return route.abort()
        path = urlsplit(req.url).path
        if path == "/api/state":
            return route.fulfill(json=state)
        if path == "/api/command":
            cmd = req.post_data_json
            assert req.headers["x-yopo"] == "1" and state.get("navigationVersion")
            if cmd["action"] == "navigationMeta":
                return route.fulfill(json=dict(ok=True, revision=state["revision"], navigationRevision=state["navigationRevision"],
                                               items=list(cards.values()), pins=pins))
            if cmd["action"] == "navigationImages":
                batch = cmd["images"]
                assert 0 < len(batch) <= 8 and len(set((v["id"], v["kind"]) for v in batch)) == len(batch)
                images.extend(batch)
                return route.fulfill(json=dict(ok=True, images=[dict(i, data=PNG) for i in batch]))
            if cmd["action"] == "navigationSite":
                assert cmd["confirmed"] and cmd["revision"] == state["revision"]
                sites.append(cmd)
                if cmd["kind"] == "page":
                    return route.fulfill(json=dict(ok=True, navigationRevision=state["navigationRevision"],
                                                   status="ok", description="Page memo", cover=PNG))
                state["navigationRevision"] += 1
                if len(sites) == 1:
                    held.append(route)
                    return
                return route.fulfill(json=dict(ok=True, navigationRevision=state["navigationRevision"], status="ok"))
            if cmd["action"] == "navigationClearCache":
                writes.append(cmd)
                state["navigationRevision"] += 1
                return route.fulfill(json=dict(ok=True, navigationRevision=state["navigationRevision"]))
            if cmd["action"] == "navigationTransfer":
                assert cmd["spaceId"] == "work" and cmd["revision"] == state["revision"]
                assert cmd["navigationRevision"] == state["navigationRevision"]
                assert isinstance(cmd["screenshots"], bool)
                if cmd["mode"] == "import":
                    assert cmd["archive"] == archive
                result = dict(ok=True, cards=2, pins=1, images=1, skipped=3, conflicts=1, removed=2)
                if cmd["mode"] == "export":
                    result["archive"] = archive
                elif cmd.get("confirmed"):
                    assert cmd["token"] == "d" * 64
                    assert {k: v for k, v in cmd.items() if k not in {"token", "confirmed"}} == transfers[-1]
                    state["navigationRevision"] += 1
                else:
                    result["token"] = "d" * 64
                transfers.append(cmd)
                return route.fulfill(json=dict(result, navigationRevision=state["navigationRevision"]))
            assert cmd["action"] == "navigationSave"
            assert cmd["revision"] == state["revision"] and cmd["navigationRevision"] == state["navigationRevision"]
            writes.append(cmd)
            key = cmd["id"]
            item = cards.setdefault(key, dict(id=key))
            for field in ["description", "cover", "icon", "preview"]:
                if field not in cmd:
                    continue
                if cmd[field] is None:
                    item.pop(field, None)
                elif field in ["icon", "cover"]:
                    assert cmd[field].startswith("data:image/png;base64,")
                    item[field] = "c"*64
                else:
                    item[field] = cmd[field]
            if "pin" in cmd:
                pin = cmd["pin"]
                pins[:] = [p for p in pins if p["id"] != key or p["spaceId"] != pin["spaceId"]]
                if pin["rank"] is not None:
                    pins.append(dict(pin, id=key))
            state["navigationRevision"] += 1
            return route.fulfill(json=dict(ok=True, navigationRevision=state["navigationRevision"]))
        if path in {"/", "/app.js", "/styles.css"}:
            return route.fulfill(path=STATIC / (path[1:] or "index.html"))
        if path.startswith("/brand/"):
            return route.fulfill(path=BRAND / Path(path).name)
        return route.abort()

    page.context.route("**/*", respond)
    page.set_default_timeout(5000)
    page.goto(ORIGIN + "/")
    expect(page.locator(".mixed article")).to_have_count(100)
    expect(page.locator(".featured .site")).to_have_text(["Beta"])
    expect(page.locator(".info .favicon img").first).to_be_visible()
    assert 0 < len(images) < 100
    page.locator("[data-act=more]").click()
    expect(page.locator("article")).to_have_count(164)
    page.keyboard.press("/")
    query = page.locator("#query")
    expect(query).to_be_focused()
    query.fill("secret")
    expect(page.locator("article")).to_have_count(0)
    query.fill("colors")
    expect(page.locator(".nav-heading")).to_contain_text("工作 / Tools / Build")
    expect(page.locator("article .preview img")).to_be_visible()
    expect(page.locator("article a")).to_have_attribute("href", state["nodes"][3]["url"])
    expect(page.locator("article a")).to_have_attribute("rel", "noopener noreferrer")
    expect(page.locator("article a")).not_to_have_attribute("title", state["nodes"][3]["url"])
    page.locator(".edit").click()
    expect(page.locator("#save")).to_be_disabled()
    expect(page.locator("#modal")).to_contain_text("默认保存在本机")
    page.locator("textarea").fill("Test memo")
    page.locator("[name=pin]").check()
    page.locator("[name=icon]").set_input_files(dict(name="icon.png", mimeType="image/png", buffer=base64.b64decode(PNG.split(",")[1])))
    expect(page.locator(".nav-upload .favicon img")).to_be_visible()
    page.locator("#save").click()
    expect(page.locator("#modal")).to_have_count(0)
    query.fill("test memo")
    expect(page.locator(".featured .site")).to_have_text(["Alpha"])
    assert writes[-1]["pin"] == dict(spaceId="work", rank=1)
    page.locator(".edit").click()
    page.get_by_text("置顶", exact=True).click()
    page.locator("#save").click()
    expect(page.locator("#modal")).to_have_count(0)
    query.fill("")
    expect(page.locator(".featured .site")).to_have_text(["Alpha", "Beta"])
    page.locator("[data-folder=tools]").click()
    page.locator("[data-folder=build]").click()
    expect(page.locator(".site")).to_have_text(["Alpha"])
    page.locator("[data-act=manage]").click()
    expect(page.locator("#view .card")).to_have_count(1)
    assert page.url.endswith("#space/work/build")
    page.locator("#sidebar [data-act=nav]").click()
    page.locator(".spaces [data-id=work]").click()
    expect(page.locator(".spaces [data-id=work]")).to_have_attribute("aria-pressed","true")
    query.fill("Shared")
    # React defers filtering. Wait for the entire result set before editing.
    expect(page.locator(".site")).to_have_text(["Shared"])
    page.locator(".edit").click()
    page.locator("[name=pin]").check()
    page.locator("#save").click()
    expect(page.locator("#modal")).to_have_count(0)
    expect(page.locator(".featured .site")).to_have_text(["Shared"])
    assert writes[-1]["pin"]["spaceId"] == "work"
    page.locator("[data-act=site-icons]").click()
    modal = page.locator(".nav-sites")
    expect(modal.locator("li")).to_have_count(4)
    expect(modal).not_to_contain_text("secret")
    expect(modal).not_to_contain_text("/path")
    modal.locator("[name=siteFolder]").select_option("tools")
    expect(modal.locator("li")).to_have_count(0)
    modal.locator("[name=siteFolder]").select_option("")
    expect(modal.locator(".primary")).to_be_disabled()
    modal.locator("[type=checkbox]").check()
    assert not sites
    modal.locator(".primary").click()
    modal.get_by_text("当前请求后暂停").click()
    assert len(held) == 1
    held.pop().fulfill(json=dict(ok=True, navigationRevision=state["navigationRevision"], status="ok"))
    expect(modal.get_by_text("继续", exact=True)).to_be_visible()
    assert len(sites) == 1
    modal.get_by_text("继续", exact=True).click()
    expect(modal.locator("progress")).to_have_attribute("value", "4")
    assert [r["id"] for r in sites] == ["beta", "x5", "x6", "x7"]
    modal.get_by_text("关闭", exact=True).click()
    page.locator("[data-act=site-icons]").click()
    modal.get_by_text("清除图标缓存", exact=True).click()
    assert writes[-1]["action"] != "navigationClearCache"
    modal.get_by_text("确认清除", exact=True).click()
    expect(modal).to_have_count(0)
    assert writes[-1]["action"] == "navigationClearCache"
    page.locator(".edit").click()
    page.locator(".page-preview summary").click()
    expect(page.locator(".page-preview button")).to_be_disabled()
    page.locator(".page-preview input").check()
    page.locator(".page-preview button").click()
    expect(page.locator(".page-preview img")).to_be_visible()
    expect(page.locator("textarea")).to_have_value("")
    expect(page.locator("#save")).to_be_disabled()
    page.get_by_text("采用简介", exact=True).click()
    page.get_by_text("采用封面", exact=True).click()
    expect(page.locator("textarea")).to_have_value("Page memo")
    page.locator("#save").click()
    expect(page.locator("#modal")).to_have_count(0)
    assert writes[-1]["description"] == "Page memo" and writes[-1]["cover"] == PNG
    assert len(sites) == 5 and sites[-1]["kind"] == "page"
    page.locator(".spaces [data-id=home]").click()
    expect(page.locator(".featured")).to_have_count(0)
    page.locator(".theme").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    for locale in ["en", "zh-TW"]:
        state["locale"] = locale
        page.reload()
        expect(page.locator("html")).to_have_attribute("lang", locale)
        for width in [320, 390, 640, 1024]:
            page.set_viewport_size({"width": width, "height": 760})
            for view in ["mixed", "gallery", "compact"]:
                page.locator(f"[data-view={view}]").click()
                expect(page.locator(".results." + view)).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert page.evaluate("localStorage.getItem('yopo.layout')") is None
    for i in range(201):
        state["nodes"].append(dict(node(f"page{i}", f"Page {i}", space="home", sort=i+2),
                                   url=f"https://site{i}.org/notes"))
    page.reload()
    page.locator("[data-act=site-icons]").click()
    expect(modal.locator("li")).to_have_count(100)
    modal.get_by_text("下一頁").click()
    expect(modal.locator("li")).to_have_count(100)
    modal.get_by_text("下一頁").click()
    expect(modal.locator("li")).to_have_count(2)
    expect(modal.get_by_text("下一頁")).to_be_disabled()
    modal.get_by_text("上一頁").click()
    expect(modal.locator("li")).to_have_count(100)
    assert len(sites) == 5
    page.locator("a[href='#sync/navigation']").click()
    panel = page.locator("#navigation")
    method, execute = panel.locator("[name=navMode]"), panel.locator("[data-act=navigation-transfer]")
    expect(panel).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    with page.expect_download() as download:
        execute.click()
    assert json.loads(download.value.path().read_text()) == archive
    assert not transfers[0]["screenshots"]
    method.select_option("import")
    panel.locator("[type=file]").set_input_files(dict(name="backup.json", mimeType="application/json",
                                                       buffer=json.dumps(archive).encode()))
    execute.click()
    expect(panel.locator("[role=status]")).to_contain_text("衝突 1")
    expect(panel.locator("[role=status]")).to_contain_text("將移除 2")
    panel.locator("[name=screenshots]").check()
    expect(panel.locator("[role=status]")).to_have_count(0)
    execute.click()
    expect(panel.locator("[role=status]")).to_be_visible()
    execute.click()
    expect(panel.locator("[role=status]")).to_have_count(0)
    assert transfers[-1]["confirmed"] and transfers[-1]["screenshots"]
    method.select_option("upload")
    expect(execute).to_be_disabled()
    state["defaultSync"].update(kind="webdav", endpoint="https://storage.invalid/", lastSync=100)
    state["syncPaused"] = True
    page.reload()
    method.select_option("download")
    expect(execute).to_be_disabled()
    state["syncPaused"] = False
    page.reload()
    for mode in ["upload", "download"]:
        if mode == "download":
            state["defaultSync"].update(kind="s3", bucket="backups", region="us-east-1")
            page.reload()
        method.select_option(mode)
        execute.click()
        expect(panel.locator("[role=status]")).to_be_visible()
        expect(panel.locator("[data-nav-target]")).to_have_text(
            "https://storage.invalid/yopo-nav-v1-work.json" if mode == "upload" else
            "https://storage.invalid/backups/yopo/v1/yopo.nav.v1.work.json")
        execute.click()
        expect(panel.locator("[role=status]")).to_have_count(0)
        assert transfers[-1]["confirmed"] and not transfers[-1]["screenshots"]
    del state["navigationVersion"], state["navigationRevision"], state["navigationTransferVersion"]
    page.goto(ORIGIN + "/")
    page.reload()
    expect(page.locator("#sidebar")).to_be_visible()
    page.locator("#sidebar [data-act=nav]").click()
    expect(page.locator(".compact article")).to_have_count(100)
    expect(page.locator("article .edit")).to_have_count(0)
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path, headless=True)
        try:
            with browser.new_context(service_workers="block", color_scheme="light") as context:
                exercise(context.new_page())
        finally:
            browser.close()
    print("PASS: Navigation, private search, local images, pin order, opt-in fetch, transfer, locales, mobile and legacy mode")
