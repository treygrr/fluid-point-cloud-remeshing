// A loop around the model (docs/DESIGN.md, section 1, item 15): the cut of a plane through the model at the place that
// was clicked, turned about the normal there and moved sideways at its handles. This is the geometry alone; the tool
// that uses it is seam.ts.
import { Line3, Plane, Triangle, Vector3 } from 'three'
import type { MeshBVH } from 'three-mesh-bvh'
import type { Ring, Vec3 } from '../../engine/types'

/** A loop has this many places at least, and at most: that is what is kept of a cut of a fine model. */
const PLACES = { least: 48, most: 360 }

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** The way a loop runs at the place it was made, and the way it is moved sideways: the normal of its plane. */
export function ringFrame({ normal, axis, turn }: Pick<Ring, 'normal' | 'axis' | 'turn'>): { along: Vec3; side: Vec3 } {
  const n = unit(normal), d = dot(axis, n), u = unit([axis[0] - d * n[0], axis[1] - d * n[1], axis[2] - d * n[2]]), v = cross(n, u)
  const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180)
  const along: Vec3 = [c * u[0] + s * v[0], c * u[1] + s * v[1], c * u[2] + s * v[2]]
  return { along, side: cross(n, along) }
}

/** The line in which a plane cuts the model, the part of it that passes `at`: places in order, starting there.
 *  `closed` is false where the model has an opening that the cut runs into. Null when nothing is cut there. */
export function cutThrough(bvh: MeshBVH, at: Vec3, side: Vec3): { points: Vec3[]; closed: boolean } | null {
  const plane = new Plane().setFromNormalAndCoplanarPoint(new Vector3(...side), new Vector3(...at))
  const ends: Vec3[] = [], line = new Line3(), edge = new Vector3(), seen = new Map<string, number[]>()
  // Two triangles that share an edge are cut at the same place of it to the last bit when the edge is always gone
  // through from the same end.
  const cut = (a: Vector3, b: Vector3): Vec3 | null => {
    const first = a.x !== b.x ? a.x < b.x : a.y !== b.y ? a.y < b.y : a.z < b.z
    line.set(first ? a : b, first ? b : a)
    const s = plane.distanceToPoint(line.start), t = plane.distanceToPoint(line.end)
    if ((s >= 0) === (t >= 0)) return null
    edge.copy(line.end).sub(line.start).multiplyScalar(s / (s - t)).add(line.start)
    return [edge.x, edge.y, edge.z]
  }
  const key = (p: Vec3): string => `${p[0]},${p[1]},${p[2]}`
  bvh.shapecast({
    intersectsBounds: box => plane.intersectsBox(box),
    intersectsTriangle: (triangle: Triangle) => {
      const found = [cut(triangle.a, triangle.b), cut(triangle.b, triangle.c), cut(triangle.c, triangle.a)].filter(p => p !== null)
      if (found.length !== 2 || key(found[0]) === key(found[1])) return false
      const s = ends.length / 2
      for (const p of found) {
        ends.push(p)
        const list = seen.get(key(p))
        if (list) list.push(s); else seen.set(key(p), [s])
      }
      return false
    },
  })
  if (ends.length === 0) return null
  // The segment nearest to the place, and from there on both ways.
  let best = 0, near = Infinity
  const target = new Vector3(...at), a = new Vector3(), b = new Vector3(), closest = new Vector3()
  for (let s = 0; s < ends.length / 2; s++) {
    line.set(a.set(...ends[s * 2]), b.set(...ends[s * 2 + 1])).closestPointToPoint(target, true, closest)
    const d = closest.distanceToSquared(target)
    if (d < near) { near = d; best = s }
  }
  const used = new Set([best])
  const walk = (from: Vec3): Vec3[] => {
    const out = [from]
    for (let at = from; ;) {
      const next = (seen.get(key(at)) ?? []).find(s => !used.has(s))
      if (next === undefined) return out
      used.add(next)
      at = key(ends[next * 2]) === key(at) ? ends[next * 2 + 1] : ends[next * 2]
      out.push(at)
    }
  }
  const forward = walk(ends[best * 2 + 1]), closed = key(forward[forward.length - 1]) === key(ends[best * 2])
  if (closed) return { points: [at, ...forward], closed: true }
  return { points: [...walk(ends[best * 2]).reverse(), at, ...forward], closed: false }
}

