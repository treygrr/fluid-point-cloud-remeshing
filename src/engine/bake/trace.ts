// Bakes some rows of the texture: for every texel the place on the new mesh, from there the place on the original, and
// what is there. A scene is plain data, so that several workers can each do some of the rows.
import { Bvh, type BvhData } from '../source/bvh'
import type { LowMesh } from './low'
import { Brush, type Painted } from './paint'
import type { MapKind } from './types'

export interface BakeScene {
  size: number
  wants: Record<MapKind, boolean>
  /** All in model units: how far from the new mesh the original is looked for, how far something darkens, and how far
   *  over the surface a ray for that starts. */
  reach: number; occlusionReach: number; lift: number
  rays: number
  tree: BvhData
  /** Nine per triangle of the tree: the normals of its corners. */
  cornerNormals: Float32Array
  /** Per triangle of the tree, the one of `painted` that it came from. */
  origin: Uint32Array
  painted: Painted | null
  low: Pick<LowMesh, 'positions' | 'normals' | 'tangents' | 'cage' | 'uvs' | 'triangles' | 'chart'>
}

/** The rows from `from` up to `to`: what each texel got. */
export interface Strip {
  from: number; to: number
  chart: Uint32Array               // the chart that the texel is in, and 1 more; 0 for none
  distance: Float32Array           // model units, outward
  normal: Uint8Array | null; color: Uint8Array | null; emissive: Uint8Array | null       // three per texel
  occlusion: Uint8Array | null; roughness: Uint8Array | null; metalness: Uint8Array | null
  texels: number; missed: number
}

/** Texels take turns with this many sets of rays, 4 x 4 of them: finish.ts mixes each with its neighbours. */
export const TURNS = 4

/** For every turn the directions of its rays, more of them the straighter up: xyz with z the normal. */
function fans(rays: number): Float32Array {
  const out = new Float32Array(TURNS * TURNS * rays * 3), order = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
  for (let turn = 0; turn < TURNS * TURNS; turn++) for (let r = 0; r < rays; r++) {
    const u = (r + (order[turn] + 0.5) / 16) / rays, a = 2 * Math.PI * (r * 0.6180339887 + ((order[turn] * 7) % 16) / 16), s = Math.sqrt(u), o = (turn * rays + r) * 3
    out[o] = s * Math.cos(a); out[o + 1] = s * Math.sin(a); out[o + 2] = Math.sqrt(1 - u)
  }
  return out
}

export class Tracer {
  private readonly tree: Bvh
  private readonly brush: Brush | null
  private readonly fans: Float32Array
  // Where the original was found: the place, its triangle, its distance outward, its two normals.
  private x = 0; private y = 0; private z = 0
  private triangle = -1; private far = 0
  private fx = 0; private fy = 0; private fz = 0
  private nx = 0; private ny = 0; private nz = 0

  constructor(private readonly scene: BakeScene) {
    this.tree = Bvh.from(scene.tree)
    this.brush = scene.painted ? new Brush(scene.painted) : null
    this.fans = fans(scene.rays)
  }

  /** Takes the place that the tree found last. */
  private take(far: number): void {
    const { tree, scene: { cornerNormals: c } } = this, o = tree.tri * 9, v = tree.v, w = tree.w, u = 1 - v - w, s = tree.slot * 3, f = tree.normals!
    this.x = tree.x; this.y = tree.y; this.z = tree.z
    this.triangle = tree.tri; this.far = far
    this.fx = f[s]; this.fy = f[s + 1]; this.fz = f[s + 2]
    const x = u * c[o] + v * c[o + 3] + w * c[o + 6], y = u * c[o + 1] + v * c[o + 4] + w * c[o + 7], z = u * c[o + 2] + v * c[o + 5] + w * c[o + 8]
    const l = Math.sqrt(x * x + y * y + z * z) || 1
    this.nx = x / l; this.ny = y / l; this.nz = z / l
  }

