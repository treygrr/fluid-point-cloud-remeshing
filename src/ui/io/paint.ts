// The pictures of a model: reads those that came with it, says which are missing, and finds the place of those that
// are added later.
import { Color, RepeatWrapping } from 'three'
import type { Material as ThreeMaterial, MeshStandardMaterial, Texture } from 'three'
import { PICTURE_KINDS } from '../../engine/bake/types'
import type { Material, Picture, PictureKind, PictureUse } from '../../engine/bake/types'

/** A picture that the materials use. Its pixels go to the engine; `ready` says that they are there. */
export interface PictureSlot { name: string; kind: PictureKind; ready: boolean }
export interface PaintPlan {
  materials: Material[]
  slots: PictureSlot[]
  /** The pixels still to be sent, by the place of their slot. */
  fresh: { at: number; picture: Picture }[]
}

const PICTURE = /\.(png|jpe?g|webp|bmp|gif|avif|tga)$/i
export const PICTURE_TYPES = 'image/*,.tga'
export const isPicture = (file: File): boolean => PICTURE.test(file.name) || file.type.startsWith('image/')

const stem = (name: string): string => (name.split(/[\\/]/).pop() ?? '').replace(PICTURE, '').toLowerCase()

/** The file that a model means by a name: with or without its ending, for the names are not always kept whole. */
export const pictureNamed = (files: readonly File[], name: string): File | undefined =>
  files.find(f => isPicture(f) && f.name.toLowerCase() === (name.split(/[\\/]/).pop() ?? '').toLowerCase()) ?? files.find(f => isPicture(f) && stem(f.name) === stem(name))

// ---- Pictures that are missing -----------------------------------------------------------------------------------

const MARK = 3

/** A tiny picture to load in the place of a missing one: its height says which. */
export function missingPicture(at: number): string {
  const height = at + 1, row = 12, bytes = new Uint8Array(54 + row * height), view = new DataView(bytes.buffer)
  bytes[0] = 66; bytes[1] = 77
  view.setUint32(2, bytes.length, true); view.setUint32(10, 54, true); view.setUint32(14, 40, true)
  view.setInt32(18, MARK, true); view.setInt32(22, height, true); view.setUint16(26, 1, true); view.setUint16(28, 24, true)
  view.setUint32(34, row * height, true)
  return `data:image/bmp;base64,${btoa(String.fromCharCode(...bytes))}`
}

// ---- Reading ------------------------------------------------------------------------------------------------------

type Drawable = HTMLImageElement | ImageBitmap | HTMLCanvasElement
interface Plain { data: ArrayLike<number>; width: number; height: number }

function pixelsOf(image: Drawable | Plain): Picture {
  const { width, height } = image
  if ('data' in image) {
    const each = Math.round(image.data.length / (width * height)), pixels = new Uint8Array(width * height * 4).fill(255)
    for (let i = 0; i < width * height; i++) for (let k = 0; k < 4; k++) if (k < each || (each < 3 && k < 3)) pixels[i * 4 + k] = image.data[i * each + (each < 3 && k < 3 ? 0 : k)]
    return { width, height, pixels }
  }
  const canvas = new OffscreenCanvas(width, height), context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('The browser could not open a picture.')
  context.drawImage(image, 0, 0)
  return { width, height, pixels: context.getImageData(0, 0, width, height).data }
}

