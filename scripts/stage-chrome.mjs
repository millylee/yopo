// Users of 0.1.x loaded apps/extension itself. Keep its absolute path stable:
// changing it gives unpacked extensions a new ID and a different storage area.
import {copyFile, mkdir, rename, lstat} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {dirname,join} from 'node:path'
import {project,verifyBuild} from './verify-builds.mjs'

const {path,files}=await verifyBuild('chrome-mv3')
// Publish content-hashed resources first, then entrypoints and manifest last.
// Don't clear the destination: it contains sources and may still serve old pages.
for (const file of files) {
  const dest=join(project,file)
  const dir=dirname(dest)
  await mkdir(dir,{recursive:true})
  if ((await lstat(dir)).isSymbolicLink()) throw new Error('Unexpected directory link: '+dir)
  const temp=dest+'.'+randomUUID()+'.tmp'
  await copyFile(join(path,file),temp)
  await rename(temp,dest)
}
console.log('Chrome MV3 staged at',project)
