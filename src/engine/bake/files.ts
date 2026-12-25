// The files of a bake: every map as PNG, the mesh with its texture layout as OBJ and as GLB, all in one ZIP.
import type { Finished } from './bake'
import type { BakedMesh, MapKind } from './types'

type Bytes = Uint8Array<ArrayBuffer>
const text = (s: string): Bytes => new TextEncoder().encode(s) as Bytes

const CRC = new Int32Array(256)
for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; CRC[i] = c }
function crc(...parts: Uint8Array[]): number {
  let c = -1
  for (const part of parts) for (let i = 0; i < part.length; i++) c = CRC[(c ^ part[i]) & 255] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function join(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

async function squeeze(data: Bytes): Promise<Bytes> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** A picture with `channels` values per pixel, 1 or 3, of 8 or 16 bits; `data` holds them high byte first. */
export async function png(width: number, height: number, channels: 1 | 3, bits: 8 | 16, data: Uint8Array): Promise<Bytes> {
  // Every byte less the one of the pixel before, or less the one above, whichever leaves less in the row.
  const step = (channels * bits) / 8, row = width * step, lines = new Uint8Array((row + 1) * height)
  for (let y = 0; y < height; y++) {
    const o = y * row, to = y * (row + 1)
    let left = 0, above = 0
    for (let x = 0; x < row; x += 7) {
      const v = data[o + x], a = (v - (x >= step ? data[o + x - step] : 0)) & 255, b = (v - (y > 0 ? data[o + x - row] : 0)) & 255
      left += a < 128 ? a : 256 - a; above += b < 128 ? b : 256 - b
    }
    const up = above < left
    lines[to] = up ? 2 : 1
    for (let x = 0; x < row; x++) lines[to + 1 + x] = data[o + x] - (up ? (y > 0 ? data[o + x - row] : 0) : x >= step ? data[o + x - step] : 0)
  }
  const chunk = (name: string, body: Uint8Array): Uint8Array[] => {
    const head = new Uint8Array(4), tail = new Uint8Array(4), id = text(name)
    new DataView(head.buffer).setUint32(0, body.length)
    new DataView(tail.buffer).setUint32(0, crc(id, body))
    return [head, id, body, tail]
  }
  const info = new Uint8Array(13), view = new DataView(info.buffer)
  view.setUint32(0, width); view.setUint32(4, height)
  info[8] = bits; info[9] = channels === 3 ? 2 : 0
  return join([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), ...chunk('IHDR', info), ...chunk('IDAT', await squeeze(lines)), ...chunk('IEND', new Uint8Array(0))])
}

/** Files in one ZIP, as they are: PNGs do not get smaller. */
export function zip(files: { name: string; data: Uint8Array }[]): Bytes {
  const parts: Uint8Array[] = [], list: Uint8Array[] = []
  let at = 0
  for (const { name, data } of files) {
    const id = text(name), sum = crc(data)
    const common = (view: DataView, o: number): void => {
      view.setUint16(o, 20, true); view.setUint16(o + 2, 0x800, true)          // names are UTF-8
      view.setUint16(o + 8, 0x21, true)                                        // the first day a ZIP knows
      view.setUint32(o + 10, sum, true); view.setUint32(o + 14, data.length, true); view.setUint32(o + 18, data.length, true)
      view.setUint16(o + 22, id.length, true)
    }
    const head = new Uint8Array(30), entry = new Uint8Array(46), h = new DataView(head.buffer), e = new DataView(entry.buffer)
    h.setUint32(0, 0x04034b50, true); common(h, 4)
    e.setUint32(0, 0x02014b50, true); e.setUint16(4, 20, true); common(e, 6); e.setUint32(42, at, true)
    parts.push(head, id, data); list.push(entry, id)
    at += 30 + id.length + data.length
  }
  const size = list.reduce((n, p) => n + p.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer)
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true)
  v.setUint32(12, size, true); v.setUint32(16, at, true)
  return join([...parts, ...list, end])
}

const short = (x: number): string => String(Number(x.toPrecision(7)))

