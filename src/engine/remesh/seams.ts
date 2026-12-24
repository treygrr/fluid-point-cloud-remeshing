// Seams and flows (docs/DESIGN.md, section 2.15): lines that are drawn on the model by hand. On a seam lies a row of
// cubes, as on a hard edge of the model: they come to their places on it and stay there, the rows beside it run
// along it, and joining keeps an edge between every two that follow each other, so that no quad lies across it.
// A flow only tells the rows which way to run, along it and, fading, beside it.
//
// A seam is a chain of short straight segments on the surface. A row on it names the segment it lies on, as a row on
// a hard edge names its model edge: as the number edges.count + base + segment. A seam keeps its base for as long as
// the cache lives, so that the rows of a kept run still name the right one.
import { SurfaceHit, type PreparedSource } from '../source'
import type { Stroke, Vec3 } from '../types'
import { K, KIND, mirrorPlanes, type Cloud, type FieldSurface, type RunContext, type SeamLine, type Seams } from './contract'
import { PointGrid } from './grid'

/** The length of a segment, of D, and the most segments of one seam. */
const STEP = 0.004
const SEGMENTS_MOST = 6000
/** Where a seam turns by more than this a cube stands exactly in the turn. */
const TURN_COS = Math.cos((40 * Math.PI) / 180)
/** An image of a seam that lies on the seam itself, within this many steps, is not laid again. */
const SAME = 3
/** How far a flow reaches when its stroke has no radius, percent of D. */
const FLOW_RADIUS = 10
/** How far around a seam the rows may turn to run along it, percent of D. */
const SEAM_RADIUS = 8
/** A row of another line belongs to a seam when it stands this near to it, in its own sides. */
const JOINS = 0.5

/** What the seams of a session are numbered by: see above. */
export interface SeamNumbers { next: number; base: Map<string, number>; made: Map<string, SeamLine | null> }
export const newNumbers = (): SeamNumbers => ({ next: 0, base: new Map(), made: new Map() })

const isSeam = (stroke: Stroke): boolean => (stroke.kind === 'seam' || stroke.kind === 'flow') && stroke.points.length >= 6

/** The images of the points of a stroke in its mirror planes, itself first. */
function imagesOf(stroke: Stroke): number[][] {
  const images = [stroke.points], planes = mirrorPlanes(stroke.mirror)
  if (!planes) return images
  for (let axis = 0; axis < 3; axis++) {
    if (planes[axis] !== planes[axis]) continue
    for (let i = 0, n = images.length; i < n; i++) {
      images.push(images[i].map((x, k) => (k % 3 === axis ? 2 * planes[axis] - x : x)))
    }
  }
  return images
}

/** The seams and flows of a list of strokes, null when there is none. */
export function buildSeams(
  source: PreparedSource, field: FieldSurface, strokes: readonly Stroke[], mirror: readonly (number | null)[] | undefined | null,
  numbers: SeamNumbers,
): Seams | null {
  const seams: SeamLine[] = [], flows: SeamLine[] = [], used = new Set<string>()
  for (const stroke of strokes) {
    if (!isSeam(stroke)) continue
    const laid: SeamLine[] = []
    for (const points of imagesOf(stroke)) {
      const key = JSON.stringify([stroke.kind, !!stroke.closed, stroke.kind === 'flow' ? stroke.radius : 0, mirror ?? null, points])
      used.add(key)
      let line = numbers.made.get(key)
      if (line === undefined) {
        let base = numbers.base.get(key)
        if (base === undefined) { base = numbers.next; numbers.base.set(key, base) }
        line = trace(source, field, points, !!stroke.closed, stroke, key, base, mirrorPlanes(mirror))
        if (line && numbers.next === base) numbers.next += line.count
        numbers.made.set(key, line)
      }
      if (!line || laid.some(other => coincide(other, line, STEP * source.diagonal * SAME))) continue
      laid.push(line)
    }
    ;(stroke.kind === 'flow' ? flows : seams).push(...laid)
  }
  // What was worked out for a seam that is gone is let go; its numbers are not given again.
  for (const key of numbers.made.keys()) if (!used.has(key)) numbers.made.delete(key)
  return seams.length || flows.length ? { seams, flows, key: JSON.stringify([...seams, ...flows].map(line => line.key)) } : null
}

