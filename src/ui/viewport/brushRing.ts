// The ring of the brush: the line on the surface that is one radius away from the place under the pointer. A brush
// is a ball, so over a sharp edge the ring goes round the edge onto the next face, as the paint does.
import type { Vec3 } from '../../engine/types'

/** Writes the place of the surface nearest to `from` into `to`; false when none is near enough to count. */
export type Closest = (from: Vec3, to: Vec3) => boolean

/** A ring point that is at least this part of the radius away from the middle is where it belongs. */
const NEAR_ENOUGH = 0.97
/** How far a point is turned out of the plane to get round an edge: in steps up to a quarter turn. */
const BENDS = [0.2, 0.4, 0.6, 0.8, 1].map(part => (part * Math.PI) / 2)

/** `count` + 1 points, xyz each, around `point` at `radius` in the plane that `normal` stands on. The last point is
 *  the first again, so that they are a closed line. */
export function ringPoints(point: Vec3, normal: Vec3, radius: number, count = 64): Float32Array {
  const [nx, ny, nz] = unit(normal), [ux, uy, uz] = tangentOf([nx, ny, nz])
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
  const ring = new Float32Array((count + 1) * 3)
  for (let i = 0; i <= count; i++) {
    const angle = ((i % count) / count) * Math.PI * 2, c = Math.cos(angle) * radius, s = Math.sin(angle) * radius
    ring[i * 3] = point[0] + c * ux + s * vx
    ring[i * 3 + 1] = point[1] + c * uy + s * vy
    ring[i * 3 + 2] = point[2] + c * uz + s * vz
  }
  return ring
}

/** The ring of ringPoints laid on the surface: every point goes to the place of the surface nearest to it. Where
 *  that is nearer to the middle than the radius, because the surface turns away there, the point is turned out of
 *  the plane, down and then up, until the surface under it is one radius from the middle. A point with no surface
 *  near it stays in the plane. */
export function ringOnSurface(point: Vec3, normal: Vec3, radius: number, closest: Closest, count = 64): Float32Array {
  const ring = ringPoints(point, normal, radius, count), n = unit(normal)
  const from: Vec3 = [0, 0, 0], found: Vec3 = [0, 0, 0], best: Vec3 = [0, 0, 0]
  const away = (p: Vec3): number => Math.hypot(p[0] - point[0], p[1] - point[1], p[2] - point[2])
  /** Looks under `from`; keeps what it finds if that is nearer to one radius away than the best so far. */
  const tryFrom = (): void => {
    if (closest(from, found) && Math.abs(away(found) - radius) < Math.abs(away(best) - radius)) {
      best[0] = found[0]; best[1] = found[1]; best[2] = found[2]
    }
  }
  for (let i = 0; i < count; i++) {
    const o = i * 3, ux = (ring[o] - point[0]) / radius, uy = (ring[o + 1] - point[1]) / radius
    const uz = (ring[o + 2] - point[2]) / radius
    from[0] = ring[o]; from[1] = ring[o + 1]; from[2] = ring[o + 2]
    if (!closest(from, best)) continue
    for (const side of [-1, 1]) {
      for (const bend of BENDS) {
        if (away(best) >= radius * NEAR_ENOUGH) break
        const c = Math.cos(bend) * radius, s = Math.sin(bend) * radius * side
        from[0] = point[0] + c * ux + s * n[0]; from[1] = point[1] + c * uy + s * n[1]; from[2] = point[2] + c * uz + s * n[2]
        tryFrom()
      }
    }
    // From the same direction, one radius out: twice brings a point that was turned too little or too far home.
    for (let again = 0; again < 2 && Math.abs(away(best) - radius) > radius * 0.005; again++) {
      const length = away(best)
      if (length === 0) break
      for (let k = 0; k < 3; k++) from[k] = point[k] + ((best[k] - point[k]) / length) * radius
      tryFrom()
    }
    ring[o] = best[0]; ring[o + 1] = best[1]; ring[o + 2] = best[2]
  }
  ring.copyWithin(count * 3, 0, 3)                 // closed: the last point is the first
  return ring
}

function unit(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}

/** A unit direction at a right angle to the unit vector `n`: from the world axis that `n` leans on least. */
function tangentOf(n: Vec3): Vec3 {
  const least = Math.abs(n[0]) <= Math.abs(n[1]) && Math.abs(n[0]) <= Math.abs(n[2]) ? 0 : Math.abs(n[1]) <= Math.abs(n[2]) ? 1 : 2
  const t: Vec3 = [0, 0, 0]
  t[least] = 1
  const along = n[least]
  return unit([t[0] - along * n[0], t[1] - along * n[1], t[2] - along * n[2]])
}