  /** Finds the original from a place on the new mesh, along (dx, dy, dz), which points outward.
   *
   *  Going out, the first thing met is the surface seen from inside when the place is inside of the original: then
   *  that is where the original is. (Where parts of a model lie in one another, the outermost of them.) If it is
   *  something seen from outside, the place is already out in the open, and the original is found going in: what was
   *  met going out is another part of the model across a gap. */
  private find(px: number, py: number, pz: number, dx: number, dy: number, dz: number): boolean {
    const { tree } = this, { reach, lift } = this.scene, f = tree.normals!
    let at = 0, out = -1, across = -1
    for (let step = 0; step < 8 && at < reach; step++) {
      if (!tree.raycast(px + dx * at, py + dy * at, pz + dz * at, dx, dy, dz, reach - at)) break
      const s = tree.slot * 3, leaving = f[s] * dx + f[s + 1] * dy + f[s + 2] * dz > 0, far = at + tree.distance
      if (leaving && across < 0) { this.take(far); out = far } else if (leaving) { this.take(far); across = far; break } else if (out >= 0 || across >= 0) break
      else across = far
      at = far + lift * 0.01
    }
    if (out >= 0) return true
    const other = across >= 0 && this.triangle >= 0 && this.far === across ? across : Infinity
    at = 0
    for (let step = 0; step < 8 && at < Math.min(reach, other); step++) {
      if (!tree.raycast(px - dx * at, py - dy * at, pz - dz * at, -dx, -dy, -dz, Math.min(reach, other) - at)) break
      const s = tree.slot * 3, far = at + tree.distance
      if (f[s] * dx + f[s + 1] * dy + f[s + 2] * dz > 0) { this.take(-far); return true }
      at = far + lift * 0.01
    }
    return other < Infinity
  }

  /** The nearest place of the original, one that faces the same way if there is one. */
  private nearest(px: number, py: number, pz: number, dx: number, dy: number, dz: number): void {
    const { tree } = this
    if (!tree.closestFacing(px, py, pz, dx, dy, dz, 0.3, this.scene.reach * 4)) tree.closest(px, py, pz)
    this.take((tree.x - px) * dx + (tree.y - py) * dy + (tree.z - pz) * dz)
  }

  /** How much of the light from all around gets to the place that was found, 0 to 1. */
  private light(nx: number, ny: number, nz: number, turn: number): number {
    const { tree, fans: f, x, y, z, fx, fy, fz } = this, { rays, occlusionReach, lift } = this.scene
    const s = nz < 0 ? -1 : 1, a = -1 / (s + nz), b = nx * ny * a
    const t0 = 1 + s * nx * nx * a, t1 = s * b, t2 = -s * nx, b0 = b, b1 = s + ny * ny * a, b2 = -ny
    const ox = x + fx * lift, oy = y + fy * lift, oz = z + fz * lift
    let asked = 0, open = 0
    for (let r = 0, o = turn * rays * 3; r < rays; r++, o += 3) {
      const dx = f[o] * t0 + f[o + 1] * b0 + f[o + 2] * nx, dy = f[o] * t1 + f[o + 1] * b1 + f[o + 2] * ny, dz = f[o] * t2 + f[o + 1] * b2 + f[o + 2] * nz
      if (dx * fx + dy * fy + dz * fz <= 0.01) continue           // into the very facet that it starts from
      asked++
      if (!tree.blocked(ox, oy, oz, dx, dy, dz, occlusionReach)) open++
    }
    return asked > 0 ? open / asked : 1
  }