/** Whether most of line b lies on line a. */
function coincide(a: SeamLine, b: SeamLine, reach: number): boolean {
  const grid = new PointGrid()
  grid.build(a.points, a.count, reach * 2)
  let on = 0, asked = 0, x = 0, y = 0, z = 0
  const visit = (k: number): boolean =>
    (a.points[k * 3] - x) ** 2 + (a.points[k * 3 + 1] - y) ** 2 + (a.points[k * 3 + 2] - z) ** 2 < reach * reach
  for (let k = 0; k < b.count; k += 4) {
    x = b.points[k * 3]; y = b.points[k * 3 + 1]; z = b.points[k * 3 + 2]
    let near = false
    grid.around(x, y, z, reach, row => (near ||= visit(row)))
    asked++
    if (near) on++
  }
  return on > 0.8 * asked
}

/** A drawn line as segments on the surface: every stretch between two of its points is walked in short steps, each
 *  brought to the surface. Null when nothing is left of it. */
function trace(
  source: PreparedSource, field: FieldSurface, given: readonly number[], closed: boolean, stroke: Stroke, key: string,
  base: number, planes: Float64Array | null,
): SeamLine | null {
  const D = source.diagonal, hit = new SurfaceHit()
  const own: number[] = []
  for (let i = 0; i + 2 < given.length; i += 3) {
    const o = own.length
    if (![given[i], given[i + 1], given[i + 2]].every(Number.isFinite)) continue
    if (o && Math.hypot(given[i] - own[o - 3], given[i + 1] - own[o - 2], given[i + 2] - own[o - 1]) < 1e-6 * D) continue
    own.push(given[i], given[i + 1], given[i + 2])
  }
  const same = (a: number, b: number): boolean => Math.hypot(own[a] - own[b], own[a + 1] - own[b + 1], own[a + 2] - own[b + 2]) < 1e-6 * D
  if (closed && own.length > 9 && same(0, own.length - 3)) own.length -= 3
  let n = own.length / 3
  if (n < (closed ? 3 : 2)) return null

  let length = 0
  const stretches = closed ? n : n - 1
  for (let i = 0; i < stretches; i++) {
    const a = i * 3, b = ((i + 1) % n) * 3
    length += Math.hypot(own[b] - own[a], own[b + 1] - own[a + 1], own[b + 2] - own[a + 2])
  }
  const step = Math.max(STEP * D, length / SEGMENTS_MOST)
  let points: number[] = [], normals: number[] = [], triangles: number[] = [], weights: number[] = [], drawn: number[] = []
  const put = (x: number, y: number, z: number, isDrawn: boolean): void => {
    if (!field.closest(x, y, z, hit)) return
    const o = points.length
    if (o && Math.hypot(hit.x - points[o - 3], hit.y - points[o - 2], hit.z - points[o - 1]) < 0.05 * step) {
      if (isDrawn) drawn[drawn.length - 1] = 1
      return
    }
    points.push(hit.x, hit.y, hit.z); normals.push(hit.nx, hit.ny, hit.nz)
    triangles.push(hit.triangle); weights.push(hit.u, hit.v, hit.w); drawn.push(isDrawn ? 1 : 0)
  }
  for (let i = 0; i < stretches; i++) {
    const a = i * 3, b = ((i + 1) % n) * 3
    const dx = own[b] - own[a], dy = own[b + 1] - own[a + 1], dz = own[b + 2] - own[a + 2]
    const parts = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / step))
    for (let k = 0; k < parts; k++) put(own[a] + (dx * k) / parts, own[a + 1] + (dy * k) / parts, own[a + 2] + (dz * k) / parts, k === 0)
  }
  if (!closed) put(own[n * 3 - 3], own[n * 3 - 2], own[n * 3 - 1], true)
  n = points.length / 3
  if (n < (closed ? 4 : 2)) return null

  // A closed line that crosses a plane of a symmetric cloud is counted from there, so that its cubes are images of
  // each other when the line is an image of itself.
  if (closed && planes) {
    let first = -1
    for (let axis = 0; axis < 3 && first < 0; axis++) {
      if (planes[axis] !== planes[axis]) continue
      for (let k = 0; k < n; k++) {
        const s = points[k * 3 + axis] - planes[axis], t = points[((k + 1) % n) * 3 + axis] - planes[axis]
        if (s < 0 !== t < 0) { first = Math.abs(s) <= Math.abs(t) ? k : (k + 1) % n; break }
      }
    }
    if (first > 0) {
      const turn = (list: number[], size: number): number[] => [...list.slice(first * size), ...list.slice(0, first * size)]
      points = turn(points, 3); normals = turn(normals, 3); triangles = turn(triangles, 1); weights = turn(weights, 3); drawn = turn(drawn, 1)
    }
  }

  // Where it turns within the surface: the way in and the way out, both a few steps long and in the plane of the
  // normal there. A line that goes over a hard edge does not turn by that.
  const breaks: number[] = [], reach = 3
  let best = -1, sharpest = TURN_COS
  for (let k = closed ? 0 : 1; k < (closed ? n : n - 1); k++) {
    const at = (i: number): number => (closed ? ((i % n) + n) % n : Math.min(n - 1, Math.max(0, i))) * 3
    const p = k * 3, q = at(k - reach), r = at(k + reach), nx = normals[p], ny = normals[p + 1], nz = normals[p + 2]
    const flat = (x: number, y: number, z: number): Vec3 => {
      const d = x * nx + y * ny + z * nz, v: Vec3 = [x - d * nx, y - d * ny, z - d * nz], l = Math.hypot(...v) || 1
      return [v[0] / l, v[1] / l, v[2] / l]
    }
    const i = flat(points[p] - points[q], points[p + 1] - points[q + 1], points[p + 2] - points[q + 2])
    const o = flat(points[r] - points[p], points[r + 1] - points[p + 1], points[r + 2] - points[p + 2])
    const cos = i[0] * o[0] + i[1] * o[1] + i[2] * o[2]
    if (cos < sharpest) { sharpest = cos; best = k }
    else if (best >= 0 && k - best > reach) { breaks.push(best); best = -1; sharpest = TURN_COS }
  }
  if (best >= 0) breaks.push(best)

  return {
    key, base, count: n, closed, breaks: Int32Array.from(breaks),
    radius: ((stroke.kind === 'seam' ? SEAM_RADIUS : stroke.radius > 0 ? stroke.radius : FLOW_RADIUS) * D) / 100,
    points: Float64Array.from(points), normals: Float32Array.from(normals),
    triangles: Int32Array.from(triangles), weights: Float32Array.from(weights),
  }
}

