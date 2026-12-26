# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Use the built frontend and only synthetic, intercepted API responses."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
from public_smoke import BUILD, BRAND, ORIGIN, node


def exercise(page):
    a=node("a","Alpha")
    b=dict(a,id="b",title="Beta",spaceId="home")
    private=dict(a,id="p",title="Private",url="https://qa:dummy@localhost:8888/")
    state=dict(ok=True,revision=12,spacePrefsVersion=1,checkLinksVersion=1,transferVersion=1,
        spaces=[dict(id='work',name='工作'),dict(id='home',name='家庭'),dict(id='public',name='公共空间')],
        nodes=[a,b,private,node("empty","Empty",folder=True)],sync=[],snapshots=[],
        defaultSync=dict(kind="local",lastSync=None,error=None,dirty=False,endpoint="",username="",bucket="",region=""))
    calls=[]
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
            calls.append(msg)
            if msg['action']=='spacePrefs':
                spaces={s['id']:s for s in state['spaces']}
                assert msg['spaceId']!='public'
                target=spaces[msg['spaceId']]
                if 'order' in msg:
                    state['spaces']=[spaces[s] for s in msg['order']]+[spaces['public']]
                for key in ['archived','name','color','icon']:
                    if key in msg:
                        target[key]=msg[key]
                state['revision']+=1
                return route.fulfill(json={'ok':True,'revision':state['revision']})
            if msg['action']=='checkLinks':
                assert msg['ids']==['a'] and msg['confirmed'] and msg['revision']==state['revision']
                return route.fulfill(json={'ok':True,'results':[dict(id='a',status='broken',code=404)]})
            raise AssertionError('unexpected command')
        if path in {'/','/app.js','/styles.css'}:
            return route.fulfill(path=BUILD / (path[1:] or 'index.html'))
        if path.startswith('/brand/'):
            return route.fulfill(path=BRAND / Path(path).name)
        return route.abort()

    page.context.route('**/*',respond)
    page.set_default_timeout(5000)
    page.goto(ORIGIN+'/#workspaces')
    row=page.locator('.spaces-panel[data-space=work]')
    assert page.locator('.spaces-panel[data-space=public] [data-act=archive]').count()==0
    row.locator('[data-act=edit-space]').click()
    page.locator('input[name=name]').fill('Company')
    page.locator('[aria-label="#21826f"]').click()
    page.locator('input[name=icon]').fill('🐦')
    page.locator('#save').click()
    expect(row).to_contain_text('Company')
    assert calls[-1]['icon']=='🐦' and calls[-1]['color']=='#21826f'
    row.locator('[data-act=space-down]').click()
    expect(row.locator('[data-act=space-down]')).to_be_disabled()
    assert calls[-1]['order']==['home','work']
    row.locator('[data-act=archive]').click()
    page.locator('#save').click()
    expect(row.locator('[data-act=unarchive]')).to_be_visible()
    expect(page.locator('#spaces [data-id=work]')).to_have_count(0)
    expect(page.locator('.spaces-panel[data-space=home] [data-act=archive]')).to_be_disabled()
    row.locator('[data-act=unarchive]').click()
    expect(page.locator('#spaces [data-id=work]')).to_be_visible()
    page.goto(ORIGIN+'/#organize')
    page.set_viewport_size({'width':360,'height':770})
    expect(page.locator('.duplicate-set')).to_have_count(1)
    page.locator('[data-act=inspect-empty]').click()
    expect(page.locator('.inspect-item')).to_contain_text("Empty")
    page.locator('[data-act=inspect-check]').click()
    expect(page.locator('.inspect-item input[data-id=p]')).to_be_disabled()
    expect(page.locator('#view')).not_to_contain_text("dummy")
    page.locator('.inspect-item input[data-id=a]').check()
    expect(page.locator('[data-act=check-links]')).to_be_disabled()
    assert not [c for c in calls if c['action']=='checkLinks']
    page.locator('[data-act=approve-links]').check()
    page.locator('[data-act=check-links]').click()
    expect(page.locator('.link-report')).to_contain_text("404")
    assert len([c for c in calls if c['action']=='checkLinks'])==1
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    assert not errors,errors


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv("YOPO_TEST_CHROMIUM"),headless=True)
        try:
            with browser.new_context(service_workers="block",color_scheme="light") as ctx:
                exercise(ctx.new_page())
        finally:
            browser.close()
    print("PASS: per-device space appearance, order, archive and restore, duplicates, empty folders, opt-in HEAD")
