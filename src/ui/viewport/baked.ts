// The rebuilt mesh with what was baked onto it: with all its maps, as it will look elsewhere, or with one of them as
// it is.
import {
  BufferAttribute, BufferGeometry, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  NoColorSpace, RGBAFormat, SRGBColorSpace,
} from 'three'
import type { IUniform, Texture } from 'three'
import type { Baked, MapKind } from '../../engine/bake/types'
import type { Look } from '../store'
import { changeShader, nearer } from './shaders'

export class BakedLayer {
  readonly object: Mesh<BufferGeometry, MeshStandardMaterial | MeshBasicMaterial>
  private baked: Baked | null = null
  private look: Look = 'all'
  private readonly lit: MeshStandardMaterial
  private readonly bare: MeshBasicMaterial
  /** Made when they are first shown, and kept until the next bake. */
  private readonly textures = new Map<string, Texture>()

  constructor(lift: IUniform<number>, private readonly sharpness: number) {
    const offset = { side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }
    this.lit = changeShader(new MeshStandardMaterial({ roughness: 0.8, metalness: 0, ...offset }), nearer(lift))
    this.bare = changeShader(new MeshBasicMaterial(offset), nearer(lift))
    this.object = new Mesh(new BufferGeometry(), this.lit)
    this.object.visible = this.object.frustumCulled = false
  }

  set(baked: Baked | null): void {
    this.baked = baked
    for (const texture of this.textures.values()) texture.dispose()
    this.textures.clear()
    this.object.geometry.dispose()
    this.object.geometry = new BufferGeometry()
    if (baked) {
      const { positions, normals, tangents, uvs, triangles } = baked.mesh, { geometry } = this.object
      geometry.setAttribute('position', new BufferAttribute(positions, 3))
      geometry.setAttribute('normal', new BufferAttribute(normals, 3))
      geometry.setAttribute('tangent', new BufferAttribute(tangents, 4))
      // The rows of the maps go from the top down.
      geometry.setAttribute('uv', new BufferAttribute(uvs.map((x, i) => (i % 2 ? 1 - x : x)), 2))
      geometry.setIndex(new BufferAttribute(triangles, 1))
    }
    this.dress()
  }

  /** Whether there is something to show for this look. */
  setLook(look: Look): void {
    if (look === this.look) return
    this.look = look
    this.dress()
  }

  /** Whether anything has been baked onto the mesh that is there now. */
  get any(): boolean { return this.baked !== null }

  get shows(): boolean {
    return this.baked !== null && this.look !== 'plain' && (this.look === 'all' || this.baked.maps[this.look] !== undefined)
  }

  private texture(name: string, data: () => Uint8Array, color: boolean): Texture {
    const old = this.textures.get(name)
    if (old) return old
    const { size } = this.baked!, made = new DataTexture(data() as Uint8Array<ArrayBuffer>, size, size, RGBAFormat)
    made.colorSpace = color ? SRGBColorSpace : NoColorSpace
    made.minFilter = LinearMipmapLinearFilter; made.magFilter = LinearFilter
    made.generateMipmaps = true; made.anisotropy = this.sharpness; made.needsUpdate = true
    this.textures.set(name, made)
    return made
  }

  private dress(): void {
    if (!this.shows || !this.baked) return
    const { maps, size } = this.baked, { look, lit, bare } = this
    if (look === 'all') {
      const { occlusion, roughness, metalness } = maps, packed = occlusion || roughness || metalness ? this.texture('packed', () => {
        const out = new Uint8Array(size * size * 4)
        for (let i = 0, o = 0; i < size * size; i++, o += 4) { out[o] = occlusion?.[i] ?? 255; out[o + 1] = roughness?.[i] ?? 204; out[o + 2] = metalness?.[i] ?? 0; out[o + 3] = 255 }
        return out
      }, false) : null
      lit.map = maps.color ? this.texture('color', () => maps.color!, true) : null
      lit.normalMap = maps.normal ? this.texture('normal', () => maps.normal!, false) : null
      lit.emissiveMap = maps.emissive ? this.texture('emissive', () => maps.emissive!, true) : null
      lit.aoMap = occlusion ? packed : null
      lit.roughnessMap = roughness || metalness ? packed : null
      lit.metalnessMap = roughness || metalness ? packed : null
      lit.roughness = roughness || metalness ? 1 : 0.8; lit.metalness = roughness || metalness ? 1 : 0
      lit.color.set(maps.color ? 0xffffff : 0xb8bbbf); lit.emissive.set(maps.emissive ? 0xffffff : 0)
      lit.needsUpdate = true
      this.object.material = lit
      return
    }
    // As the values are: what goes in as sRGB comes out as it was.
    const map = maps[look as MapKind]!, coloured = map.length === size * size * 4
    bare.map = this.texture(`bare-${look}`, () => {
      if (coloured) return map
      const out = new Uint8Array(size * size * 4).fill(255)
      for (let i = 0; i < size * size; i++) out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = map[i]
      return out
    }, true)
    bare.needsUpdate = true
    this.object.material = bare
  }

  dispose(): void {
    this.set(null)
    this.object.geometry.dispose()
    this.lit.dispose()
    this.bare.dispose()
  }
}
