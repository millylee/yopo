# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.50"]
# ///
"""Exercise the built popup and worker with synthetic local and account roots.

Each run uses a fresh Chromium profile and a disposable build with the native
messaging permission removed. Only the bookmark and host APIs are simulated.
"""

from collections import Counter
import os
from pathlib import Path
import tempfile

from playwright.sync_api import sync_playwright

from scope_change_smoke import PROJECT, isolated_copy


INSTALL_FIXTURE = """async () => {
  const {runtime, bookmarks, storage} = chrome
  if (runtime.getManifest().permissions.includes('nativeMessaging')) throw Error('Host enabled')
  if (Object.keys(await storage.local.get(null)).length) throw Error('Expected fresh profile')

  const folder=(id,parentId,title,syncing,children=[])=>({id,parentId,title,syncing,children})
  const link=(id,parentId,title,syncing)=>({id,parentId,title,syncing,url:'https://'+id+'.example.org/'})
  const localBar={...folder('1','0','书签栏',false,[
    link('3','1','Local fixed',false), link('4','1','Local work',false)
  ]),folderType:'bookmarks-bar'}
  const localOther={...folder('2','0','其他书签',false),folderType:'other'}
  const accountBar={...folder('11','0','书签栏',true,[
    link('13','11','Account fixed',true),link('14','11','Account work',true)
  ]),folderType:'bookmarks-bar'}
  const accountOther={...folder('12','0','其他书签',true),folderType:'other'}
  const spaces=[{id:'work',name:'工作'},{id:'home',name:'家庭'}]
  const sim=self.sim={
    mode:'online', roots:[localBar,localOther,accountBar,accountOther],
    allowed:false, native:[], writes:[], violations:[], revision:1,
    nodes:[{id:'nas',spaceId:'home',parentId:null,type:'bookmark',title:'NAS',
      url:'https://nas.example.org/',sort:1,deletedAt:null}]
  }
  const visible=()=>{
    switch (sim.mode) {
      case 'online': return sim.roots
      case 'offline': return [localBar,localOther]
      case 'partial': return [localBar,localOther,accountBar]
      case 'replaced': return [
        localBar,localOther,
        {...accountBar,id:'21',children:[]},
        {...accountOther,id:'22',children:[]}
      ]
      default: throw Error('unknown mode')
    }
  }
  const clone=data=>structuredClone(data)
  function fail(reason) {
    sim.violations.push(reason)
    throw Error(reason)
  }
  function find(id,children=visible()) {
    for (const n of children) {
      if (n.id===id) return n
      const found=n.children && find(id,n.children)
      if (found) return found
    }
  }
  function lookup(id) {
    return find(id) || fail('unknown or disconnected node: '+id)
  }
  function log(operation,id,parentId) {
    if (!sim.allowed) fail('write before consent: '+operation)
    sim.writes.push({operation,id,parentId,mode:sim.mode})
  }
  let serial=100
  bookmarks.getTree=async()=>clone([{id:'0',title:'',syncing:false,children:visible()}])
  bookmarks.create=async({title,parentId,url,index})=>{
    const parent=lookup(parentId)
    const id=String(++serial)
    log('create',id,parentId)
    const node=url ? {id,title,parentId,url,syncing:parent.syncing} : folder(id,parentId,title,parent.syncing)
    parent.children.splice(index??parent.children.length,0,node)
    return clone(node)
  }
  bookmarks.move=async(id,{parentId,index})=>{
    const item=lookup(id)
    const src=lookup(item.parentId)
    const dest=lookup(parentId??item.parentId)
    if (item.syncing!==dest.syncing || src.syncing!==dest.syncing) fail('cross-scope move: '+id)
    if (id==='3'||id==='13') fail('moved a fixed bookmark: '+id)
    log('move',id,dest.id)
    src.children.splice(src.children.indexOf(item),1)
    dest.children.splice(index??dest.children.length,0,item)
    item.parentId=dest.id
    return clone(item)
  }
  bookmarks.update=async(id,fields)=>{
    const item=lookup(id)
    if (id==='3'||id==='13') fail('updated a fixed bookmark: '+id)
    log('update',id,item.parentId)
    return clone(Object.assign(item,fields))
  }
  for (const op of ['remove','removeTree']) bookmarks[op]=async id=>fail(op+': '+id)

  runtime.sendNativeMessage=async(name,request)=>{
    if (name!=='app.yopo.native') fail('wrong native host')
    sim.native.push(clone(request))
    if (request.action==='state') return clone({
      ok:true,spaces,nodes:sim.nodes,revision:sim.revision,nextOffset:null
    })
    if (!sim.allowed) fail('native write without consent')
    if (request.action==='backup') return {ok:true}
    if (request.action!=='apply') fail('unexpected action: '+request.action)
    for (const {before,after} of request.changes) {
      if (after.deletedAt!=null || before || sim.nodes.some(n=>n.id===after.id))
        fail('unexpected edit, delete or duplicate: '+after.id)
      sim.nodes.push(clone(after))
    }
    return {ok:true,status:'committed',revision:++sim.revision}
  }
  runtime.connectNative=()=>({
    onMessage:{addListener(){}},onDisconnect:{addListener(){}},postMessage(){},disconnect(){}
  })
}"""


