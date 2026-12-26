import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, writeFile } from 'node:fs/promises'

const web = new URL('../apps/web/', import.meta.url)
const output = new URL('.output/', web)
const expected = ['app.js', 'index.html', 'styles.css']
const names = (await readdir(output)).sort()
if (names.join() !== expected.join()) {
  throw new Error('Unexpected Vite output for the embedded server: ' + names.join(', '))
}
const files = new Map()
for (const file of names) {
  const content = (await readFile(new URL(file, output), 'utf8')).replaceAll('\r\n', '\n').trimEnd()
  if (!content) throw new Error('Empty web asset: ' + file)
  files.set(file, content + '\n')
}
const html = files.get('index.html')
if (!html.includes('src="/app.js"') || !html.includes('href="/styles.css"') ||
    /<script(?![^>]*\bsrc=)|<style\b|\b(?:src|href)="https?:/i.test(html)) {
  throw new Error('Web assets must be local and compatible with the daemon CSP')
}
const check = process.argv.includes('--check')
for (const [file, content] of files) {
  const dest = new URL(file, web)
  const current = await readFile(dest, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (current === content) continue
  if (check) throw new Error(file + ' is out of date. Run pnpm build:web and commit the embedded files.')
  const temp = new URL(file + '.' + randomUUID() + '.tmp', web)
  await writeFile(temp, content, { flag: 'wx' })
  await rename(temp, dest)
}
console.log('Verified embedded web assets:', names.join(', '))