async function openPicture(file: File): Promise<Picture> {
  if (/\.tga$/i.test(file.name)) {
    const { TGALoader } = await import('three/examples/jsm/loaders/TGALoader.js')
    return pixelsOf(new TGALoader().parse(await file.arrayBuffer()) as unknown as Plain)
  }
  try {
    const image = await createImageBitmap(file, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
    const picture = pixelsOf(image)
    image.close()
    return picture
  } catch { throw new Error(`"${file.name}" could not be read as a picture.`) }
}

const MAPS: Record<PictureKind, 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap' | 'emissiveMap'> =
  { color: 'map', normal: 'normalMap', roughness: 'roughnessMap', metalness: 'metalnessMap', emissive: 'emissiveMap' }

/** What the materials of a loaded model are, with the pictures that came with it. `missing` has the names of those
 *  that did not, in the order in which missingPicture() was asked for them. In an FBX a picture takes the place of the
 *  colour of its material; elsewhere it is multiplied by it. */
export function readPaint(materials: readonly ThreeMaterial[], missing: readonly string[], fbx: boolean): PaintPlan {
  const slots: PictureSlot[] = [], fresh: PaintPlan['fresh'] = [], known = new Map<unknown, number>()
  const slotOf = (texture: Texture, kind: PictureKind): number => {
    const image = texture.image as Drawable | Plain | null | undefined, key = image ?? texture
    const old = known.get(key)
    if (old !== undefined) return old
    const at = slots.length, there = image && image.width > 0 && image.height > 0, lost = there && !('data' in image) && image.width === MARK ? missing[image.height - 1] : undefined
    known.set(key, at)
    if (!there || lost !== undefined) slots.push({ name: (lost ?? texture.name).split(/[\\/]/).pop() || kind, kind, ready: false })
    else {
      slots.push({ name: texture.name || kind, kind, ready: true })
      fresh.push({ at, picture: pixelsOf(image) })
    }
    return at
  }
  const list = materials.map((raw): Material => {
    const m = raw as Partial<MeshStandardMaterial>, maps: Material['maps'] = {}
    for (const kind of PICTURE_KINDS) {
      const texture = m[MAPS[kind]]
      if (!texture?.isTexture) continue
      texture.updateMatrix()
      const e = texture.matrix.elements, s = texture.flipY ? -1 : 1
      maps[kind] = { picture: slotOf(texture, kind), repeat: texture.wrapS === RepeatWrapping, matrix: [e[0], e[3], e[6], s * e[1], s * e[4], texture.flipY ? 1 - e[7] : e[7]] }
    }
    const color = m.color?.isColor && !(fbx && maps.color) ? m.color : new Color(1, 1, 1), glow = m.emissiveIntensity ?? 1
    return {
      name: raw.name || 'material', maps, color: [color.r, color.g, color.b],
      emissive: m.emissive?.isColor ? [m.emissive.r * glow, m.emissive.g * glow, m.emissive.b * glow] : [0, 0, 0],
      roughness: m.roughness ?? 0.8, metalness: m.metalness ?? 0, bump: m.normalScale ? [m.normalScale.x, m.normalScale.y] : [1, 1],
    }
  })
  return { materials: list, slots, fresh }
}

// ---- Adding -------------------------------------------------------------------------------------------------------

const WORDS: [PictureKind, RegExp][] = [
  ['normal', /norm|nrm|nor(?![a-z])|_n$/], ['roughness', /rough|_r$/], ['metalness', /metal|_m$/], ['emissive', /emis|glow/],
  ['color', /colou?r|albedo|diff|base|_[acd]$/],
]
/** Maps that a material has no use for here: they are baked anew, or are something else than what these five say. */
const OTHER = /occlu|(^|[^a-z])ao([^a-z]|$)|height|displ|distance|depth|bump|mask|specular|gloss|opacity|alpha|packed/
/** Occlusion, roughness and metalness in one picture: red, green and blue. */
const THREE_IN_ONE = /(^|[^a-z])(orm|arm|metallic-?_?roughness)([^a-z]|$)/
const kindOf = (name: string): PictureKind | null => WORDS.find(([, words]) => words.test(stem(name)))?.[0] ?? null

/** Puts pictures where they belong: to the missing one of their name, else to the missing one of their kind, else to
 *  the materials that have none of that kind; and with `replace` in the place of the only one of that kind. Returns the
 *  plan with them, and the names that found no place. */
export async function addPictures(plan: PaintPlan, files: readonly File[], replace: boolean): Promise<{ plan: PaintPlan; left: string[] }> {
  const materials = plan.materials.map(m => ({ ...m, maps: { ...m.maps } })), slots = plan.slots.map(s => ({ ...s })), fresh: PaintPlan['fresh'] = [], left: string[] = []
  for (const file of files.filter(isPicture)) {
    let at = slots.findIndex(s => stem(s.name) === stem(file.name))
    if (at < 0 && THREE_IN_ONE.test(stem(file.name))) {
      const bare = materials.filter(m => !m.maps.roughness && !m.maps.metalness)
      if (bare.length === 0) { left.push(file.name); continue }
      at = slots.length
      slots.push({ name: file.name, kind: 'roughness', ready: true })
      fresh.push({ at, picture: await openPicture(file) })
      for (const m of bare) { m.maps.roughness = m.maps.metalness = { picture: at, repeat: true, matrix: [1, 0, 0, 0, -1, 1] }; m.roughness = m.metalness = 1 }
      continue
    }
    if (at < 0 && OTHER.test(stem(file.name))) { left.push(file.name); continue }
    const open = slots.filter(s => !s.ready)
    const kind = kindOf(file.name) ?? (open.length === 1 ? open[0].kind : 'color')
    if (at < 0) at = slots.findIndex(s => !s.ready && s.kind === kind)
    if (at < 0) {
      const same = slots.filter(s => s.kind === kind), bare = materials.filter(m => !m.maps[kind])
      if (bare.length > 0) {
        at = slots.length
        slots.push({ name: file.name, kind, ready: false })
        const use: PictureUse = { picture: at, repeat: true, matrix: [1, 0, 0, 0, -1, 1] }
        for (const m of bare) {
          m.maps[kind] = use
          if (kind === 'color') m.color = [1, 1, 1]
          if (kind === 'emissive') m.emissive = [1, 1, 1]
          if (kind === 'metalness') m.metalness = 1
          if (kind === 'roughness') m.roughness = 1
        }
      } else if (replace && same.length === 1) at = slots.indexOf(same[0])     // another one in the place of the only one
      else { left.push(file.name); continue }
    }
    fresh.push({ at, picture: await openPicture(file) })
    slots[at] = { ...slots[at], name: file.name, ready: true }
    // A normal picture made for DirectX has its green the other way up.
    if (kind === 'normal' && /(^|[^a-z])(dx|directx)([^a-z]|$)/i.test(file.name)) {
      for (const m of materials) if (m.maps.normal?.picture === at) m.bump = [m.bump[0], -Math.abs(m.bump[1])]
    }
  }
  return { plan: { materials, slots, fresh }, left }
}