/** The way a line runs at its point k: along the segments before and after it, a unit vector. */
export function wayAt(line: SeamLine, k: number, out: Float64Array): boolean {
  const { points: p, count: n, closed } = line
  const a = (closed ? (k - 1 + n) % n : Math.max(0, k - 1)) * 3, b = (closed ? (k + 1) % n : Math.min(n - 1, k + 1)) * 3
  const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2], l = Math.hypot(x, y, z)
  if (!(l > 0)) return false
  out[0] = x / l; out[1] = y / l; out[2] = z / l
  return true
}

/** The vertices of F that no seam or flow reaches: 1 for each. A seam reaches SEAM_RADIUS around it, a flow its radius. */
export function beyondSeams(field: FieldSurface, seams: Seams): Uint8Array {
  const far = new Uint8Array(field.vertexCount).fill(1)
  for (const line of [...seams.seams, ...seams.flows]) {
    const { points: p, radius } = line, stride = Math.max(1, Math.floor(radius / 8 / segment(line)))
    for (let k = 0; k < line.count; k += stride) {
      field.near(p[k * 3], p[k * 3 + 1], p[k * 3 + 2], radius, v => { far[v] = 0 })
    }
  }
  return far
}

/** Which directions the seams and flows ask for: per vertex of F a direction xyz and how firmly, 0 to 1. A seam
 *  and the middle of a flow hold fully; beside a flow it fades out to its radius. */
