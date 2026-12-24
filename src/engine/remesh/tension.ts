// Surface tension (docs/DESIGN.md): every point of the cloud is a sphere that holds a square. The square lies in the
// surface under the sphere, and its four corners are the anchors of the sphere. On each side of its square a sphere is
// connected to another one, and surface tension holds it to where those four want it, as far from each as the film was
// made. On the hard lines of the model the film is held, as a wet film is held on a sharp rim.
//
// What is connected to what is said by the plan (plan.ts) and never changes; how the spheres come into the film is in
// bonds.ts.
import { SurfaceHit } from '../source'
import { K, type Cloud, type RunContext } from './contract'

/** The constants of surface tension. */
export const T = {
  STEP: 0.5,             // the part of the way that a sphere goes in a round
  MOVE_CAP: 0.5,         // of a side: the furthest that a sphere goes in a round
  ASIDE: 0.25,           // of a side: a knot goes this much further for a surface that faces the way its spheres do
  STILL: 1e-4,           // of a side: a sphere that would go less far than this is at rest
} as const

/** Fluid.link of a side that nothing is connected to, and of one where the model ends. */
export const FREE = -1
export const EDGE = -2

/** A sphere comes back to the surface on the side that it is on: a thin wall does not let it through. */
const FACING = { minDot: K.COMPATIBLE }
const hit = new SurfaceHit()

/** Moves sphere i to the place on the surface nearest to (x, y, z), on the side that it is on; its square is laid into
 *  the surface there, turned as it was. False, and nothing moved, if there is no such place. */
export function moveSphere(ctx: RunContext, cloud: Cloud, i: number, x: number, y: number, z: number): boolean {
  const o = i * 3, p = cloud.positions, n = cloud.normals, a = cloud.axes
  if (!ctx.field.closestFacing(x, y, z, n[o], n[o + 1], n[o + 2], hit, FACING)) return false
  p[o] = hit.x; p[o + 1] = hit.y; p[o + 2] = hit.z
  n[o] = hit.nx; n[o + 1] = hit.ny; n[o + 2] = hit.nz
  cloud.triangles[i] = hit.triangle
  turn(cloud, i, a[o], a[o + 1], a[o + 2])
  return true
}

/** Turns the square of sphere i so that its first side looks the way of (x, y, z), as far as that lies in it. */
function turn(cloud: Cloud, i: number, x: number, y: number, z: number): void {
  const o = i * 3, n = cloud.normals, a = cloud.axes, up = x * n[o] + y * n[o + 1] + z * n[o + 2]
  x -= up * n[o]; y -= up * n[o + 1]; z -= up * n[o + 2]
  const l = Math.sqrt(x * x + y * y + z * z)
  if (l > 1e-6) { a[o] = x / l; a[o + 1] = y / l; a[o + 2] = z / l; return }
  // It stands on the square: any side will do.
  const k = Math.abs(n[o]) <= Math.abs(n[o + 1]) && Math.abs(n[o]) <= Math.abs(n[o + 2]) ? 0 : Math.abs(n[o + 1]) <= Math.abs(n[o + 2]) ? 1 : 2
  const q = [0, 0, 0]
  q[k] = 1
  const f = n[o + k], m = Math.sqrt(1 - f * f)
  a[o] = (q[0] - f * n[o]) / m; a[o + 1] = (q[1] - f * n[o + 1]) / m; a[o + 2] = (q[2] - f * n[o + 2]) / m
}

/** What the simulation keeps beside the cloud. */
export class Fluid {
  /** Per sphere: 0 once it is in the film; -1 for a sphere that is still loose, where its vertex is. */
  age: Int32Array
  loose: number
  /** Four per sphere, one per side of its square (along its axis, along normal x axis, and against the two): the
   *  sphere that the side is connected to, FREE, or EDGE where the model ends there. */
  link: Int32Array
  /** Four per sphere: which side of that sphere it is connected to. */
  back: Uint8Array
  /** Four per sphere: 1 for a side that lies on a hard line of the model, or at its end. */
  hard: Uint8Array
  /** Four per sphere, one per corner of its square, the one between side k and side k + 1: the knot that the anchor
   *  there is tied into. Spheres that are connected around a corner share a knot. */
  knot: Int32Array
  knots = 0
  /** What every sphere is at rest with, in the frame of its own square (along its axis, along normal x axis, along its
   *  normal): two numbers per side for where the sphere there is, or the middle of the side that is held on a line, and
   *  three per corner for where its anchor is. */
  rest: Float32Array = new Float32Array(0)
  anchor: Float32Array = new Float32Array(0)
  /** xyz per knot: where it is held, on a hard line; NaN for one that is free. */
  held: Float64Array = new Float64Array(0)
  /** Spheres that were made for a place that no loose sphere was near, and spheres that no place was left for. */
  added = 0
  dropped = 0
  constructor(count: number) {
    this.age = new Int32Array(count).fill(-1)
    this.link = new Int32Array(count * 4).fill(FREE)
    this.back = new Uint8Array(count * 4)
    this.hard = new Uint8Array(count * 4)
    this.knot = new Int32Array(count * 4).fill(-1)
    this.loose = count
  }
}

