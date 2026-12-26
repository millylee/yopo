# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Recovery editors through the compiled UI, with complete local API interception."""
from urllib.parse import urlsplit
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from public_smoke import BUILD, BRAND, ORIGIN, node


def exercise(page):
    work = node("one", "Original")
    work["url"] = "https://demo:private-value@example.org/path"
    remote = dict(work, title="From remote")
    second = node("two", "Sample")
    config = dict(kind="webdav",lastSync=1000,error=None,dirty=False,endpoint="https://example.org/",
                  username="test",bucket="",region="")
    state = dict(ok=True, revision=5, transferVersion=1, retention={"days":0},
                 snapshots=[dict(id="example",createdAt=1000,reason="Test")],
                 defaultSync=config, spaces=[dict(id="work",name="工作"),dict(id="home",name="家庭")],
                 sync=[dict(config,spaceId="work",mode="inherit",conflict=True),
                       dict(config,spaceId="home",mode="local",kind="local",conflict=False)], nodes=[work,second])
    write = []
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def respond(route):
        req = route.request
        if not req.url.startswith(ORIGIN + "/"):
            return route.abort()
        path = urlsplit(req.url).path
        if path == "/api/state":
            return route.fulfill(json=state)
        if path == "/api/command":
            msg = req.post_data_json
            kind = msg['action']
            status = dict(ok=True,revision=5)
            if kind == 'previewRestore':
                return route.fulfill(json=dict(status, changes=[dict(id='one',before=work,after=remote)],spaces=[]))
            if kind == 'previewCleanup':
                return route.fulfill(json=dict(status, days=msg['days'],snapshots=7,operations=3,backups=1,token="cleanup"))
            if kind == 'previewRemoteCopy':
                return route.fulfill(json=dict(status, name="家庭",lastSync=None,location="https://example.org/",token="copy",
                    exists=True,canRemove=True,reason="",bookmarks=1,folders=0,trashed=0,nodes=[node("home1","Home","home")]))
            if kind == 'previewConflict':
                return route.fulfill(json=dict(status, tag="server",localName="工作",remoteName="工作",
                    items=[dict(id="one",local=work,remote=remote),dict(id="two",local=second,remote=None)]))
            write.append(msg)
            return route.fulfill(json=status)
        if path in {"/", "/app.js", "/styles.css"}:
            return route.fulfill(path=BUILD / (path[1:] or "index.html"))
        if path.startswith("/brand/"):
            return route.fulfill(path=BRAND / Path(path).name)
        return route.abort()

    page.context.route("**/*", respond)
    page.set_default_timeout(5000)
    page.goto(ORIGIN + "/#history")
    save = page.locator("#save")
    dialog = page.locator("#modal")
    page.locator("[data-act=restore-snapshot]").click()
    expect(dialog).to_contain_text("From remote")
    expect(dialog).not_to_contain_text("private-value")
    assert not write
    save.click()
    expect(dialog).to_be_hidden()
    assert write.pop() == {"action":"restore","snapshotId":"example","revision":5}
    page.locator("[data-act=retention]").click()
    page.locator("[name=days]").fill("10")
    page.locator("[data-act=preview-cleanup]").click()
    expect(save).to_be_disabled()
    page.locator("[name=approved]").check()
    page.locator("[name=days]").fill("30")
    expect(save).to_be_disabled()
    page.locator("[data-act=preview-cleanup]").click()
    page.locator("[name=approved]").check()
    save.click()
    expect(dialog).to_be_hidden()
    assert write.pop() == {"action":"cleanup","days":30,"revision":5,"confirmed":True,"token":"cleanup"}
    page.goto(ORIGIN + "/#sync")
    page.locator("[data-act=review-conflict]").click()
    expect(save).to_be_disabled()
    page.locator("[data-choice=remote]").first.click()
    expect(save).to_be_disabled()
    page.locator("[data-choice=local]").last.click()
    expect(dialog).not_to_contain_text("private-value")
    assert dialog.evaluate("el=>el.scrollWidth <= el.clientWidth")
    save.click()
    expect(dialog).to_be_hidden()
    assert write.pop() == {"action":"sync","spaceId":"work","resolve":"items","tag":"server","revision":5,
                           "nameChoice":"local","choices":{"one":"remote","two":"local"}}
    page.locator("[data-act=remote-copy]").click()
    expect(save).to_be_disabled()
    expect(dialog).to_contain_text("Home")
    page.locator("[name=approved]").check()
    save.click()
    expect(dialog).to_be_hidden()
    assert write.pop() == {"action":"removeRemoteCopy","revision":5,"spaceId":"home","confirmed":True,"token":"copy"}
    assert not errors and not write, (errors,write)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("YOPO_TEST_CHROMIUM"), headless=True)
        try:
            with browser.new_context(service_workers="block", color_scheme="dark", viewport={"width":365,"height":790}) as ctx:
                exercise(ctx.new_page())
        finally:
            browser.close()
    print("PASS: recovery diff, explicit retention consent, item choices, remote copy")
