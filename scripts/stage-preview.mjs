// Stage only a new beta installation. Never write a key to the development
// manifest: doing so would disconnect existing profiles from their storage.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, createPublicKey } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { verifyBuild } from './verify-builds.mjs'

const [exe, destination] = process.argv.slice(2)
assert(exe && destination, 'Expected an executable and a new staging directory')
const root = resolve(destination)
await mkdir(root)
const release = new URL('../packaging/windows/', import.meta.url)
const key = createPublicKey(await readFile(new URL('preview-public.pem', release)))
  .export({ type: 'spki', format: 'der' })
const extensionId = createHash('sha256').update(key).digest('hex').slice(0, 32)
  .replace(/./g, hex => String.fromCharCode(97 + parseInt(hex, 16)))
assert.equal(extensionId, 'fgfkmkkolbbgnjcckmgmjpjaafijkjhg', 'Unexpected preview ID. Check existing profile compatibility.')

const { version } = JSON.parse(await readFile(new URL('../apps/extension/package.json', import.meta.url)))
assert.match(version, /^\d+\.\d+\.\d+$/)
const body = Buffer.from(JSON.stringify({ action: 'hostInfo' }))
const header = Buffer.alloc(4)
header.writeUInt32LE(body.length)
const probe = spawnSync(resolve(exe), ['native'], {
  input: Buffer.concat([header, body]),
  env: { ...process.env, YOPO_DATA_DIR: join(root, 'host-check'), YOPO_PORT: '0' },
  windowsHide: true,
  timeout: 10000,
})
if (probe.error) throw probe.error
assert.equal(probe.status, 0, String(probe.stderr))
assert.equal(probe.stdout.readUInt32LE(), probe.stdout.length - 4)
const hostInfo=JSON.parse(probe.stdout.subarray(4))
assert(hostInfo.ok && hostInfo.hostVersion===version && hostInfo.protocolVersion===1,
  'Host is missing the setup handshake or has a different version')

for (const [target, folder] of [['chrome-mv3', 'extension'], ['firefox-mv3', 'firefox-mv3']]) {
  const { path, files } = await verifyBuild(target)
  for (const name of files) {
    const to = join(root, 'apps', folder, name)
    await mkdir(dirname(to), { recursive: true })
    if (target === 'chrome-mv3' && name === 'manifest.json') {
      const manifest = JSON.parse(await readFile(join(path, name), 'utf8'))
      manifest.key = key.toString('base64')
      await writeFile(to, JSON.stringify(manifest))
    } else await copyFile(join(path, name), to)
  }
  const staged=JSON.parse(await readFile(join(root,'apps',folder,'manifest.json'),'utf8'))
  await writeFile(join(root,folder+'-newtab.json'), JSON.stringify({
    ...staged,chrome_url_overrides:{newtab:'dashboard.html'},
  }))
}
await copyFile(exe, join(root, 'yopo.exe'))
await copyFile(new URL('../assets/brand/yopo.ico', import.meta.url), join(root, 'yopo.ico'))
await copyFile(new URL('../docs/operations.md', import.meta.url), join(root, 'README.md'))
const guide = (await readFile(new URL('setup.html', release), 'utf8'))
  .replaceAll('{{VERSION}}', version).replaceAll('{{CHROMIUM_ID}}', extensionId)
await writeFile(join(root, 'setup.html'), guide)
console.log(JSON.stringify({ version, extensionId }))
