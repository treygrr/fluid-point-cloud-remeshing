// The brushes: moving the spheres of a film at rest by hand.
//
// Move takes hold of the spheres under the brush when a stroke begins, the nearer to its middle the firmer, and
// slides them along the surface as the brush goes. Relax lets surface tension act on the spheres under the brush, and
// on no others: their squares come to meet corner to corner again.
import type { Vec3 } from '../types'
import { type Cloud, type RunContext } from './contract'
import { G, tension } from './bonds'
import { moveSphere, type Fluid, type Holds } from './tension'

export const B = {
  RELAX_ROUNDS: 2,       // rounds of surface tension per event of a Relax stroke
  FOLLOW_ROUNDS: 1,      // rounds per event of a Move stroke, on the spheres around those that it holds firmly
  SETTLE_ROUNDS: 6,      // and when the stroke ends
  FIRM: 0.5,             // a sphere held at least this firmly stays where the brush put it
  AROUND: 2,             // of the radius of the brush: the film this near follows a Move stroke
  UNDO_MOST: 30,         // strokes that can be taken back
  UNDO_ROWS: 6_000_000,  // and no more of them than hold this many spheres together
} as const

/** The spheres that a Move stroke holds, and how firmly: 1 in the middle of the brush, 0 on its rim. */
export interface Grab { rows: Uint32Array; weights: Float32Array }

/** each(row, share) for the spheres under the brush: within `radius` of `point`, on the side that `normal` faces.
 *  share is 0 in the middle and 1 on the rim. */
function under(cloud: Cloud, point: Vec3, normal: Vec3, radius: number, each: (row: number, share: number) => void): void {
  const { count, positions: p, normals: n } = cloud, far = radius * radius
  for (let i = 0; i < count; i++) {
    const o = i * 3, dx = p[o] - point[0], dy = p[o + 1] - point[1], dz = p[o + 2] - point[2]
    const r2 = dx * dx + dy * dy + dz * dz
    // Not the far side of a thin part: a lace, or the wall of a shoe.
    if (r2 < far && n[o] * normal[0] + n[o + 1] * normal[1] + n[o + 2] * normal[2] > 0) each(i, r2 / far)
  }
}

export function grab(cloud: Cloud, point: Vec3, normal: Vec3, radius: number): Grab {
  const rows: number[] = [], weights: number[] = []
  under(cloud, point, normal, radius, (row, share) => {
    rows.push(row)
    weights.push((1 - share) * (1 - share))
  })
  return { rows: Uint32Array.from(rows), weights: Float32Array.from(weights) }
}

/** Slides the held spheres by `delta`, each by its weight, and puts them back on the surface. A sphere goes on from
 *  where it is, so a stroke follows the surface around a bend. */
export function drag(ctx: RunContext, cloud: Cloud, held: Grab, delta: Vec3, strength: number): void {
  const p = cloud.positions
  for (let k = 0; k < held.rows.length; k++) {
    const i = held.rows[k], o = i * 3, w = held.weights[k] * strength
    if (w > 0) moveSphere(ctx, cloud, i, p[o] + w * delta[0], p[o + 1] + w * delta[1], p[o + 2] + w * delta[2])
  }
}

/** Surface tension on the spheres under the brush only. */
export function relax(
  ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid, point: Vec3, normal: Vec3, radius: number, strength: number,
): void {
  const awake = new Uint8Array(cloud.count)
  under(cloud, point, normal, radius, row => { awake[row] = 1 })
  settle(ctx, cloud, holds, fluid, awake, B.RELAX_ROUNDS, G.STEP * strength)
}

/** One pass of Relax over the whole film: what the Relax brush does at its whole strength, on every sphere at once.
 *  Returns the furthest that a sphere moved, in sides of its square. */
export function relaxPass(ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid): number {
  let furthest = 0
  for (let round = 0; round < B.RELAX_ROUNDS; round++) furthest = Math.max(furthest, tension(ctx, cloud, holds, fluid))
  return furthest
}

/** The film around a Move stroke follows it: surface tension on the spheres near the brush that the stroke does not
 *  hold firmly. Those it holds firmly stay where the brush put them, and the others set against them. */
export function follow(
  ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid, held: Grab, point: Vec3, normal: Vec3, radius: number,
  rounds: number,
): void {
  if (rounds < 1) return
  const { count } = cloud, awake = new Uint8Array(count)
  under(cloud, point, normal, B.AROUND * radius, row => { awake[row] = 1 })
  for (let k = 0; k < held.rows.length; k++) if (held.weights[k] >= B.FIRM) awake[held.rows[k]] = 0
  settle(ctx, cloud, holds, fluid, awake, rounds, G.STEP)
}

/** Rounds of surface tension on the spheres marked awake, and on no others. */
function settle(ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid, awake: Uint8Array, rounds: number, step: number): void {
  for (let round = 0; round < rounds; round++) tension(ctx, cloud, holds, fluid, awake, step)
}

/** The cloud as a stroke found it: what a stroke can change. */
export interface Saved { positions: Float32Array; normals: Float32Array; sizes: Float32Array; axes: Float32Array; triangles: Int32Array }

export function save(cloud: Cloud): Saved {
  const n = cloud.count
  return {
    positions: cloud.positions.slice(0, n * 3), normals: cloud.normals.slice(0, n * 3), sizes: cloud.sizes.slice(0, n),
    axes: cloud.axes.slice(0, n * 3), triangles: cloud.triangles.slice(0, n),
  }
}

export function restore(cloud: Cloud, saved: Saved): void {
  cloud.positions.set(saved.positions); cloud.normals.set(saved.normals); cloud.sizes.set(saved.sizes)
  cloud.axes.set(saved.axes); cloud.triangles.set(saved.triangles)
}

/** Puts `saved` on a stack of strokes, and lets go of the oldest when there are too many. */
export function keep(stack: Saved[], saved: Saved): void {
  stack.push(saved)
  const most = Math.max(1, Math.min(B.UNDO_MOST, Math.floor(B.UNDO_ROWS / Math.max(1, saved.sizes.length))))
  while (stack.length > most) stack.shift()
}
