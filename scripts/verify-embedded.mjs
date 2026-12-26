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