/** How far a loop is moved sideways at a place along it: through its handles, smoothly, and round. With one handle
 *  the whole loop goes with it. */
export function offsetAt(handles: Ring['handles'], along: number): number {
  if (handles.length === 0) return 0
  const h = [...handles].sort((p, q) => p.along - q.along), n = h.length
  if (n === 1) return h[0].offset
  let i = h.findIndex(handle => handle.along > along)
  if (i < 0) i = 0
  const get = (k: number): { x: number; y: number } => {
    const turns = Math.floor(k / n), handle = h[((k % n) + n) % n]
    return { x: handle.along + turns, y: handle.offset }
  }
  if (along < h[0].along) along += 1
  const j = i === 0 ? n : i, p0 = get(j - 2), p1 = get(j - 1), p2 = get(j), p3 = get(j + 1), span = p2.x - p1.x
  if (!(span > 1e-9)) return p1.y
  // Hermite, with slopes that never overshoot a handle.
  const slope = (a: typeof p0, b: typeof p0, c: typeof p0): number => {
    const s = b.x > a.x ? (b.y - a.y) / (b.x - a.x) : 0, t = c.x > b.x ? (c.y - b.y) / (c.x - b.x) : 0
    return s * t <= 0 ? 0 : (2 * s * t) / (s + t)
  }
  const t = (along - p1.x) / span, m1 = slope(p0, p1, p2) * span, m2 = slope(p1, p2, p3) * span
  return (2 * t ** 3 - 3 * t ** 2 + 1) * p1.y + (t ** 3 - 2 * t ** 2 + t) * m1 + (3 * t ** 2 - 2 * t ** 3) * p2.y + (t ** 3 - t ** 2) * m2
}

export interface RingShape { points: Vec3[]; closed: boolean; handles: Vec3[]; length: number }

/** The places of a loop on the model, and those of its handles. Null when the model is not cut there. */
export function ringShape(bvh: MeshBVH, ring: Ring): RingShape | null {
  const { side } = ringFrame(ring), cut = cutThrough(bvh, ring.at, side)
  if (!cut || cut.points.length < 3) return null
  const { points, closed } = cut, n = points.length, sums = [0]
  for (let k = 0; k < (closed ? n : n - 1); k++) sums.push(sums[k] + Math.hypot(...[0, 1, 2].map(c => points[(k + 1) % n][c] - points[k][c])))
  const length = sums[sums.length - 1]
  if (!(length > 0)) return null
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 }, query = new Vector3()
  const place = (along: number): Vec3 => {
    const want = Math.min(1, Math.max(0, along)) * length
    let lo = 0, hi = sums.length - 2
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (sums[mid] <= want) lo = mid; else hi = mid - 1 }
    const t = sums[lo + 1] > sums[lo] ? (want - sums[lo]) / (sums[lo + 1] - sums[lo]) : 0, p = points[lo], q = points[(lo + 1) % n]
    const off = offsetAt(ring.handles, along)
    const at: Vec3 = [0, 1, 2].map(c => p[c] + (q[c] - p[c]) * t + side[c] * off) as Vec3
    if (off === 0) return at
    const hit = bvh.closestPointToPoint(query.set(...at), target)
    return hit ? [hit.point.x, hit.point.y, hit.point.z] : at
  }
  const count = Math.min(PLACES.most, Math.max(PLACES.least, n)), out: Vec3[] = []
  for (let k = 0; k < count; k++) out.push(place(closed ? k / count : k / (count - 1)))
  return { points: out, closed, handles: ring.handles.map(handle => place(handle.along)), length }
}
