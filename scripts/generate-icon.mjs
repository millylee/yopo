import { readFile, writeFile } from 'node:fs/promises'

const brand = new URL('../assets/brand/', import.meta.url)
const sizes = [16, 32, 48, 128, 256]
const images = await Promise.all(
  sizes.map((size) => readFile(new URL(`yopo-pip-${size}.png`, brand))),
)

// ICO supports storing PNG images directly. Preserve the original alpha and
// pixel data for every size.
const directory = Buffer.alloc(6 + 16 * images.length)
directory.writeUInt16LE(1, 2)
directory.writeUInt16LE(images.length, 4)
let offset = directory.length
for (const [index, image] of images.entries()) {
  const size = sizes[index]
  if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    image.toString('ascii', 12, 16) !== 'IHDR' ||
    image.readUInt32BE(16) !== size || image.readUInt32BE(20) !== size ||
    image[24] !== 8 || image[25] !== 6) {
    throw new Error(`Expected a ${size} × ${size} RGBA PNG`)
  }
  const entry = 6 + index * 16
  // ICO uses zero to represent 256 pixels in its one-byte dimensions.
  directory[entry] = directory[entry + 1] = size === 256 ? 0 : size
  directory.writeUInt16LE(1, entry + 4)
  directory.writeUInt16LE(32, entry + 6)
  directory.writeUInt32LE(image.length, entry + 8)
  directory.writeUInt32LE(offset, entry + 12)
  offset += image.length
}

await writeFile(new URL('yopo.ico', brand), Buffer.concat([directory, ...images]))
