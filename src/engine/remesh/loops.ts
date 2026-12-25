// Loops (docs/DESIGN.md): lines over the surface that the squares have to go along, as around an eye, the nose or the
// mouth. They are no edges of the model. The plan lays a row of vertices along each and keeps it on a line of the
// lattice, as it does with a hard line, and turns the squares near it the same way, so that rings lie around it.
import { SurfaceHit } from '../source'
import type { Loop } from '../types'
import type { RunContext } from './contract'

export const LO = {
  DENSE: 0.1,            // of a side: how close the points of a track are
  LEAST: 7,              // sides: a loop that is shorter all round is too small for the squares
  APART: 1.4,            // sides: two loops nearer to each other than this leave no room for a row between them
  CLOSE: 1,              // sides: a hard line of the model this near to a loop makes way for it,
  SHORT: 6,              // and one no longer than this, as the scraps of a crease along a lid are,
  AROUND: 5,             // already when it is this near
} as const

/** A loop as the plan uses it: on the surface that is planned, in even steps. On a half model a loop that crosses the
 *  middle is what is left of it, and ends on the cut. */
export interface Track {
  name: string
  closed: boolean
  count: number
  points: Float64Array; normals: Float64Array
}

/** Even steps of about `step` along a line. A closed one does not repeat its first point. */
function evenly(points: number[][], closed: boolean, step: number): number[][] {
  const line = closed ? [...points, points[0]] : points, sum = [0]
  for (let i = 1; i < line.length; i++) sum.push(sum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1], line[i][2] - line[i - 1][2]))
  const total = sum[sum.length - 1], steps = Math.max(closed ? 8 : 2, Math.round(total / step)), out: number[][] = []
  for (let k = 0, s = 0; k < (closed ? steps : steps + 1); k++) {
    const want = (k * total) / steps
    while (s < line.length - 2 && sum[s + 1] < want) s++
    const t = sum[s + 1] > sum[s] ? Math.min(1, (want - sum[s]) / (sum[s + 1] - sum[s])) : 0
    out.push([0, 1, 2].map(q => line[s][q] + t * (line[s + 1][q] - line[s][q])))
  }
  return out
}

/** The parts of a line on the side that is kept, each from the cut to the cut. */
function onSide(points: number[][], closed: boolean, axis: number, at: number, side: number): { points: number[][]; closed: boolean }[] {
  const d = points.map(p => side * (p[axis] - at)), n = points.length
  if (d.every(x => x > 0)) return [{ points, closed }]
  if (d.every(x => x <= 0)) return []
  const first = closed ? d.findIndex((x, i) => x <= 0 && d[(i + 1) % n] > 0) : 0, out: { points: number[][]; closed: boolean }[] = []
  let run: number[][] = []
  const cross = (i: number, j: number): number[] => { const t = d[i] / (d[i] - d[j]); return points[i].map((x, q) => (q === axis ? at : x + t * (points[j][q] - x))) }
  for (let k = 0; k < (closed ? n : n - 1); k++) {
    const i = (first + k) % n, j = (i + 1) % n
    if (d[i] > 0 && run.length === 0) run.push(points[i])
    if (d[i] <= 0 && d[j] > 0) run = [cross(i, j), points[j]]
    else if (d[i] > 0 && d[j] <= 0) { run.push(cross(i, j)); out.push({ points: run, closed: false }); run = [] } else if (d[i] > 0) run.push(points[j])
  }
  if (run.length > 1) out.push({ points: run, closed: false })
  return out
}

/** The loops that there is room for with squares of this side. */
export function tracksOf(ctx: RunContext, side: number, log: ((text: string) => void) | null = null): Track[] {
  const { field, mirror } = ctx, hit = new SurfaceHit(), tracks: Track[] = [], step = LO.DENSE * side
  for (const { name, points: flat, closed } of ctx.loops ?? [] as readonly Loop[]) {
    const line: number[][] = []
    for (let i = 0; i + 2 < flat.length; i += 3) line.push([flat[i], flat[i + 1], flat[i + 2]])
    if (line.length < 3) continue
    const parts = mirror ? onSide(line, closed, mirror.axis, Math.fround(mirror.at), mirror.side) : [{ points: line, closed }]
    for (const part of parts) {
      const at = evenly(part.points, part.closed, step), count = at.length
      const whole = (count * step) / side * (mirror && !part.closed ? 2 : 1)
      if (whole < LO.LEAST) { log?.(`loop ${name}: ${whole.toFixed(1)} sides, too small`); continue }
      const points = new Float64Array(count * 3), normals = new Float64Array(count * 3)
      at.forEach((p, i) => {
        field.closest(p[0], p[1], p[2], hit)
        points.set([hit.x, hit.y, hit.z], i * 3); normals.set([hit.nx, hit.ny, hit.nz], i * 3)
      })
      if (mirror && !part.closed) for (const i of [0, count - 1]) if (Math.abs(points[i * 3 + mirror.axis] - mirror.at) < 0.5 * side) points[i * 3 + mirror.axis] = Math.fround(mirror.at)
      const near = tracks.find(other => {
        for (let i = 0; i < count; i += 3) for (let j = 0; j < other.count; j += 3) {
          if (Math.hypot(points[i * 3] - other.points[j * 3], points[i * 3 + 1] - other.points[j * 3 + 1], points[i * 3 + 2] - other.points[j * 3 + 2]) < LO.APART * side) return true
        }
        return false
      })
      if (near) { log?.(`loop ${name}: no room next to ${near.name}`); continue }
      tracks.push({ name, closed: part.closed, count, points, normals })
    }
  }
  return tracks
}