/** The quads as OBJ: vertices as they were without seams, and the texture places and normals of every corner. */
function obj(name: string, mesh: BakedMesh, material: string): string {
  const { positions: p, normals: n, uvs, vertices, quads } = mesh, out = [`mtllib ${material}.mtl`, `o ${name}`]
  let count = 0
  for (const v of vertices) count = Math.max(count, v + 1)
  const at = new Int32Array(count).fill(-1)
  vertices.forEach((v, r) => { if (at[v] < 0) at[v] = r })
  // A vertex of the mesh that no quad uses has no row here: it is left out, and the others move up.
  const id = new Int32Array(count)
  let kept = 0
  for (let v = 0; v < count; v++) if (at[v] >= 0) { id[v] = ++kept; out.push(`v ${short(p[at[v] * 3])} ${short(p[at[v] * 3 + 1])} ${short(p[at[v] * 3 + 2])}`) }
  for (let r = 0; r < vertices.length; r++) out.push(`vt ${uvs[r * 2].toFixed(6)} ${uvs[r * 2 + 1].toFixed(6)}`)
  for (let r = 0; r < vertices.length; r++) out.push(`vn ${n[r * 3].toFixed(5)} ${n[r * 3 + 1].toFixed(5)} ${n[r * 3 + 2].toFixed(5)}`)
  out.push(`usemtl ${material}`, 's 1')
  for (let q = 0; q < quads.length; q += 4) {
    let face = 'f'
    for (let k = 0; k < 4; k++) { const r = quads[q + k]; face += ` ${id[vertices[r]]}/${r + 1}/${r + 1}` }
    out.push(face)
  }
  return out.join('\n') + '\n'
}

/** The mesh and its maps in one file, as game engines and Blender open it. glTF holds triangles only. */
function glb(name: string, mesh: BakedMesh, pictures: Partial<Record<'normal' | 'color' | 'emissive' | 'packed', Bytes>>, has: { occlusion: boolean; surface: boolean }): Bytes {
  const parts: Uint8Array[] = [], views: object[] = [], accessors: object[] = []
  let at = 0
  const add = (data: Uint8Array, target?: number): number => {
    const pad = (4 - (data.length % 4)) % 4
    views.push({ buffer: 0, byteOffset: at, byteLength: data.length, ...(target ? { target } : {}) })
    parts.push(data, new Uint8Array(pad))
    at += data.length + pad
    return views.length - 1
  }
  const bytes = (a: Float32Array | Uint32Array): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  const numbers = (a: Float32Array | Uint32Array, type: string, each: number, target: number, more: object = {}): number => {
    accessors.push({ bufferView: add(bytes(a), target), componentType: a instanceof Uint32Array ? 5125 : 5126, count: a.length / each, type, ...more })
    return accessors.length - 1
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  mesh.positions.forEach((x, i) => { min[i % 3] = Math.min(min[i % 3], x); max[i % 3] = Math.max(max[i % 3], x) })
  const attributes = {
    POSITION: numbers(mesh.positions, 'VEC3', 3, 34962, { min, max }), NORMAL: numbers(mesh.normals, 'VEC3', 3, 34962),
    TANGENT: numbers(mesh.tangents, 'VEC4', 4, 34962), TEXCOORD_0: numbers(mesh.uvs.map((x, i) => i % 2 ? 1 - x : x), 'VEC2', 2, 34962),
  }
  const indices = numbers(mesh.triangles, 'SCALAR', 1, 34963)
  const images: object[] = [], textures: object[] = []
  const texture = (data: Bytes | undefined, title: string): { index: number } | undefined => {
    if (!data) return undefined
    images.push({ bufferView: add(data), mimeType: 'image/png', name: `${name}_${title}` })
    textures.push({ source: images.length - 1, sampler: 0 })
    return { index: textures.length - 1 }
  }
  const color = texture(pictures.color, 'color'), normal = texture(pictures.normal, 'normal'), packed = texture(pictures.packed, 'packed'), emissive = texture(pictures.emissive, 'emissive')
  const json = {
    asset: { version: '2.0', generator: 'Fluid Point Cloud Remeshing' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes, indices, material: 0 }] }],
    materials: [{
      name,
      pbrMetallicRoughness: { metallicFactor: has.surface ? 1 : 0, roughnessFactor: has.surface ? 1 : 0.8, ...(color ? { baseColorTexture: color } : { baseColorFactor: [0.8, 0.8, 0.8, 1] }), ...(packed && has.surface ? { metallicRoughnessTexture: packed } : {}) },
      ...(normal ? { normalTexture: normal } : {}), ...(packed && has.occlusion ? { occlusionTexture: packed } : {}), ...(emissive ? { emissiveTexture: emissive, emissiveFactor: [1, 1, 1] } : {}),
    }],
    ...(textures.length ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9987 }] } : {}),
    accessors, bufferViews: views, buffers: [{ byteLength: at }],
  }
  const words = text(JSON.stringify(json)), padded = new Uint8Array(Math.ceil(words.length / 4) * 4).fill(32)
  padded.set(words)
  const head = new Uint8Array(20), view = new DataView(head.buffer), mid = new Uint8Array(8), m = new DataView(mid.buffer)
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, 28 + padded.length + at, true)
  view.setUint32(12, padded.length, true); view.setUint32(16, 0x4e4f534a, true)
  m.setUint32(0, at, true); m.setUint32(4, 0x004e4942, true)
  return join([head, padded, mid, ...parts])
}