/** Where what is on side s of sphere i lies, from the middle of the sphere: the next sphere, or the middle of the side
 *  where that is held on a line. False if there is nothing. */
let dx = 0, dy = 0, dz = 0
function beside(cloud: Cloud, fluid: Fluid, i: number, s: number): boolean {
  const { positions: p } = cloud, { link, hard, knot, held } = fluid, o = i * 3
  if (hard[i * 4 + s]) {
    const a = knot[i * 4 + ((s + 3) & 3)] * 3, b = knot[i * 4 + s] * 3
    if (held[a] === held[a] && held[b] === held[b]) {
      dx = (held[a] + held[b]) / 2 - p[o]; dy = (held[a + 1] + held[b + 1]) / 2 - p[o + 1]; dz = (held[a + 2] + held[b + 2]) / 2 - p[o + 2]
      return true
    }
  }
  const j = link[i * 4 + s] * 3
  if (j < 0) return false
  dx = p[j] - p[o]; dy = p[j + 1] - p[o + 1]; dz = p[j + 2] - p[o + 2]
  return true
}

/** The film is at rest as it is: every sphere takes note of what is around it and of where its anchors are, `points`
 *  being the knots. From here on surface tension brings back what is moved out of this shape. */
export function setRest(cloud: Cloud, fluid: Fluid, points: ArrayLike<number>): void {
  const { count, positions: p, normals: n, axes } = cloud, { knot } = fluid
  const rest = fluid.rest = new Float32Array(count * 8), anchor = fluid.anchor = new Float32Array(count * 12)
  for (let i = 0; i < count; i++) {
    const o = i * 3, nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    for (let s = 0; s < 4; s++) {
      if (beside(cloud, fluid, i, s)) { rest[i * 8 + s * 2] = dx * ux + dy * uy + dz * uz; rest[i * 8 + s * 2 + 1] = dx * vx + dy * vy + dz * vz }
      const k = knot[i * 4 + s] * 3, x = points[k] - p[o], y = points[k + 1] - p[o + 1], z = points[k + 2] - p[o + 2], a = i * 12 + s * 3
      anchor[a] = x * ux + y * uy + z * uz; anchor[a + 1] = x * vx + y * vy + z * vz; anchor[a + 2] = x * nx + y * ny + z * nz
    }
  }
}

/** One round of surface tension on sphere i: it goes `step` of the way to where what is on its sides wants it, and its
 *  square turns with them. Returns how far it went, in sides. */
function pull(ctx: RunContext, cloud: Cloud, fluid: Fluid, i: number, step: number): number {
  const { positions: p, normals: n, axes, sizes } = cloud, { rest } = fluid
  const o = i * 3, hi = sizes[i], px = p[o], py = p[o + 1], pz = p[o + 2]
  const nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
  // a, b: where it is wanted, along both of its axes; c, d: how its square is wanted to turn.
  let a = 0, b = 0, w = 0, c = 0, d = 0
  for (let s = 0; s < 4; s++) {
    if (!beside(cloud, fluid, i, s)) continue
    const ra = rest[i * 8 + s * 2], rb = rest[i * 8 + s * 2 + 1]
    const da = dx * ux + dy * uy + dz * uz, db = dx * vx + dy * vy + dz * vz
    a += da - ra; b += db - rb; w++
    c += ra * da + rb * db; d += ra * db - rb * da
  }
  if (w === 0) return 0
  let ma = (step * a) / w, mb = (step * b) / w
  const length = Math.sqrt(ma * ma + mb * mb), cap = T.MOVE_CAP * hi
  if (length < T.STILL * hi) return 0
  if (length > cap) { ma *= cap / length; mb *= cap / length }
  if (!moveSphere(ctx, cloud, i, px + ma * ux + mb * vx, py + ma * uy + mb * vy, pz + ma * uz + mb * vz)) return 0
  if (c * c + d * d > 0) turn(cloud, i, c * ux + d * vx, c * uy + d * vy, c * uz + d * vz)
  return Math.hypot(p[o] - px, p[o + 1] - py, p[o + 2] - pz) / hi
}

/** One round of surface tension on the spheres of the film that are marked in `awake`, or on all of them. Returns
 *  the furthest that one moved, in sides of its square. */
