# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Test an extracted or staged Windows preview without installing anything."""

import json
import os
from pathlib import Path
import shutil
import tempfile

from playwright.sync_api import expect, sync_playwright

from management_smoke import ROOT, daemon, profile

PREVIEW = Path(os.environ['YOPO_PREVIEW_STAGE']).resolve()
BETA_ID = 'fgfkmkkolbbgnjcckmgmjpjaafijkjhg'


def exercise(work):
    os.environ['YOPO_TEST_BIN'] = str(PREVIEW / 'yopo.exe')
    manifest = json.loads((PREVIEW / 'apps/extension/manifest.json').read_text(encoding='utf8'))
    assert manifest['key'] and manifest['manifest_version'] == 3
    source = ROOT / 'apps/extension/.output/chrome-mv3/manifest.json'
    assert 'key' not in json.loads(source.read_text(encoding='utf8'))
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('YOPO_TEST_CHROMIUM'), headless=True)
        try:
            page = browser.new_page(viewport={'width': 970, 'height': 890})
            errors = []
            page.on('pageerror', lambda err: errors.append(str(err)))
            page.on('request', lambda req: errors.append(req.url) if not req.url.startswith('file:') else None)
            page.goto((PREVIEW / 'setup.html').as_uri())
            expect(page.locator('html')).to_have_attribute('lang', 'zh-CN')
            assert page.locator('header img').evaluate('img => img.naturalWidth > 0')
            assert manifest['version'] in page.locator('header').inner_text()
            if os.getenv('YOPO_PREVIEW_SCREENSHOT'):
                page.screenshot(path=os.environ['YOPO_PREVIEW_SCREENSHOT'], full_page=True)
            for key in ['chrome', 'edge', 'firefox']:
                page.locator('[data-browser="' + key + '"]').click()
                firefox = key == 'firefox'
                expected = 'about:debugging#/runtime/this-firefox' if firefox else key + '://extensions/'
                expect(page.locator('#url')).to_have_text(expected)
                path = PREVIEW / ('apps/firefox-mv3/manifest.json' if firefox else 'apps/extension')
                assert page.locator('#path').inner_text() == str(path)
                page.set_viewport_size({'width': 360, 'height': 760})
                for locale, heading, temp, copy in [
                    ('en','Connect your browser to Yopo','temporary','Copy path'),
                    ('zh-TW','將 Yopo 接入瀏覽器','暫時','複製路徑'),
                    ('zh-CN','把 Yopo 接入浏览器','临时','复制路径'),
                ]:
                    page.locator('#language').select_option(locale)
                    expect(page.locator('html')).to_have_attribute('lang',locale)
                    expect(page.locator('h1')).to_have_text(heading)
                    expect(page.locator('[data-copy=path]')).to_have_text(copy)
                    expect(page.locator('[data-browser="' + key + '"]')).to_have_attribute('aria-pressed','true')
                    expect(page.locator('#url')).to_have_text(expected)
                    assert page.locator('#path').inner_text() == str(path)
                    if firefox:
                        expect(page.locator('#install')).to_contain_text(temp)
                    else:
                        expect(page.locator('#notice')).to_contain_text(BETA_ID)
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert not errors, errors
        finally:
            browser.close()

        with daemon(work) as host:
            for name in ['first', '第二个 目录']:
                folder = work / name
                shutil.copytree(PREVIEW / 'apps/extension', folder)
                # A test browser must never contact the currently registered native host.
                safe = json.loads((folder / 'manifest.json').read_text(encoding='utf8'))
                safe['permissions'].remove('nativeMessaging')
                (folder / 'manifest.json').write_text(json.dumps(safe), encoding='utf8')
                with profile(pw, work / ('profile-' + name), folder, host) as browser:
                    assert browser.origin == 'chrome-extension://' + BETA_ID
                    browser.click('#check-host')
                    expect(browser.popup.locator('#host-check')).to_contain_text(manifest['version'])
                    assert host({'action': 'state'})['nodes'] == []
    print('PASS: offline setup guide, stable ID in two paths, real host version, isolated profile')


if __name__ == '__main__':
    scratch = ROOT / 'work'
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='yopo-preview-', dir=scratch) as directory:
        exercise(Path(directory).resolve())