export function seamDirections(field: FieldSurface, seams: Seams): { way: Float32Array; firm: Float32Array } {
  const n = field.vertexCount, way = new Float32Array(n * 3), firm = new Float32Array(n), dir = new Float64Array(3)
  const tell = (v: number, f: number): void => {
    if (f <= firm[v]) return
    firm[v] = f
    way[v * 3] = dir[0]; way[v * 3 + 1] = dir[1]; way[v * 3 + 2] = dir[2]
  }
  for (const line of seams.flows) {
    const { points: p, normals: m, radius } = line, stride = Math.max(1, Math.floor(radius / 5 / segment(line)))
    for (let k = 0; k < line.count; k += stride) {
      if (!wayAt(line, k, dir)) continue
      const o = k * 3
      field.near(p[o], p[o + 1], p[o + 2], radius, v => {
        const q = v * 3, f = field.positions, u = field.vertexNormals
        if (u[q] * m[o] + u[q + 1] * m[o + 1] + u[q + 2] * m[o + 2] <= K.THROUGH_DOT) return
        const fall = 1 - ((f[q] - p[o]) ** 2 + (f[q + 1] - p[o + 1]) ** 2 + (f[q + 2] - p[o + 2]) ** 2) / (radius * radius)
        if (fall > 0) tell(v, Math.min(0.98, fall * fall))
      })
    }
  }
  for (const line of [...seams.flows, ...seams.seams]) {
    for (let k = 0; k < line.count; k++) {
      if (!wayAt(line, k, dir)) continue
      // In a turn there is no one way, and its cube has the way of what comes after it.
      for (let c = 0; c < 3; c++) if (line.weights[k * 3 + c] > 0.05) tell(field.indices[line.triangles[k] * 3 + c], 1)
    }
  }
  return { way, firm }
}
const segment = (line: SeamLine): number =>
  Math.max(1e-12, Math.hypot(line.points[3] - line.points[0], line.points[4] - line.points[1], line.points[5] - line.points[2]))

/** The rows that follow each other on the seams, as pairs of rows. On a seam are the rows laid on it, and every row
 *  of another line, corner or held cube that it passes close by: there the seam goes through that row. */
export function seamPairs(ctx: RunContext, cloud: Cloud): number[] {
  const out: number[] = [], { seams } = ctx, first = ctx.source.edges.count
  if (!seams || seams.seams.length === 0) return out
  const { positions: p, kinds, sizes, lineEdge, lineAt, rows } = cloud
  let widest = 0
  for (let i = 0; i < rows; i++) if (kinds[i] !== KIND.FREE && kinds[i] !== KIND.ADDED) widest = Math.max(widest, sizes[i])
  for (const line of seams.seams) {
    const from = first + line.base, to = from + line.count, on: { row: number; at: number }[] = []
    const grid = new PointGrid(), seg = segment(line)
    grid.build(line.points, line.count, Math.max(seg * 2, JOINS * widest))
    for (let i = 0; i < rows; i++) {
      if (kinds[i] === KIND.LINE && lineEdge[i] >= from && lineEdge[i] < to) { on.push({ row: i, at: lineEdge[i] - from + lineAt[i] }); continue }
      if (kinds[i] === KIND.FREE || kinds[i] === KIND.ADDED) continue
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2]
      let at = -1, near = (JOINS * sizes[i]) ** 2
      grid.around(x, y, z, JOINS * sizes[i], k => {
        const d = (line.points[k * 3] - x) ** 2 + (line.points[k * 3 + 1] - y) ** 2 + (line.points[k * 3 + 2] - z) ** 2
        if (d < near) { near = d; at = k }
      })
      if (at >= 0) on.push({ row: i, at })
    }
    on.sort((a, b) => a.at - b.at || a.row - b.row)
    for (let k = 0; k < on.length; k++) {
      const next = k + 1 < on.length ? on[k + 1] : line.closed && on.length > 2 ? on[0] : null
      if (!next) continue
      // Where a cube is missing between two the seam has a gap there.
      const a = on[k].row, b = next.row, far = 2.2 * Math.max(sizes[a], sizes[b])
      if (a !== b && Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]) < far) out.push(a, b)
    }
  }
  return out
}