  rows(from: number, to: number): Strip {
    const { scene, brush } = this, { size, wants, low } = scene, { positions: P, normals: N, tangents: T, cage: C, uvs: U, triangles } = low
    const texels = (to - from) * size, bytes = (on: boolean, each: number): Uint8Array | null => on ? new Uint8Array(texels * each) : null
    const strip: Strip = {
      from, to, chart: new Uint32Array(texels), distance: new Float32Array(texels),
      normal: bytes(wants.normal, 3), color: bytes(wants.color, 3), emissive: bytes(wants.emissive, 3),
      occlusion: bytes(wants.occlusion, 1), roughness: bytes(wants.roughness, 1), metalness: bytes(wants.metalness, 1),
      texels: 0, missed: 0,
    }
    const painting = wants.color || wants.emissive || wants.roughness || wants.metalness
    for (let t = 0; t < triangles.length / 3; t++) {
      const a = triangles[t * 3], b = triangles[t * 3 + 1], c = triangles[t * 3 + 2]
      // In texels, y going down.
      const ax = U[a * 2] * size - 0.5, ay = (1 - U[a * 2 + 1]) * size - 0.5, bx = U[b * 2] * size - 0.5, by = (1 - U[b * 2 + 1]) * size - 0.5
      const cx = U[c * 2] * size - 0.5, cy = (1 - U[c * 2 + 1]) * size - 0.5
      const y0 = Math.max(from, Math.ceil(Math.min(ay, by, cy) - 1e-3)), y1 = Math.min(to - 1, Math.floor(Math.max(ay, by, cy) + 1e-3))
      if (y0 > y1) continue
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      if (area === 0) continue
      const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 1e-3)), x1 = Math.min(size - 1, Math.floor(Math.max(ax, bx, cx) + 1e-3))
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const v = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area, w = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area, u = 1 - v - w
        if (!(u >= -1e-5 && v >= -1e-5 && w >= -1e-5)) continue
        const i = (y - from) * size + x
        if (strip.chart[i] !== 0) continue                    // on the side of two triangles: the first has it
        strip.chart[i] = low.chart[t] + 1
        strip.texels++
        const mix = (from: Float32Array, each: number, k: number): number => u * from[a * each + k] + v * from[b * each + k] + w * from[c * each + k]
        const px = mix(P, 3, 0), py = mix(P, 3, 1), pz = mix(P, 3, 2)
        let dx = mix(C, 3, 0), dy = mix(C, 3, 1), dz = mix(C, 3, 2), l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
        dx /= l; dy /= l; dz /= l
        this.triangle = -1
        if (!this.find(px, py, pz, dx, dy, dz)) { this.nearest(px, py, pz, dx, dy, dz); strip.missed++ }
        strip.distance[i] = this.far
        if (brush) brush.at(scene.origin[this.triangle], this.x, this.y, this.z)
        if (strip.normal) {
          let { nx, ny, nz } = this
          if (brush) { brush.normal(nx, ny, nz); nx = brush.nx; ny = brush.ny; nz = brush.nz }
          // As a renderer takes it apart again: the normal and the tangent mixed between the corners.
          let Nx = mix(N, 3, 0), Ny = mix(N, 3, 1), Nz = mix(N, 3, 2), Tx = mix(T, 4, 0), Ty = mix(T, 4, 1), Tz = mix(T, 4, 2)
          l = Math.sqrt(Nx * Nx + Ny * Ny + Nz * Nz) || 1; Nx /= l; Ny /= l; Nz /= l
          l = Math.sqrt(Tx * Tx + Ty * Ty + Tz * Tz) || 1; Tx /= l; Ty /= l; Tz /= l
          const Bx = Ny * Tz - Nz * Ty, By = Nz * Tx - Nx * Tz, Bz = Nx * Ty - Ny * Tx
          const e = Nx * Tx + Ny * Ty + Nz * Tz, k = 1 / Math.max(1e-6, 1 - e * e), n = nx * Nx + ny * Ny + nz * Nz, m = nx * Tx + ny * Ty + nz * Tz
          const tx = (m - e * n) * k, ty = (nx * Bx + ny * By + nz * Bz) * k, tz = Math.max(0.02, (n - e * m) * k)
          l = Math.sqrt(tx * tx + ty * ty + tz * tz)
          strip.normal[i * 3] = Math.round((tx / l) * 127.5 + 127.5); strip.normal[i * 3 + 1] = Math.round((ty / l) * 127.5 + 127.5); strip.normal[i * 3 + 2] = Math.round((tz / l) * 127.5 + 127.5)
        }
        if (strip.occlusion) strip.occlusion[i] = Math.round(255 * this.light(this.nx, this.ny, this.nz, (y % TURNS) * TURNS + (x % TURNS)))
        if (painting && brush) {
          brush.paint()
          if (strip.color) for (let k = 0; k < 3; k++) strip.color[i * 3 + k] = Math.round(brush.color[k])
          if (strip.emissive) for (let k = 0; k < 3; k++) strip.emissive[i * 3 + k] = Math.round(brush.emissive[k])
          if (strip.roughness) strip.roughness[i] = Math.round(brush.roughness)
          if (strip.metalness) strip.metalness[i] = Math.round(brush.metalness)
        }
      }
    }
    return strip
  }
}
