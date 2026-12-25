// The original with what its file paints it with: pictures, colours of its corners, and the values of its materials.
// The bake reads the same (engine/bake/paint.ts), so both have to agree about where a picture lies.
import { BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, NoColorSpace, RepeatWrapping, RGBAFormat, SRGBColorSpace } from 'three'
import type { IUniform, Texture } from 'three'
import type { Material, Picture, PictureUse, Skin } from '../../engine/bake/types'
import type { SourceInput } from '../../engine/types'
import { changeShader, nearer } from './shaders'
import type { ShaderChange } from './shaders'
import { smoothTriangles } from './smooth'

/** What a model is painted with, for drawing. The pictures are in the order that the materials count them in; one that
 *  is missing is not there. */
export interface Coat { skin: Skin; materials: Material[]; pictures: (Picture | undefined)[] }

/** Whether there is anything to see of it. */
export const showsPaint = ({ skin, materials, pictures }: Coat): boolean =>
  skin.colors !== null || materials.length > 1
  || (skin.uvs !== null && materials.some(m => Object.values(m.maps).some(use => pictures[use.picture] !== undefined)))

/** One corner after the other, with the triangles of each material together. */
export function coatGeometry(mesh: SourceInput, { skin, materials }: Coat, smooth: boolean): BufferGeometry {
  const { positions: p, indices } = mesh, count = indices.length, geometry = new BufferGeometry()
  if (smooth && !skin.normals) {
    const { positions, normals } = smoothTriangles(p, indices)
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    geometry.setAttribute('normal', new BufferAttribute(normals, 3))
  } else {
    const positions = new Float32Array(count * 3)
    for (let c = 0; c < count; c++) for (let k = 0; k < 3; k++) positions[c * 3 + k] = p[indices[c] * 3 + k]
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    if (smooth && skin.normals) geometry.setAttribute('normal', new BufferAttribute(skin.normals, 3, true))
  }
  if (skin.uvs) geometry.setAttribute('uv', new BufferAttribute(skin.uvs, 2))
  if (skin.colors) {
    // They are sRGB in 8 bits; a shader gets them linear.
    const linear = Float32Array.from({ length: 256 }, (_, i) => { const x = i / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
    geometry.setAttribute('color', new BufferAttribute(Float32Array.from(skin.colors, x => linear[x]), 3))
  }
  if (skin.material) {
    const start = new Uint32Array(materials.length + 1), of = skin.material
    for (let t = 0; t < of.length; t++) start[of[t] + 1]++
    for (let m = 0; m < materials.length; m++) { if (start[m + 1] > 0) geometry.addGroup(start[m] * 3, start[m + 1] * 3, m); start[m + 1] += start[m] }
    const order = new Uint32Array(count), next = start.slice()
    for (let t = 0; t < of.length; t++) { const at = next[of[t]]++ * 3; order[at] = t * 3; order[at + 1] = t * 3 + 1; order[at + 2] = t * 3 + 2 }
    geometry.setIndex(new BufferAttribute(order, 1))
  } else geometry.addGroup(0, count, 0)
  return geometry
}

/** The materials of the model. `flat`: every triangle is shaded as flat as it is. */
export function coatMaterials({ skin, materials, pictures }: Coat, lift: IUniform<number>, sharpness: number, flat: boolean, ...changes: ShaderChange[]): MeshStandardMaterial[] {
  const made = new Map<string, Texture>()
  const texture = (use: PictureUse | undefined, color: boolean): Texture | null => {
    const picture = use && skin.uvs ? pictures[use.picture] : undefined
    if (!use || !picture) return null
    const key = JSON.stringify([use, color]), old = made.get(key)
    if (old) return old
    const out = new DataTexture(picture.pixels as Uint8Array<ArrayBuffer>, picture.width, picture.height, RGBAFormat), m = use.matrix
    out.colorSpace = color ? SRGBColorSpace : NoColorSpace
    out.wrapS = out.wrapT = use.repeat ? RepeatWrapping : ClampToEdgeWrapping
    out.minFilter = LinearMipmapLinearFilter; out.magFilter = LinearFilter
    out.generateMipmaps = true; out.anisotropy = sharpness; out.needsUpdate = true
    out.matrixAutoUpdate = false
    out.matrix.set(m[0], m[1], m[2], m[3], m[4], m[5], 0, 0, 1)
    made.set(key, out)
    return out
  }
  return materials.map(m => {
    const { maps } = m, material = new MeshStandardMaterial({
      map: texture(maps.color, true), normalMap: texture(maps.normal, false), emissiveMap: texture(maps.emissive, true),
      roughnessMap: texture(maps.roughness, false), metalnessMap: texture(maps.metalness, false),
      roughness: m.roughness, metalness: m.metalness, vertexColors: skin.colors !== null, flatShading: flat, side: DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
    })
    material.color.setRGB(...m.color); material.emissive.setRGB(...m.emissive)
    // The shader takes the ways of the picture for those of u and v: where they run against each other, it is turned.
    const turn = maps.normal?.matrix
    if (turn) material.normalScale.set(m.bump[0] * (turn[0] < 0 ? -1 : 1), m.bump[1] * (turn[4] < 0 ? -1 : 1))
    return changeShader(material, nearer(lift), ...changes)
  })
}

export function disposeCoat(materials: readonly MeshStandardMaterial[]): void {
  for (const material of materials) {
    for (const map of [material.map, material.normalMap, material.emissiveMap, material.roughnessMap, material.metalnessMap]) map?.dispose()
    material.dispose()
  }
}
