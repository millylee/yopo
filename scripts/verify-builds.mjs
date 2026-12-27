import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

export const project = fileURLToPath(new URL('../apps/extension/', import.meta.url))
const {version} = JSON.parse(await readFile(join(project,'package.json'),'utf8'))
const permissions = ['activeTab','alarms','bookmarks','nativeMessaging','storage','unlimitedStorage']

export async function verifyBuild(target) {
  const [browser, mv] = target.split('-')
  const firefox = browser === 'firefox'
  const v3 = mv === 'mv3'
  const path = join(project,'.output',target)
  const manifest = JSON.parse(await readFile(join(path,'manifest.json'),'utf8'))
  assert.equal(manifest.version,version)
  assert.equal(manifest.manifest_version,v3 ? 3 : 2)
  assert.equal(manifest.chrome_url_overrides, undefined, 'New tab takeover must be opt-in')
  assert.equal(manifest.default_locale,'zh_CN')
  assert.equal(manifest.commands[v3 ? '_execute_action' : '_execute_browser_action'].suggested_key.default,'Alt+Shift+Y')
  const messages = ['zh_CN','zh_TW','en'].map(language => `_locales/${language}/messages.json`)
  for (const file of messages) {
    const dict=JSON.parse(await readFile(join(path,file),'utf8'))
    assert(dict.extensionName.message && dict.description.message)
  }
  assert.deepEqual(manifest.permissions.sort(),permissions)
  assert.equal(manifest[v3 ? 'action':'browser_action'].default_popup,'popup.html')
  assert.equal(manifest[v3 ? 'browser_action':'action'],undefined)
  if (firefox) {
    const {gecko} = manifest.browser_specific_settings
    assert.equal(gecko.id,'yopo@local.yopo.app')
    assert.deepEqual(gecko.data_collection_permissions.required,['bookmarksInfo'])
  } else {
    assert.equal(manifest.key,undefined,'Adding a Chrome key would change existing unpacked extension IDs')
    assert.equal(manifest.minimum_chrome_version,'134')
  }
  if (!firefox && v3) assert.equal(manifest.background.service_worker,'background.js')
  else {
    assert.deepEqual(manifest.background.scripts,['background.js'])
    assert.equal(manifest.background.service_worker,undefined)
  }
  const assets = new Set()
  assert.equal(manifest.options_ui.page,'options.html')
  const pages = ['popup.html','manage.html','restore.html','options.html','dashboard.html']
  for (const page of pages) {
    const html = await readFile(join(path,page),'utf8')
    // WXT publishes icons from the brand directory. Never hash a stale copy
    // from a previous in-place installation into a store build.
    if (page !== 'popup.html') assert(html.includes('href="/icons/32.png"'), page+' must use the packaged favicon')
    const links = [...html.matchAll(/(?:src|href)="\/((?:chunks|assets)\/[\w.-]+)"/g)].map(m=>m[1])
    assert(links.some(n=>n.endsWith('.js')) && links.some(n=>n.endsWith('.css')),page)
    for (const asset of links) assets.add(asset)
  }
  // Include transitive React/WXT imports as well as each entry's direct assets.
  for (const dir of ['assets','chunks']) {
    for (const file of await readdir(join(path,dir))) {
      if (/^[\w.-]+\.(js|css|png|svg)$/.test(file)) assets.add(dir+'/'+file)
    }
  }
  const files = [...assets, ...messages, 'icons/yopo.svg', 'icons/yopo-dark.svg',
    ...[16,32,48,128].map(size=>`icons/${size}.png`), 'background.js', ...pages, 'manifest.json']
  for (const name of files) assert((await readFile(join(path,name))).length>0, name)
  return {path,files}
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  for (const target of ['chrome-mv3','firefox-mv3','firefox-mv2','chrome-mv2']) {
    await verifyBuild(target)
    console.log('Verified',target,version)
  }
}
