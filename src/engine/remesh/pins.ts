// Values set on single vertices (docs/DESIGN.md, section 2.5): which candidate each belongs to, and what a vertex has
// for the three brushes.
//
// A `single` stroke names its vertex by its place. It belongs to the candidate nearest to that place, when that one is
// no further away than half the spacing of the candidates there: so a value set on a vertex filled into a long gap is
// let go when the gap is no longer filled, and is back when it is filled again. The last value set for a candidate
// counts. Density and magnetism are read from here in place of what is painted on F at the candidate; a direction is
// laid into the fields of F by paint.ts, and here it is only noted that the candidate has one.
import type { PaintAt, Stroke } from '../types'
import { atCandidate } from './candidates'
import { K, type Candidates, type FieldSurface, type PaintFields, type Pins } from './contract'
import { PointGrid } from './grid'

/** A grid over the candidates, for finding the one nearest to a place. */
export function vertexGrid(candidates: Candidates): PointGrid {
  const grid = new PointGrid()
  let widest = 0
  for (let v = 0; v < candidates.count; v++) if (candidates.spacing[v] > widest) widest = candidates.spacing[v]
  grid.build(candidates.positions, candidates.count, Math.max(candidates.typicalEdge, widest / 4) || 1)
  return grid
}

/** The candidate nearest to a place, the lowest of equals; -1 when there is none or the place is no place. `within`
 *  says how far it may be, in spacings of the candidates at the one found. */
export function nearestVertex(
  candidates: Candidates, grid: PointGrid, x: number, y: number, z: number, within = Infinity,
): number {
  if (candidates.count === 0 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1
  const P = candidates.positions
  let best = -1, least = Infinity
  const look = (v: number): void => {
    const d = (P[v * 3] - x) ** 2 + (P[v * 3 + 1] - y) ** 2 + (P[v * 3 + 2] - z) ** 2
    if (d < least || (d === least && v < best)) { least = d; best = v }
  }
  // Wider and wider, until what was found is nearer than what has not been looked at.
  let reach = Math.max(candidates.typicalEdge, 1e-12)
  for (let step = 0; step < 64; step++, reach *= 4) {
    grid.around(x, y, z, reach, look)
    if (best >= 0 && least <= reach * reach) break
  }
  if (best < 0) for (let v = 0; v < candidates.count; v++) look(v)
  return Math.sqrt(least) <= within * candidates.spacing[best] ? best : -1
}

/** What the `single` strokes of a list set, per candidate; null when the list has none. */
export function buildPins(candidates: Candidates, strokes: readonly Stroke[], grid: PointGrid): Pins | null {
  if (!strokes.some(stroke => stroke.single)) return null
  const density = new Float32Array(candidates.count).fill(NaN), magnetism = new Float32Array(candidates.count).fill(NaN)
  const direction = new Uint8Array(candidates.count)
  for (const stroke of strokes) {
    if (!stroke.single) continue
    const p = stroke.points, v = nearestVertex(candidates, grid, p[0], p[1], p[2], K.PIN_REACH)
    if (v < 0) continue
    if (stroke.kind === 'seam' || stroke.kind === 'flow') continue
    if (stroke.kind === 'direction') direction[v] = 1
    else if (Number.isFinite(stroke.amount)) {
      (stroke.kind === 'density' ? density : magnetism)[v] = Math.min(1, Math.max(-1, stroke.amount))
    }
  }
  return { density, magnetism, direction }
}

/** Density or magnetism at a candidate: what is set on it, else what is painted on F there. */
export function valueAt(candidates: Candidates, painted: Float32Array, set: Float32Array | undefined, v: number): number {
  const own = set ? set[v] : NaN
  return own === own ? own : atCandidate(candidates, painted, v)
}

/** The values of candidate v for the three brushes, as a run reads them. */
export function paintAtVertex(
  field: FieldSurface, candidates: Candidates, paint: PaintFields, pins: Pins | null, v: number,
): PaintAt {
  const density = Math.min(1, Math.max(-1, valueAt(candidates, paint.density, pins?.density, v)))
  const magnetism = Math.min(1, Math.max(-1, valueAt(candidates, paint.magnetism, pins?.magnetism, v)))
  // The direction of a place between vertices of F: each corner's own, as a tangent, turned by quarter turns to
  // agree with the firmest of them, and then their weighted mean.
  const corner = candidates.fieldCorner, weight = candidates.fieldWeight, z = paint.direction
  const basis = new Float64Array(6), n = candidates.normals.subarray(v * 3, v * 3 + 3)
  let firmness = 0, first: number[] | null = null
  const sum = [0, 0, 0]
  const corners = [0, 1, 2].sort((a, b) => {
    const x = corner[v * 3 + a], y = corner[v * 3 + b]
    return Math.hypot(z[y * 2], z[y * 2 + 1]) * weight[v * 3 + b] - Math.hypot(z[x * 2], z[x * 2 + 1]) * weight[v * 3 + a]
  })
  for (const k of corners) {
    const x = corner[v * 3 + k], w = weight[v * 3 + k], firm = Math.min(1, Math.hypot(z[x * 2], z[x * 2 + 1]))
    if (!(w > 0)) continue
    firmness += w * firm
    if (!(firm > 0)) continue
    const theta = Math.atan2(z[x * 2 + 1], z[x * 2]) / 4, c = Math.cos(theta), s = Math.sin(theta)
    field.basis(x, basis)
    let d = [c * basis[0] + s * basis[3], c * basis[1] + s * basis[4], c * basis[2] + s * basis[5]]
    if (first) {
      // Of the four of its cross, the one that agrees best with the first.
      const side = [n[1] * d[2] - n[2] * d[1], n[2] * d[0] - n[0] * d[2], n[0] * d[1] - n[1] * d[0]]
      const along = d[0] * first[0] + d[1] * first[1] + d[2] * first[2]
      const across = side[0] * first[0] + side[1] * first[1] + side[2] * first[2]
      if (Math.abs(across) > Math.abs(along)) d = across > 0 ? side : [-side[0], -side[1], -side[2]]
      else if (along < 0) d = [-d[0], -d[1], -d[2]]
    } else first = d
    for (let i = 0; i < 3; i++) sum[i] += w * firm * d[i]
  }
  // Into the plane of the candidate's own normal, and to length 1.
  const out = sum[0] * n[0] + sum[1] * n[1] + sum[2] * n[2]
  const flat = [sum[0] - out * n[0], sum[1] - out * n[1], sum[2] - out * n[2]], length = Math.hypot(flat[0], flat[1], flat[2])
  const has = firmness > 0 && length > 1e-12
  return {
    vertex: v, density, magnetism,
    firmness: has ? Math.min(1, firmness) : 0,
    direction: has ? [flat[0] / length, flat[1] / length, flat[2] / length] : [0, 0, 0],
    set: {
      density: pins ? pins.density[v] === pins.density[v] : false,
      magnetism: pins ? pins.magnetism[v] === pins.magnetism[v] : false,
      direction: pins ? pins.direction[v] === 1 : false,
    },
  }
}
