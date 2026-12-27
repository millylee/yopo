# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50,<2"]
# ///
"""Render Yopo's synthetic store media from built product pages. No external traffic."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import shutil
import struct
import sys
import tempfile
from urllib.parse import urlsplit
from zipfile import ZipFile, ZIP_DEFLATED

from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True
from fixtures import LOCALES, extension_state, manager_state, web_state

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WEB = ROOT / "apps/web/.output"
BRAND = ROOT / "assets/brand"
OUTPUT = ROOT / "dist/store-media"
ORIGIN = "http://127.0.0.1:48219"
SAFE_ARGS = ["--disable-background-networking", "--disable-component-update", "--disable-sync",
             "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND"]
SIZE = (1280, 800)


def screenshot(page, name, size=SIZE):
    page.mouse.move(1, 1)
    page.evaluate("""async () => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        await document.fonts.ready
        await Promise.all([...document.images].map(img => img.decode()))
        await new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)))
    }""")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
    # innerText includes every option in a collapsed language picker.
    # Inspect rendered labels and only the currently selected option.
    copy = "\n".join(frame.evaluate("""() => {
        const text = []
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const element = n.parentElement
            if (element && !element.closest("select") && element.getClientRects().length)
                text.push(n.textContent)
        }
        for (const el of document.querySelectorAll('select, input[placeholder]')) {
            if (el.getClientRects().length) text.push(el.selectedOptions?.[0]?.textContent ?? el.placeholder)
        }
        return text.join(' ')
    }""") for frame in page.frames)
    if name.parent.name == "en":
        assert not re.search(r"[\u3400-\u9fff]", copy), f"Untranslated text in {name}"
    assert not any(token in copy.lower() for token in
                   ("users\\", "localhost:", "127.0.0.1", "undefined", "test-only", "dummy@", "administrator"))
    png = page.screenshot(type="png", animations="disabled", caret="hide", scale="device")
    assert png[:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">II",png[16:24]) == size
    assert name.parent.resolve() in {OUTPUT.resolve(), *(OUTPUT.resolve()/c for c in LOCALES)}
    name.parent.mkdir(parents=True, exist_ok=True)
    name.write_bytes(png)
    print(name.relative_to(ROOT), size[0], size[1], flush=True)


def public_pages(browser, locale, scene):
    is_library = scene == "01-library"
    width, height = (1344, 840) if is_library else (1472, 920)
    with browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=1280/width,
                             locale=locale, timezone_id="UTC", color_scheme="light",
                             service_workers="block", offline=True) as context:
        state = web_state(locale)
        errors = []

        def intercept(route):
            req = route.request
            path = urlsplit(req.url).path
            if req.method == "GET" and req.url.startswith(ORIGIN + "/"):
                if path == "/api/state":
                    return route.fulfill(json=state)
                if path in {"/", "/app.js", "/styles.css"}:
                    return route.fulfill(path=WEB / (path[1:] or "index.html"))
                if path in {"/brand/yopo-pip.svg", "/brand/yopo-round-dark.svg", "/brand/yopo-round-light.svg"}:
                    return route.fulfill(path=BRAND / Path(path).name)
            errors.append(f"Unexpected {req.method} request")
            return route.abort()

        context.route("**/*", intercept)
        page = context.new_page()
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(ORIGIN + ("/#space/work" if is_library else "/#organize"))
        expect(page.locator("html")).to_have_attribute("lang", locale)
        if is_library:
            expect(page.locator(".public-group .card")).to_have_count(3)
            expect(page.locator("[data-space=work] .card")).to_have_count(12)
        else:
            expect(page.locator(".duplicate-set")).to_have_count(2)
            for key in ("old-color","old-api"):
                page.locator(f".inspect-item input[data-id='{key}']").check()
            expect(page.locator("[data-act=clean-trash]")).to_be_enabled()
            page.evaluate("scrollTo(0,0)")
        screenshot(page, OUTPUT / locale / (scene + ".png"))
        assert not errors, errors


def extension_pages(pw, executable, build, locales):
    assert (build / "dashboard.html").is_file() and (build / "manage.html").is_file()
    with tempfile.TemporaryDirectory(dir=OUTPUT, prefix=".staging-") as directory:
        work = Path(directory)
        extension = work / "demo"
        shutil.copytree(build, extension)
        # Disable all privileged product entry points in the temporary copy.
        # Only the two production pages and their original assets are used.
        manifest_file = extension / "manifest.json"
        manifest = json.loads(manifest_file.read_text("utf8"))
        assert manifest["manifest_version"] == 3
        manifest["permissions"] = ["storage"]
        manifest["background"] = {"service_worker": "fixture.js"}
        for key in ("optional_permissions","host_permissions","optional_host_permissions","key",
                    "chrome_url_overrides","commands","content_scripts","externally_connectable"):
            manifest.pop(key, None)
        manifest_file.write_text(json.dumps(manifest), "utf8")
        # This wrapper exists only in the temporary marketing profile. Embed
        # the actual shipped popup; do not reproduce its contents in a mockup.
        shutil.copyfile(HERE / "switch.html", extension / "switch.html")
        (extension / "fixture.js").write_text("""
        chrome.runtime.onMessage.addListener((message, sender, reply) => {
          if (sender.id !== chrome.runtime.id || !['manager','status'].includes(message.cmd)) {
            reply({error:'This demo is read only.'}); return
          }
          const key = message.cmd === 'status' ? 'toolbar' : 'demo'
          chrome.storage.local.get(key).then(data=>reply({result:data[key]}))
          return true
        })
        """, encoding="utf8")
        context = pw.chromium.launch_persistent_context(
            work/"profile", executable_path=executable, headless=True, viewport=dict(width=1280,height=800),
            timezone_id="UTC", device_scale_factor=1, locale="en-US", offline=True,
            args=[*SAFE_ARGS, "--disable-extensions-except="+str(extension), "--load-extension="+str(extension)])
        try:
            errors = []
            context.route("http://**/*", lambda route: (errors.append("HTTP request"),route.abort()))
            context.route("https://**/*", lambda route: (errors.append("HTTPS request"),route.abort()))
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            assert worker.url.endswith("/fixture.js"), worker.url
            origin = worker.url.rsplit("/",1)[0]
            assert worker.evaluate("chrome.runtime.getManifest().permissions") == ["storage"]
            for locale in locales:
                values = dict(extension_state(locale), demo=manager_state(locale))
                toolbar_spaces = values["available"][:3]
                owners = [n["node"]["spaceId"] for n in values["binding"]["links"]]
                scope = {"public", *(s["id"] for s in toolbar_spaces)}
                values["toolbar"] = dict(
                    active="work", scope="local", spaces=toolbar_spaces, newSpaces=[],
                    publicCount=owners.count("public"), count=sum(i in scope for i in owners),
                    fixedCount=0, missing=[], pending=0,
                    paused=False, lastSync=values["lastSync"])
                worker.evaluate("async data => chrome.storage.local.set(data)", values)
                if locale == "en":
                    page = context.new_page()
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    page.emulate_media(color_scheme="light")
                    page.goto(origin + "/switch.html")
                    iframe = page.frame_locator("iframe")
                    expect(iframe.locator("html")).to_have_attribute("lang", "en")
                    expect(iframe.locator("#spaces [aria-pressed=true]")).to_contain_text("Work")
                    expect(iframe.locator("#spaces button")).to_have_count(3)
                    page.evaluate("""async () => {
                      const f = document.querySelector('iframe')
                      await f.contentDocument.fonts.ready
                      f.style.height = Math.ceil(f.contentDocument.body.getBoundingClientRect().height) + 'px'
                      const box = f.getBoundingClientRect()
                      if (box.top < 16 || box.bottom > innerHeight - 16) throw Error('Popup does not fit')
                      if (document.querySelector("h1").offsetHeight > 180) throw Error('Headline wraps')
                      if (f.contentDocument.documentElement.scrollWidth > f.clientWidth) throw Error('Popup overflows')
                    }""")
                    screenshot(page, OUTPUT / "en/00-switch.png")
                    page.close()
                for scene, path, theme in [("03-manage","manage.html","light"),("04-newtab","dashboard.html","dark")]:
                    page = context.new_page()
                    page.set_default_timeout(8000)
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    page.emulate_media(color_scheme=theme)
                    page.goto(origin+"/"+path)
                    expect(page.locator("html")).to_have_attribute("lang",locale)
                    if path=="manage.html":
                        expect(page.locator("#source")).to_have_value("work")
                        folded = ("project", "design") if locale == "en" else ("project",)
                        selected = ("project", "design", "metrics") if locale == "en" else ("project", "colors", "archive")
                        for key in folded:
                            page.locator(f"#tree li:has(input[data-id='{key}']) .fold").click()
                        for key in selected:
                            page.locator(f"#tree input[data-id='{key}']").check()
                        expect(page.locator("#preview-move")).to_be_enabled()
                        page.locator("#tree").evaluate("el=>el.scrollTop=0")
                    else:
                        expect(page.locator(".pill[aria-pressed=true]")).to_have_count(1)
                        expect(page.locator(".tile")).to_have_count(12)
                    page.evaluate("scrollTo(0,0)")
                    screenshot(page, OUTPUT / locale / (scene+".png"))
                    page.close()
            assert not errors, errors
        finally:
            context.close()


def promos(browser):
    pip = base64.b64encode((BRAND/"yopo-pip.svg").read_bytes()).decode()
    wordmark = base64.b64encode((BRAND/"yopo-round-dark.svg").read_bytes()).decode()
    markup = (HERE/"brand.html").read_text("utf8").replace("{{PIP}}",pip).replace("{{WORDMARK}}",wordmark)
    for width,height,filename in [(440,280,"promo-440x280.png"),(1400,560,"marquee-1400x560.png")]:
        with browser.new_context(viewport=dict(width=width,height=height),device_scale_factor=1,
                                 java_script_enabled=True,service_workers="block",offline=True) as context:
            context.route("**/*", lambda route:route.abort())
            page=context.new_page()
            page.set_content(markup)
            expect(page.locator("h1 strong")).to_have_text("work and home.")
            assert page.evaluate("""() => {
                const copy = document.querySelector('.copy').getBoundingClientRect()
                const disc = document.querySelector('.disc').getBoundingClientRect()
                return copy.top > 0 && copy.bottom < innerHeight && copy.right + 5 < disc.left
            }""")
            screenshot(page, OUTPUT/"en"/filename, (width,height))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--part", choices=["web","extension","brand","all"], default="all")
    parser.add_argument("--locale", choices=LOCALES, default="en")
    parser.add_argument("--extension", type=Path, default=ROOT/"apps/extension/.output/chrome-mv3")
    args=parser.parse_args()
    locales=[args.locale]
    OUTPUT.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as pw:
        executable=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path
        if args.part!="extension":
            browser=pw.chromium.launch(headless=True,executable_path=executable,args=SAFE_ARGS)
            try:
                if args.part in ("web","all"):
                    for locale in locales:
                        for scene in ("01-library","02-organize"):
                            public_pages(browser,locale,scene)
                if args.part in ("brand","all"):
                    promos(browser)
            finally:
                browser.close()
        if args.part in ("extension","all"):
            extension_pages(pw,executable,args.extension.resolve(),locales)
    if args.part == "all" and args.locale == "en":
        version = json.loads((args.extension / "manifest.json").read_bytes())["version"]
        assert re.fullmatch(r"\d+\.\d+\.\d+", version)
        target = OUTPUT.parent / f"yopo-{version}-store-en.zip"
        # An allowlist keeps previous locales and older assets out of the release.
        with ZipFile(target, "w", compression=ZIP_DEFLATED) as bundle:
            for name in ["promo-440x280", "marquee-1400x560", "00-switch", "01-library", "02-organize", "03-manage", "04-newtab"]:
                bundle.write(OUTPUT / "en" / (name+".png"), name+".png")
        print(target.relative_to(ROOT))


if __name__=="__main__":
    main()
