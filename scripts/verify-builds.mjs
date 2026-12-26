import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

export const project = fileURLToPath(new URL('../apps/extension/', import.meta.url))
const {version} = JSON.parse(await readFile(join(project,'package.json'),'utf8'))
const permissions = ['alarms','bookmarks','nativeMessaging','storage','unlimitedStorage']

export async function verifyBuild(target) {
  const [browser, mv] = target.split('-')
  const firefox = browser === 'firefox'
  const v3 = mv === 'mv3'
  const path = join(project,'.output',target)
  const manifest = JSON.parse(await readFile(join(path,'manifest.json'),'utf8'))
  assert.equal(manifest.version,version)
  assert.equal(manifest.manifest_version,v3 ? 3 : 2)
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
  const html = await readFile(join(path,'popup.html'),'utf8')
  const assets = [...html.matchAll(/(?:src|href)="\/((?:chunks|assets)\/[\w.-]+)"/g)].map(m=>m[1])
  assert(assets.some(n=>n.endsWith('.js')) && assets.some(n=>n.endsWith('.css')))
  const files = [...assets, 'icons/yopo.svg', 'icons/yopo-dark.svg',
    ...[16,32,48,128].map(size=>`icons/${size}.png`), 'background.js', 'popup.html', 'manifest.json']
  for (const name of files) assert((await readFile(join(path,name))).length>0, name)
  return {path,files}
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  for (const target of ['chrome-mv3','firefox-mv3','firefox-mv2','chrome-mv2']) {
    await verifyBuild(target)
    console.log('Verified',target,version)
  }
}