def links(node):
    if "url" in node:
        yield node
    for child in node.get("children", []):
        assert child["syncing"] == node["syncing"]
        assert child["parentId"] == node["id"]
        yield from links(child)


def exercise(pw, extension, profile, invalid_scope):
    context = pw.chromium.launch_persistent_context(
        profile,
        executable_path=os.getenv("YOPO_TEST_CHROMIUM") or pw.chromium.executable_path,
        headless=True,
        args=[
            "--disable-extensions-except=" + str(extension),
            "--load-extension=" + str(extension),
            "--disable-sync",
            "--disable-background-networking",
        ],
    )
    try:
        worker = context.service_workers[0] if context.service_workers else context.wait_for_event(
            "serviceworker", timeout=10000
        )
        worker.evaluate(INSTALL_FIXTURE)
        page = context.new_page()
        page.set_default_timeout(8000)
        page.goto(worker.url.rsplit("/", 1)[0] + "/popup.html")

        def click(selector):
            page.locator(selector).click()
            page.locator("#loading").wait_for(state="hidden")

        def snapshot():
            state = worker.evaluate("""async () => ({
              ...self.sim, data:await chrome.storage.local.get(null)
            })""")
            assert not state["violations"], state["violations"]
            return state

        def unchanged():
            state = snapshot()
            assert not state["writes"]
            assert not state["data"].get("binding")
            assert all(call["action"] == "state" for call in state["native"])

        click("#preview")
        page.locator("#setup").wait_for()
        assert page.locator("#active").count() == 1
        page.locator("#active").select_option("work")
        for node_id in ("4", "14"):
            page.locator(f'#entries input[value="{node_id}"]').check()
        consent = page.locator("#allow-account")
        assert not consent.is_checked()
        assert page.locator("#bind").is_disabled()
        unchanged()
        consent.check()
        unchanged()
        worker.evaluate("self.sim.allowed=true")
        click("#bind")
        page.locator("#manage").wait_for()
        assert page.locator("#spaces").count() == 1
        assert page.locator("#spaces button").count() == 2

        def check(active, offline=False):
            state = snapshot()
            data = state["data"]
            assert not data.get("paused") and not data.get("problem"), page.locator("body").inner_text()
            assert not data.get("outbox") and not data.get("missing")
            primary = data["binding"]
            peer = primary["peer"]
            assert primary["scope"] == "local" and peer["scope"] == "account"
            assert primary["clientId"] == peer["clientId"]
            assert primary["active"] == active
            assert bool(primary.get("accountOffline")) == offline
            if not offline:
                assert peer["active"] == active
            local, _, account, _ = state["roots"]
            assert local["children"][0]["id"] == "3" and account["children"][0]["id"] == "13"
            assert Counter(n["title"] for n in state["nodes"]) == Counter(["Local work", "Account work", "NAS"])
            assert all(n["spaceId"] == ("home" if n["title"] == "NAS" else "work") for n in state["nodes"])
            native = [n for root in state["roots"] for n in links(root)]
            assert Counter(n["title"] for n in native) == Counter([
                "Local fixed", "Account fixed", "Local work", "Account work", "NAS",
            ])
            for n in native:
                if n["title"].endswith("work"):
                    assert n["id"] == ("4" if n["title"] == "Local work" else "14")
            if active == "work":
                assert [n["id"] for n in local["children"]] == ["3", "4"]
                assert [n["id"] for n in account["children"]] == ["13", "14"]
            else:
                assert [n["title"] for n in local["children"]] == ["Local fixed", "NAS"]
                if not offline:
                    assert [n["id"] for n in account["children"]] == ["13"]
            return state

        bound = check("work")
        go_home = '#spaces button[title="家庭"]'
        go_work = '#spaces button[title="工作"]'
        click(go_home)
        check("home")
        click(go_work)
        assert check("work")["roots"] == bound["roots"]

        worker.evaluate("self.sim.mode='offline'")
        click("#sync")
        detached = check("work", offline=True)
        assert detached["data"]["binding"]["peer"] == bound["data"]["binding"]["peer"]
        click(go_home)
        assert check("home", offline=True)["roots"][2:] == bound["roots"][2:]
        worker.evaluate("self.sim.mode='online'")
        click("#sync")
        check("home")
        click("#sync")
        check("home")
        click(go_work)
        restored = check("work")
        assert restored["roots"] == bound["roots"]
        assert restored["nodes"] == bound["nodes"]
        assert all(w["operation"] == "move" for w in restored["writes"][len(bound["writes"]):])

        # A partial pair or a different account cannot inherit previous consent.
        worker.evaluate("mode=>{self.sim.mode=mode}", invalid_scope)
        click("#sync")
        page.locator("#scope-warning").wait_for()
        stopped = snapshot()
        assert stopped["data"]["paused"]
        assert stopped["writes"] == restored["writes"]
        assert stopped["nodes"] == bound["nodes"]
        assert stopped["roots"] == bound["roots"]
        print("PASS: unified selection, account opt-in, offline switching, rejoin and", invalid_scope)
    finally:
        context.close()


if __name__ == "__main__":
    scratch = PROJECT.parents[1] / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="yopo-unified-", dir=scratch) as tmp, sync_playwright() as pw:
        directory = Path(tmp).resolve()
        assert directory.parent == scratch.resolve()
        build = isolated_copy(directory)
        for mode in ("partial", "replaced"):
            exercise(pw, build, directory / mode, mode)
