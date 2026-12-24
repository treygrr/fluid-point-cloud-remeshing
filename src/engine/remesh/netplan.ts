// The plan for a model that no lattice can be laid over (docs/DESIGN.md, section 2.2). A lattice meets itself again at
// every handle and every hole of a model, and has to fit there. A web of strands has thousands of those, often closer
// together than a square is long: there is nothing to fit, and the table of what each costs would not fit into memory.
//
// So the squares are taken from the surface itself: vertices spread evenly over the model are joined into quads
// (join.ts), which works for any surface, and every quad is a place. What lies on its sides is the quad beyond each
// edge. The film then grows into these places, sets and is relaxed as it is with a lattice.
import { SurfaceHit } from '../source'
import { Cloud, type RunContext } from './contract'
import { join } from './join'
import type { Places } from './places'
import { seed } from './seed'

export const NET = {
  TRIES: 5,              // how many times the number of vertices is put right
  NEAR: 0.03,            // the share by which the quads may be more or fewer than were asked for
} as const

/** Yields the name of its stage before every step that takes long. */
export function* netPlaces(ctx: RunContext, stage: string, log: ((text: string) => void) | null = null): Generator<string, Places> {
  const asked = ctx.targetCount
  let best: Uint32Array = new Uint32Array(0), points: Float32Array = new Float32Array(0), off = Infinity, vertices = asked
  for (let tries = 0; tries < NET.TRIES; tries++) {
    const cloud = new Cloud()
    seed({ ...ctx, targetCount: vertices }, cloud)
    const steps = join(ctx, cloud, new Uint32Array(0))
    let step = steps.next()
    while (!step.done) { yield stage; step = steps.next() }
    const { quads, points: at } = step.value.mesh, made = quads.length / 4, miss = Math.abs(made - asked) / asked
    log?.(`${vertices} vertices: ${made} quads for ${asked}`)
    if (miss < off) { off = miss; best = quads; points = at }
    if (miss <= NET.NEAR) break
    // Some of the vertices are there for the handles, however few are asked for.
    const next = Math.max(4, Math.min(ctx.candidates.count, Math.round(vertices + 0.8 * (asked - made))))
    if (next === vertices) break
    vertices = next
  }
  return placesOfQuads(ctx, points, best)
}

/** Every quad as a place. */
export function placesOfQuads(ctx: RunContext, points: ArrayLike<number>, quads: ArrayLike<number>): Places {
  const count = quads.length / 4, knots = points.length / 3, hit = new SurfaceHit()
  const positions = new Float64Array(count * 3), normals = new Float64Array(count * 3), axes = new Float64Array(count * 3), sizes = new Float64Array(count)
  const link = new Int32Array(count * 4).fill(-2), back = new Uint8Array(count * 4), hard = new Uint8Array(count * 4), onLine = new Uint8Array(knots)
  const knot = Int32Array.from(quads), open = new Map<number, number>()
  // Corner k of a place lies between its sides k and k + 1, so side k runs from corner k - 1 to corner k.
  for (let a = 0; a < count * 4; a++) {
    const from = knot[(a & ~3) + ((a + 3) & 3)], to = knot[a], other = open.get(to * knots + from)
    if (other === undefined) { open.set(from * knots + to, a); continue }
    link[a] = other >> 2; back[a] = other & 3; link[other] = a >> 2; back[other] = a & 3
    open.delete(to * knots + from)
  }
  for (const a of open.values()) { hard[a] = 1; onLine[knot[a]] = 1; onLine[knot[(a & ~3) + ((a + 3) & 3)]] = 1 }
  for (let i = 0; i < count; i++) {
    const [a, b, c, d] = [0, 1, 2, 3].map(k => knot[i * 4 + k] * 3), o = i * 3
    const u = [0, 0, 0], v = [0, 0, 0]
    for (let k = 0; k < 3; k++) {
      positions[o + k] = (points[a + k] + points[b + k] + points[c + k] + points[d + k]) / 4
      u[k] = (points[a + k] + points[d + k] - points[b + k] - points[c + k]) / 2
      v[k] = (points[a + k] + points[b + k] - points[c + k] - points[d + k]) / 2
    }
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const l = Math.hypot(n[0], n[1], n[2]), lu = Math.hypot(u[0], u[1], u[2])
    if (l > 0) for (let k = 0; k < 3; k++) { normals[o + k] = n[k] / l; axes[o + k] = u[k] / lu }
    else {
      ctx.field.closest(positions[o], positions[o + 1], positions[o + 2], hit)
      normals[o] = hit.nx; normals[o + 1] = hit.ny; normals[o + 2] = hit.nz
      const least = [hit.nx, hit.ny, hit.nz].map(Math.abs), k = least.indexOf(Math.min(...least)), e = [0, 0, 0]
      e[k] = 1
      const t = [e[1] * hit.nz - e[2] * hit.ny, e[2] * hit.nx - e[0] * hit.nz, e[0] * hit.ny - e[1] * hit.nx], m = Math.hypot(t[0], t[1], t[2]) || 1
      for (let q = 0; q < 3; q++) axes[o + q] = t[q] / m
    }
    sizes[i] = Math.max(Math.sqrt(l), 1e-3 * ctx.source.diagonal / Math.sqrt(count))
  }
  return { count, positions, normals, axes, sizes, link, back, hard, knot, knots, knotAt: Float64Array.from(points), onLine, torn: 0 }
}