/** All the files of a bake, in one ZIP. */
export async function writeFiles(done: Finished): Promise<Bytes> {
  const { mesh, raw, range, diagonal } = done, { size, bytes } = raw
  const name = done.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '') || 'model'
  const deep = (): Uint8Array => {
    const out = new Uint8Array(size * size * 2)
    raw.distance.forEach((d, i) => { const v = Math.min(65535, Math.max(0, Math.round(32768 + (32767 * d) / range))); out[i * 2] = v >> 8; out[i * 2 + 1] = v & 255 })
    return out
  }
  // Occlusion, roughness and metalness in one picture, as glTF wants them.
  const surface = bytes.roughness !== undefined || bytes.metalness !== undefined
  const packed = (): Uint8Array => {
    const out = new Uint8Array(size * size * 3)
    for (let i = 0; i < size * size; i++) { out[i * 3] = bytes.occlusion?.[i] ?? 255; out[i * 3 + 1] = bytes.roughness?.[i] ?? 204; out[i * 3 + 2] = bytes.metalness?.[i] ?? 0 }
    return out
  }
  const jobs: Partial<Record<MapKind | 'packed', Promise<Bytes>>> = {}
  for (const kind of ['normal', 'color', 'emissive'] as const) if (bytes[kind]) jobs[kind] = png(size, size, 3, 8, bytes[kind])
  for (const kind of ['occlusion', 'roughness', 'metalness'] as const) if (bytes[kind]) jobs[kind] = png(size, size, 1, 8, bytes[kind])
  if (raw.distance.length > 0) jobs.distance = png(size, size, 1, 16, deep())
  if (bytes.occlusion || surface) jobs.packed = png(size, size, 3, 8, packed())
  const made = Object.fromEntries(await Promise.all(Object.entries(jobs).map(async ([kind, job]) => [kind, await job] as const))) as Partial<Record<MapKind | 'packed', Bytes>>
  const mtl = [`newmtl ${name}`, 'Kd 0.8 0.8 0.8', 'Ks 0 0 0']
  const line: [MapKind, string][] = [['color', 'map_Kd'], ['normal', 'norm'], ['roughness', 'map_Pr'], ['metalness', 'map_Pm'], ['emissive', 'map_Ke'], ['distance', 'disp']]
  for (const [kind, word] of line) if (made[kind]) mtl.push(`${word} ${name}_${kind}.png`)
  if (made.color) mtl[1] = 'Kd 1 1 1'
  const files = [
    { name: `${name}_low.glb`, data: glb(name, mesh, made, { occlusion: bytes.occlusion !== undefined, surface }) },
    { name: `${name}_low.obj`, data: text(obj(name, mesh, name)) },
    { name: `${name}.mtl`, data: text(mtl.join('\n') + '\n') },
  ]
  for (const kind of ['normal', 'distance', 'occlusion', 'color', 'roughness', 'metalness', 'emissive'] as const) {
    if (made[kind]) files.push({ name: `${name}_${kind}.png`, data: made[kind] })
  }
  if (made.distance) {
    files.push({ name: `${name}_distance.txt`, data: text([
      'The distance map (16 bit) says how far the original is from the new mesh, along its normal.',
      `Middle grey (32768) is on the mesh. White is ${short(range)} outside of it, black as far inside, in the units of the model.`,
      `To displace the mesh with it: height or scale ${short(2 * range)}, midlevel 0.5. The model is ${short(diagonal)} across.`, '',
    ].join('\n')) })
  }
  return zip(files)
}
