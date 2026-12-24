// Surface tension (docs/DESIGN.md): every point of the cloud is a sphere that holds a square. The square lies in the
// surface under the sphere, and its four corners are the anchors of the sphere. On each side of its square a sphere is
// connected to another one, and surface tension pulls it to where those four want it, a side from each. On the hard
// lines of the model the film is held, as a wet film is held on a sharp rim.
//
// What is connected to what is said by the plan (plan.ts) and never changes; how the spheres come into the film is in
// bonds.ts.
import { SurfaceHit } from '../source'
import { K, type Cloud, type RunContext } from './contract'

/** The constants of surface tension. */
export const T = {
  STEP: 0.5,             // the part of the way that a sphere goes in a round
  MOVE_CAP: 0.5,         // of a side: the furthest that a sphere goes in a round
  HELD: 2,               // the line that a side is held on pulls this many times as hard as a sphere: it is half as far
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

/** One round of surface tension on sphere i: it goes `step` of the way to where what is on its sides wants it, and its
 *  square turns so that its sides look that way. Returns how far it went, in sides. */
function pull(ctx: RunContext, cloud: Cloud, fluid: Fluid, i: number, step: number): number {
  const { positions: p, normals: n, axes, sizes } = cloud, { link, hard, knot, held } = fluid
  const o = i * 3, hi = sizes[i], px = p[o], py = p[o + 1], pz = p[o + 2]
  const nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
  // a, b: where it is wanted, along both of its axes; c, d: which way its first side is wanted to look.
  let a = 0, b = 0, w = 0, c = 0, d = 0
  for (let s = 0; s < 4; s++) {
    const j = link[i * 4 + s]
    let dx = 0, dy = 0, dz = 0, rest = 0, weight = 1
    const k0 = hard[i * 4 + s] ? knot[i * 4 + ((s + 3) & 3)] * 3 : -1, k1 = k0 >= 0 ? knot[i * 4 + s] * 3 : -1
    if (k0 >= 0 && held[k0] === held[k0] && held[k1] === held[k1]) {
      // Held on a line: it wants to be half a side from the middle of that side.
      dx = (held[k0] + held[k1]) / 2 - px; dy = (held[k0 + 1] + held[k1 + 1]) / 2 - py; dz = (held[k0 + 2] + held[k1 + 2]) / 2 - pz
      rest = hi / 2; weight = T.HELD
    } else if (j >= 0) {
      const q = j * 3
      dx = p[q] - px; dy = p[q + 1] - py; dz = p[q + 2] - pz
      rest = (hi + sizes[j]) / 2
    } else continue
    const da = dx * ux + dy * uy + dz * uz, db = dx * vx + dy * vy + dz * vz, l = Math.sqrt(da * da + db * db) || 1
    a += weight * (s === 0 ? da - rest : s === 2 ? da + rest : da)
    b += weight * (s === 1 ? db - rest : s === 3 ? db + rest : db)
    w += weight
    // Side s looks a quarter turn s times over from the first one.
    if (s === 0) { c += da / l; d += db / l } else if (s === 1) { c += db / l; d -= da / l } else if (s === 2) { c -= da / l; d -= db / l } else { c -= db / l; d += da / l }
  }
  if (!(w > 0)) return 0
  let ma = (step * a) / w, mb = (step * b) / w
  const length = Math.sqrt(ma * ma + mb * mb), cap = T.MOVE_CAP * hi
  if (length > cap) { ma *= cap / length; mb *= cap / length }
  if (length > 0 && !moveSphere(ctx, cloud, i, px + ma * ux + mb * vx, py + ma * uy + mb * vy, pz + ma * uz + mb * vz)) return 0
  if (c * c + d * d > 1e-6) turn(cloud, i, c * ux + d * vx, c * uy + d * vy, c * uz + d * vz)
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

/** Where the knots are: each between the spheres that share it, on the surface; or where it is held. */
export function filmOf(ctx: RunContext, cloud: Cloud, fluid: Fluid): Film {
  const { count, positions: p, normals: n, axes, sizes } = cloud, { knot, knots, link, held } = fluid
  const points = new Float32Array(knots * 3), normals = new Float32Array(knots * 3), on = new Uint8Array(knots)
  const sum = new Float64Array(knots * 3), lean = new Float64Array(knots * 3), n0 = new Uint16Array(knots), open = new Uint8Array(knots)
  for (let a = 0; a < count * 4; a++) if (link[a] < 0) { open[knot[a]] = 1; open[knot[(a & ~3) | ((a + 3) & 3)]] = 1 }
  for (let a = 0; a < count * 4; a++) {
    const k = knot[a] * 3, i = a >> 2, o = i * 3, c = a & 3
    // Where squares meet all around a corner, it is in the middle of their spheres. Where they do not, each square
    // says where its corner is.
    let ca = 0, cb = 0
    if (open[knot[a]]) { ca = (c === 0 || c === 3 ? 0.5 : -0.5) * sizes[i]; cb = (c < 2 ? 0.5 : -0.5) * sizes[i] }
    const ux = axes[o], uy = axes[o + 1], uz = axes[o + 2], nx = n[o], ny = n[o + 1], nz = n[o + 2]
    sum[k] += p[o] + ca * ux + cb * (ny * uz - nz * uy)
    sum[k + 1] += p[o + 1] + ca * uy + cb * (nz * ux - nx * uz)
    sum[k + 2] += p[o + 2] + ca * uz + cb * (nx * uy - ny * ux)
    lean[k] += nx; lean[k + 1] += ny; lean[k + 2] += nz
    n0[knot[a]]++
  }
  for (let k = 0; k < knots; k++) {
    const o = k * 3, m = n0[k] || 1, l = Math.hypot(lean[o], lean[o + 1], lean[o + 2]) || 1
    let x = sum[o] / m, y = sum[o + 1] / m, z = sum[o + 2] / m, nx = lean[o] / l, ny = lean[o + 1] / l, nz = lean[o + 2] / l
    if (held[o] === held[o]) { x = held[o]; y = held[o + 1]; z = held[o + 2]; on[k] = 1 }
    else if (ctx.field.closestFacing(x, y, z, nx, ny, nz, hit, FACING)) { x = hit.x; y = hit.y; z = hit.z; nx = hit.nx; ny = hit.ny; nz = hit.nz }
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