export function tension(ctx: RunContext, cloud: Cloud, fluid: Fluid, awake: Uint8Array | null = null, step: number = T.STEP): number {
  const { count } = cloud, { age } = fluid
  let furthest = 0
  for (let i = 0; i < count; i++) {
    if (age[i] < 0 || (awake && !awake[i])) continue
    const moved = pull(ctx, cloud, fluid, i, step)
    if (moved > furthest) furthest = moved
  }
  cloud.round++
  return furthest
}

/** The film as it is: its knots, which are the corners of its squares and the anchors of its spheres. */
export interface Film {
  knots: number
  points: Float32Array                  // xyz per knot: on the surface of the model, or on the line that it is held on
  normals: Float32Array                 // xyz per knot
  held: Uint8Array                      // per knot: 1 = on a hard line, or at the end of the model
  anchors: Float32Array                 // 12 per sphere: the same places, for the four corners of every square.
                                        // Counter-clockwise seen from outside, from the corner along both axes
}

/** Where the knots are: each in the middle of the anchors that are tied into it, on the surface; or where it is held. */
export function filmOf(ctx: RunContext, cloud: Cloud, fluid: Fluid): Film {
  const { count, positions: p, normals: n, axes } = cloud, { knot, knots, held, anchor } = fluid
  const points = new Float32Array(knots * 3), normals = new Float32Array(knots * 3), on = new Uint8Array(knots)
  const sum = new Float64Array(knots * 3), lean = new Float64Array(knots * 3), tied = new Uint16Array(knots)
  const wide = new Float64Array(knots), near = { minDot: K.COMPATIBLE, reach: 0 }
  for (let e = 0; e < count * 4; e++) {
    const k = knot[e] * 3, o = (e >> 2) * 3, a = anchor[e * 3], b = anchor[e * 3 + 1], c = anchor[e * 3 + 2]
    const ux = axes[o], uy = axes[o + 1], uz = axes[o + 2], nx = n[o], ny = n[o + 1], nz = n[o + 2]
    sum[k] += p[o] + a * ux + b * (ny * uz - nz * uy) + c * nx
    sum[k + 1] += p[o + 1] + a * uy + b * (nz * ux - nx * uz) + c * ny
    sum[k + 2] += p[o + 2] + a * uz + b * (nx * uy - ny * ux) + c * nz
    lean[k] += nx; lean[k + 1] += ny; lean[k + 2] += nz
    tied[knot[e]]++; wide[knot[e]] += cloud.sizes[e >> 2]
  }
  for (let k = 0; k < knots; k++) {
    const o = k * 3, m = tied[k] || 1, l = Math.hypot(lean[o], lean[o + 1], lean[o + 2]) || 1
    let x = sum[o] / m, y = sum[o + 1] / m, z = sum[o + 2] / m, nx = lean[o] / l, ny = lean[o + 1] / l, nz = lean[o + 2] / l
    if (held[o] === held[o]) { x = held[o]; y = held[o + 1]; z = held[o + 2]; on[k] = 1 }
    else {
      // On the side that its spheres are on, if that is near; on a crease or a thin edge the nearest surface may face
      // another way, and is still the right one.
      near.reach = T.ASIDE * (wide[k] / m)
      if (!ctx.field.closestFacing(x, y, z, nx, ny, nz, hit, near)) ctx.field.closest(x, y, z, hit)
      x = hit.x; y = hit.y; z = hit.z; nx = hit.nx; ny = hit.ny; nz = hit.nz
    }
    points[o] = x; points[o + 1] = y; points[o + 2] = z
    normals[o] = nx; normals[o + 1] = ny; normals[o + 2] = nz
  }
  const anchors = new Float32Array(count * 12)
  for (let a = 0; a < count * 4; a++) for (let q = 0; q < 3; q++) anchors[a * 3 + q] = points[knot[a] * 3 + q]
  return { knots, points, normals, held: on, anchors }
}

/** What the spheres are connected to. */
export interface Links {
  /** Two spheres per connection: a side of the square of one is a side of the square of the other. */
  pairs: Uint32Array
  /** Per sphere: how many of its four sides have nothing on them, neither a sphere nor an end of the model. */
  open: Uint8Array
  /** How many spheres have no such side. */
  whole: number
}

/** The connections of the film, as they are kept. */
export function linksOf(cloud: Cloud, fluid: Fluid): Links {
  const { count } = cloud, { link } = fluid, open = new Uint8Array(count), pairs: number[] = []
  let whole = 0
  for (let i = 0; i < count; i++) {
    for (let s = 0; s < 4; s++) {
      const j = link[i * 4 + s]
      if (j === FREE) open[i]++
      else if (j > i) pairs.push(i, j)
    }
    if (open[i] === 0) whole++
  }
  return { pairs: Uint32Array.from(pairs), open, whole }
}
