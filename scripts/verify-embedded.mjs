import {readFile} from 'node:fs/promises'

// The current server uses include_str! for all three assets. In particular,
// -SkipBuild must not ship a previous daemon with a newly built extension.
const executable = await readFile(process.argv[2])
for (const name of ['index.html', 'app.js', 'styles.css']) {
  const asset = await readFile(new URL('../apps/web/' + name, import.meta.url))
  if (!asset.length || !executable.includes(asset)) {
    throw new Error('Rebuild the daemon after updating ' + name)
  }
}
console.log('Verified embedded HTML, JS and CSS in', process.argv[2])
if (executable.subarray(0, 2).toString() === 'MZ') {
  // The Windows SDK stores each ICO frame as a separate RT_ICON resource.
  // Verify the original transparent frames, not just an .ico on disk.
  for (const size of [16, 32, 48, 128, 256]) {
    const frame = await readFile(new URL('../assets/brand/yopo-pip-' + size + '.png', import.meta.url))
    if (!frame.length || !executable.includes(frame)) {
      throw new Error(`Missing or stale ${size}px Yopo icon in ${process.argv[2]}`)
    }
  }
  console.log('Verified five Windows icon sizes')
}
