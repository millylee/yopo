# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Check translations and sync controls on an intercepted local-only fixture."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
from public_smoke import BUILD, BRAND, ORIGIN, node


def exercise(page):
    state = dict(ok=True,revision=8,locale="zh-CN",syncPaused=False,spacePrefsVersion=1,
                 transferVersion=1,checkLinksVersion=1,retention={"days":0},
                 spaces=[dict(id="work",name="工作"),dict(id="home",name="家庭"),
                         dict(id="other",name="工作"),dict(id="public",name="公共空间")],
                 nodes=[node("alpha","Alpha"),node("dev","My tools",folder=True),
                        node("nested","Beta",parent="dev"),node("manual","书签","other")],
                 sync=[],snapshots=[dict(reason="手动备份",createdAt=1000,id="sample")],
                 defaultSync=dict(kind="local",lastSync=None,error=None,dirty=False,endpoint="",username="",bucket="",region=""))
    writes=[]
    errors=[]
    page.on('pageerror',lambda err: errors.append(str(err)))

    def respond(route):
        req=route.request
        if not req.url.startswith(ORIGIN + '/'):
            errors.append('unexpected external request')
            return route.abort()
        path=urlsplit(req.url).path
        if path=='/api/state':
            return route.fulfill(json=state)
        if path=='/api/command':
            msg=req.post_data_json
            writes.append(msg)
            assert msg["action"] == "preferences" and len(msg)==2
            for key in ['locale','syncPaused']:
                if key in msg:
                    state[key]=msg[key]
            return route.fulfill(json={"ok":True})
        if path in {'/','/app.js','/styles.css'}:
            return route.fulfill(path=BUILD / (path[1:] or 'index.html'))
        if path.startswith('/brand/'):
            return route.fulfill(path=BRAND / Path(path).name)
        return route.abort()

    page.context.route("**/*",respond)
    page.set_default_timeout(5000)
    page.goto(ORIGIN+'/#all')
    language=page.locator('#language')
    for code,all_name,work_name,sync_name,edit,trash,config,title,validation,notice in [
        ("en","All bookmarks","Work","Sync settings","Edit or move","Move to trash","Default storage",
         "Add bookmark","Enter a valid HTTP or HTTPS URL.","Language updated"),
        ("zh-TW","全部收藏","工作","同步設定","編輯與移動","移入資源回收筒","預設儲存",
         "新增書籤","請填寫有效的 HTTP 或 HTTPS 網址。","語言已更新"),
        ("zh-CN","全部收藏","工作","同步设置","编辑与移动","移入回收站","默认存储",
         "添加书签","请填写有效的 HTTP 或 HTTPS 网址。","语言已更新"),
    ]:
        language.select_option(code)
        expect(page.locator('html')).to_have_attribute('lang',code)
        expect(page.locator('h1')).to_have_text(all_name)
        expect(page.locator('#spaces [data-id=work] .ellipsis')).to_have_text(work_name)
        expect(page.locator('#spaces [data-id=other] .ellipsis')).to_have_text('工作')
        expect(page.locator('#view')).to_contain_text('书签')
        expect(page.locator('#toast')).to_have_text(notice)
        page.reload()
        expect(page.locator('html')).to_have_attribute('lang',code)
        page.locator('#query').focus()
        page.locator('#query').fill("alpha")
        expect(page.locator('#view article strong')).to_have_text("Alpha")
        page.locator('[data-act=clear]').click()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.locator('[data-act=menu][data-id=alpha]').click()
        expect(page.locator('[data-act=edit][data-id=alpha]')).to_have_text(edit)
        page.locator('[data-act=delete][data-id=alpha]').click()
        expect(page.locator('#save')).to_have_text(trash)
        expect(page.locator('#fields')).to_contain_text('Alpha')
        page.locator('#modal .actions [data-act=cancel]').click()
        page.locator("#add").click()
        expect(page.locator("#dialog-title")).to_have_text(title)
        page.locator('input[name=url]').fill('file:///not-supported')
        page.locator('#save').click()
        expect(page.locator("#error")).to_have_text(validation)
        page.locator('#modal .actions [data-act=cancel]').click()
        for route in ['history','workspaces','organize','sync','space/work','all']:
            page.set_viewport_size({"width":360,"height":770})
            page.goto(ORIGIN+'/#'+route)
            page.wait_for_timeout(150)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),(code,route)
            if route=='sync':
                expect(page.locator('h1')).to_have_text(sync_name)
                page.locator('[data-act=default-config]').click()
                expect(page.locator('#dialog-title')).to_have_text(config)
                assert page.locator('#modal').evaluate('el => el.scrollWidth <= el.clientWidth')
                page.locator('#modal .actions [data-act=cancel]').click()
                if code=='en':
                    page.locator('[data-act=toggle-sync]').click()
                    expect(page.locator('[data-act=toggle-sync]')).to_have_text("Resume remote sync")
                    page.locator('[data-act=toggle-sync]').click()
                    expect(page.locator('[data-act=toggle-sync]')).to_have_text("Pause remote sync")
            if route=='history' and code=='en':
                expect(page.locator('article h3')).to_have_text("Manual backup")
        page.set_viewport_size({"width":1260,"height":800})
    assert len(writes)==5 and not state["syncPaused"],writes
    assert not errors,errors


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('YOPO_TEST_CHROMIUM'),headless=True)
        try:
            with browser.new_context(service_workers='block',color_scheme="light") as ctx:
                exercise(ctx.new_page())
        finally:
            browser.close()
    print("PASS: Simplified Chinese, Traditional Chinese and English; data identity, mobile views, pause/resume")
