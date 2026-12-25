// Which sphere of the fluid a ray meets first. The spheres are asked themselves, so the brush is where the bubbles
// are seen, and a model of millions of triangles costs nothing here.
import type { Snapshot, Vec3 } from '../../engine/types'

export interface Pick {
  row: number
  point: Vec3                // where the ray enters the sphere, put into the plane of its square
  normal: Vec3               // the normal of the sphere
}

/** A sphere whose normal leans further along the ray than this is seen from behind, and is not picked. */
const FROM_BEHIND = 0.15
/** In a gap between spheres, where a brush has drawn them apart, the nearest is picked: so many of its sides away at most. */
const GAP = 1

/** The origin and the direction of the ray; the direction has length 1. Null if it meets no sphere from the front,
 *  nor passes close to one. */
export function pickSphere(
  fluid: Snapshot, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number,
): Pick | null {
  const { points: p, normals: n, sizes } = fluid, count = sizes.length
  let best = -1, least = Infinity, beside = -1, closest = Infinity
  for (let i = 0; i < count; i++) {
    const o = i * 3, cx = p[o] - ox, cy = p[o + 1] - oy, cz = p[o + 2] - oz
    const along = cx * dx + cy * dy + cz * dz
    if (along <= 0) continue
    // The sphere goes through the corners of its square.
    const r2 = (sizes[i] * sizes[i]) / 2, off = cx * cx + cy * cy + cz * cz - along * along
    if (n[o] * dx + n[o + 1] * dy + n[o + 2] * dz > FROM_BEHIND) continue
    if (off > r2) {
      const far = Math.sqrt(off) - Math.sqrt(r2)
      // Of those about as close, the one in front.
      if (best < 0 && far < GAP * sizes[i] && far + along < closest) { closest = far + along; beside = i }
      continue
    }
    const t = along - Math.sqrt(r2 - off)
    if (t > 0 && t < least) { least = t; best = i }
  }
  if (best < 0) {
    if (beside < 0) return null
    best = beside
    least = (p[best * 3] - ox) * dx + (p[best * 3 + 1] - oy) * dy + (p[best * 3 + 2] - oz) * dz
  }
  const o = best * 3, nx = n[o], ny = n[o + 1], nz = n[o + 2]
  let x = ox + least * dx, y = oy + least * dy, z = oz + least * dz
  const up = (x - p[o]) * nx + (y - p[o + 1]) * ny + (z - p[o + 2]) * nz
  x -= up * nx; y -= up * ny; z -= up * nz
  return { row: best, point: [x, y, z], normal: [nx, ny, nz] }
}
