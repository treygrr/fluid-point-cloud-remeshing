// The pictures packed into a binary FBX. The loader of three.js tells what they are by the ending of their name and
// drops them when it has none, as with pictures that were packed into a .blend. Here their first bytes tell.

/** What the loader opens by itself. */
const KNOWN = /\.(bmp|jpe?g|png|tif|webp)$/i
const HEAD = 'Kaydara FBX Binary  '

function typeOf(b: Uint8Array, name: string): [ending: string, type: string] | null {
  const says = (at: number, text: string): boolean => [...text].every((c, i) => b[at + i] === c.charCodeAt(0))
  if (b[0] === 0x89 && says(1, 'PNG')) return ['png', 'image/png']
  if (b[0] === 0xff && b[1] === 0xd8) return ['jpg', 'image/jpeg']
  if (says(0, 'RIFF') && says(8, 'WEBP')) return ['webp', 'image/webp']
  if (says(0, 'BM')) return ['bmp', 'image/bmp']
  if (says(0, 'GIF8')) return ['gif', 'image/gif']
  if (says(4, 'ftypavif')) return ['avif', 'image/avif']
  if (/\.tga$/i.test(name)) return ['tga', 'image/x-tga']                 // it has no mark of its own
  return null
}

/** Takes out the packed pictures that the loader would drop, as files with the ending that belongs to them. In `data`
 *  they are then hidden from the loader, so that it asks for them by name like for pictures beside the file. */
export function takePictures(data: ArrayBuffer): File[] {
  const bytes = new Uint8Array(data), view = new DataView(data), files: File[] = [], latin = new TextDecoder()
  const text = (at: number, length: number): string => latin.decode(bytes.subarray(at, at + length))
  if (data.byteLength < 64 || text(0, HEAD.length) !== HEAD) return files
  const wide = view.getUint32(23, true) >= 7500, word = wide ? 8 : 4
  const number = (at: number): number => (wide ? Number(view.getBigUint64(at, true)) : view.getUint32(at, true))
  interface Node { name: string; nameAt: number; values: number; inside: number; end: number }
  const nodes = function* (at: number, end: number): Generator<Node> {
    while (at + 3 * word + 1 <= end) {
      const next = number(at), listed = number(at + 2 * word), length = bytes[at + 3 * word], nameAt = at + 3 * word + 1
      if (next <= at || next > end) return                // the empty node at the end of a list
      const values = nameAt + length
      yield { name: text(nameAt, length), nameAt, values, inside: values + listed, end: next }
      at = next
    }
  }
  try {
    for (const objects of nodes(27, data.byteLength)) {
      if (objects.name !== 'Objects') continue
      for (const video of nodes(objects.inside, objects.end)) {
        if (video.name !== 'Video') continue
        let relative = '', full = '', content: Node | null = null
        for (const node of nodes(video.inside, video.end)) {
          const string = bytes[node.values] === 83 ? text(node.values + 5, view.getUint32(node.values + 1, true)) : ''
          if (node.name === 'RelativeFilename') relative = string
          else if (node.name === 'Filename') full = string
          else if (node.name === 'Content' && bytes[node.values] === 82) content = node
        }
        const name = relative || full
        if (!content || !name || KNOWN.test(name)) continue
        const picture = bytes.slice(content.values + 5, content.values + 5 + view.getUint32(content.values + 1, true)), type = typeOf(picture, name)
        if (!type) continue
        files.push(new File([picture], `${name.split(/[\\/]/).pop()}.${type[0]}`, { type: type[1] }))
        bytes[content.nameAt] = 88                           // "Xontent"
      }
    }
  } catch { /* a damaged file: the loader says so */ }
  return files
}
