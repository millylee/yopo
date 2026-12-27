# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise the built popup and worker with synthetic tab pixels and a fake native host."""

from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright
from management_smoke import ROOT, isolated_copy, profile


def exercise(work):
    extension = isolated_copy(work)  # Removes nativeMessaging before Chromium sees the copy.
    with sync_playwright() as pw, profile(pw, work / "profile", extension, lambda _: {"ok": False}) as browser:
        page, worker = browser.popup, browser.worker
        page.set_viewport_size({"width": 374, "height": 600})
        worker.evaluate("""async () => {
          if (chrome.runtime.getManifest().permissions.includes('nativeMessaging')) throw Error('Host enabled')
          const [root] = await chrome.bookmarks.getTree()
          const other = root.children.find(n => n.folderType === 'other' && !n.syncing)
          const url = 'https://example.test/docs'
          const spaces = [{id:'work',name:'Work',folder:'work-dir'}]
          const link = (id,title,parentId=null,url='') => ({native:id,node:{id,title,parentId,url,
            spaceId:'work',type:url?'bookmark':'folder',sort:1,deletedAt:null}})
          const links = [link('one','Alpha'),link('two','Beta'),link('a','Docs','one',url),link('b','Docs','two',url)]
          self.tab = {id:7,windowId:4,active:true,url,incognito:false}
          chrome.tabs.query = async () => [self.tab]
          self.calls = []
          chrome.runtime.sendNativeMessage = async (name, req) => {
            self.calls.push(req)
            if (name !== 'app.yopo.native' || req.wake !== false) throw Error('Unexpected message')
            if (req.action === 'navigationCapture') return {ok:true,navigationRevision:6}
            if (req.action !== 'navigationOffline') throw Error('Only navigation requests allowed')
            return {ok:true,navigationRevision:5,
              items:[{id:req.ids[0],url:self.mismatch ? url+'/other' : url,spaceId:'work'}]}
          }
          await chrome.storage.local.set({locale:'en',revision:12,available:spaces,binding:{
            clientId:'temp',scope:'local',active:'work',store:'store',archive:'archive',
            bar:self.testBar,other:other.id,spaces,fixed:[],links}})
        }""")
        page.reload()
        expect(page.locator("#capture-open")).to_be_enabled()
        page.evaluate("""() => {
          window.tab = {id:7,windowId:4,active:true,url:'https://example.test/docs',incognito:false}
          chrome.tabs.query = async () => [{...window.tab}]
          window.shots = 0
          chrome.tabs.captureVisibleTab = async (id, options) => {
            if (id !== 4 || options.format !== 'png') throw Error('Unexpected capture')
            window.shots++
            if (window.switchDuring) window.tab.id++
            const c = document.createElement('canvas')
            c.width = 800; c.height = 400
            const ctx = c.getContext('2d')
            ctx.fillStyle = 'red'; ctx.fillRect(0,0,800,400)
            ctx.fillStyle = 'blue'; ctx.fillRect(400,0,400,400)
            return c.toDataURL('image/png')
          }
        }""")

        def begin():
            page.evaluate("() => {window.tab.id=7; window.switchDuring=false}")
            page.locator("#capture-open").click()
            expect(page.locator("#capture-now")).to_be_disabled()
            expect(page.locator("#capture option")).to_have_count(3)
            expect(page.locator('#capture option[value="b"]')).to_contain_text("Work / Beta / Docs")
            page.locator("#capture select").select_option("b")

        def back():
            page.locator("#capture .actions button").first.click()
            expect(page.locator("#capture-open")).to_be_visible()

        def rejected():
            expect(page.locator('#capture [role="alert"]')).to_be_visible()
            expect(page.locator("#capture canvas")).to_have_count(0)
            back()

        begin()
        assert page.evaluate("window.shots") == 0 and worker.evaluate("self.calls.length") == 0
        page.locator("#capture-now").click()
        expect(page.locator("#capture canvas")).to_have_attribute("width", "640")
        back()  # Cancel after seeing the preview.
        begin()
        worker.evaluate("self.mismatch = true")
        page.locator("#capture-now").click()
        rejected()
        worker.evaluate("self.mismatch = false")
        begin()
        page.evaluate("window.tab.id++")  # Switched before capture.
        page.locator("#capture-now").click()
        rejected()
        assert page.evaluate("window.shots") == 1
        begin()
        page.evaluate("window.switchDuring=true")
        page.locator("#capture-now").click()
        rejected()
        assert page.evaluate("window.shots") == 2
        begin()
        page.locator("#capture-now").click()
        expect(page.locator("#capture-save")).to_be_enabled()
        page.evaluate("window.tab.id++")  # Switched after preview.
        page.locator("#capture-save").click()
        rejected()
        assert worker.evaluate("self.calls.every(m => m.action === 'navigationOffline' && !m.cover)")
        assert worker.evaluate("async () => !JSON.stringify(await chrome.storage.local.get(null)).includes('data:image/')")

        begin()
        page.locator("#capture-now").click()
        sliders = page.locator("#capture input")
        sliders.nth(0).fill("200")
        sliders.nth(1).fill("100")
        canvas = page.locator("#capture canvas")
        expect(canvas).to_have_attribute("width", "400")
        assert canvas.evaluate("c => c.getContext('2d').getImageData(20,20,1,1).data[2]") == 255
        expected = canvas.evaluate("c => c.toDataURL('image/jpeg',0.86)")
        page.locator("#capture-save").click()
        expect(page.locator('#capture [role="status"]')).to_have_text("Cover saved locally.")
        assert worker.evaluate("self.calls.filter(m => m.action === 'navigationCapture')") == [{
            "action": "navigationCapture", "wake": False, "protocolVersion": 1, "id": "b",
            "url": "https://example.test/docs", "spaceId": "work", "revision": 12,
            "navigationRevision": 5, "cover": expected,
        }]
        assert worker.evaluate("async () => !JSON.stringify(await chrome.storage.local.get(null)).includes('data:image/')")
        print("PASS: isolated capture, duplicates, cancel, changed tab/URL, cropped thumbnail and single explicit save")


if __name__ == "__main__":
    scratch = ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-capture-", dir=scratch) as temp:
        exercise(Path(temp).resolve())
