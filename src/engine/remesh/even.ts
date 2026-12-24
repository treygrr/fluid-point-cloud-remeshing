// The fields at the size of the squares.
//
// How a square is turned (cross.ts) is laid on the model's own triangles. Where those are much smaller than the
// squares of a run, as on a sculpted model, the directions are rough at the size of a square: two squares side by
// side are told to turn differently, and no film of them can be even. So the squares that the run starts with even
// each other out first: each takes, a number of times, the mean of those near it, and keeps a part of what it had. A
// square on a clean hard line keeps its direction.
//
// Then the sizes look ahead (lookAhead, below): the one size that the density asks for (sizing.ts) is a target, and
// the squares are made smaller where the rows of squares will run together and larger where they will run apart.
// Every vertex of F reads the mean of the squares near it, and that is what the run reads from there on.
import type { PreparedSource } from '../source'
import { K, type Candidates, type FieldSurface, type Lines, type Sizing } from './contract'
import { PointGrid } from './grid'
import { lineScale } from './linescale'

export const E = {
  REACH: 2,              // of h: squares this near even each other out
  ROUNDS: 96,
  KEEP: 0.02,            // the weight of what a square had at first, against that of all those near it together
  AHEAD_ROUNDS: 300,     // rounds in which the sizes are fitted to the directions
  OVER: 1.4,             // each of them goes this far beyond the mean of the neighbours, so that they are fewer
  HOME: 0.002,           // the weight of the size that the density asks for, against that of the neighbours
  TURN_MOST: 0.35,       // the most that a size may be asked to change over one side
  SMALLEST: 0.6,         // of the size that the density asks for: the smallest that a square is made,
  LARGEST: 1.7,          // and the largest
} as const

export interface Evened { cross: Float32Array; sizing: Sizing }

export function evenFields(
  source: PreparedSource, field: FieldSurface, candidates: Candidates, rank: Uint32Array, lines: Lines,
  cross: Float32Array, sizing: Sizing, targetCount: number,
): Evened {
  // The squares: the candidates that the cloud starts on.
  const total = candidates.count
  let count = 0
  for (let v = 0; v < total; v++) if (rank[v] < targetCount) count++
  if (count < 2 || E.ROUNDS < 1) return { cross, sizing }
  const of = new Uint32Array(count)
  for (let v = 0, i = 0; v < total; v++) if (rank[v] < targetCount) of[i++] = v

  const scaled = lineScale(source, lines, sizing.spacing)
  const P = new Float32Array(count * 3), N = new Float32Array(count * 3), first = new Float64Array(count * 3)
  const firm = new Uint8Array(count), side = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const v = of[i], o = v * 3, at = i * 3
    for (let k = 0; k < 3; k++) { P[at + k] = candidates.positions[o + k]; N[at + k] = candidates.normals[o + k] }
    // The direction at the vertex of F that the candidate leans on most.
    const w = candidates.fieldWeight, lead = w[o] >= w[o + 1] && w[o] >= w[o + 2] ? 0 : w[o + 1] >= w[o + 2] ? 1 : 2
    const x = candidates.fieldCorner[o + lead] * 3
    tangent(cross[x], cross[x + 1], cross[x + 2], N[at], N[at + 1], N[at + 2], first, at)
    side[i] = sizing.base[v]
    firm[i] = v < candidates.modelVertices ? scaled.clean[v] : candidates.kinds[v] === 1 ? 1 : 0
  }

  // Which squares are near which, with their weights.
  const sorted = Float32Array.from(side).sort(), middle = sorted[count >> 1]
  if (!(middle > 0)) return { cross, sizing }
  const grid = new PointGrid()
  grid.build(P, count, E.REACH * middle)

  const start = new Uint32Array(count + 1)
  let near = new Uint32Array(count * 12), weight = new Float32Array(count * 12), links = 0
  for (let i = 0; i < count; i++) {
    const o = i * 3, reach = E.REACH * side[i], far = reach * reach
    grid.around(P[o], P[o + 1], P[o + 2], reach, j => {
      if (j === i) return
      const k = j * 3, dx = P[k] - P[o], dy = P[k + 1] - P[o + 1], dz = P[k + 2] - P[o + 2]
      const r2 = dx * dx + dy * dy + dz * dz
      if (r2 >= far || N[o] * N[k] + N[o + 1] * N[k + 1] + N[o + 2] * N[k + 2] <= K.COMPATIBLE) return
      if (links === near.length) {
        const more = new Uint32Array(links * 2), moreWeight = new Float32Array(links * 2)
        more.set(near); moreWeight.set(weight)
        near = more; weight = moreWeight
      }
      const q = 1 - r2 / far
      near[links] = j; weight[links++] = q * q
    })
    start[i + 1] = links
  }

  let axes = Float64Array.from(first), nextAxes = new Float64Array(count * 3)
  for (let round = 0; round < E.ROUNDS; round++) {
    for (let i = 0; i < count; i++) {
      const o = i * 3, ux = axes[o], uy = axes[o + 1], uz = axes[o + 2], nx = N[o], ny = N[o + 1], nz = N[o + 2]
      const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
      let c = 0, s = 0, all = 0
      for (let e = start[i]; e < start[i + 1]; e++) {
        const j = near[e] * 3, w = weight[e]
        const a = axes[j] * ux + axes[j + 1] * uy + axes[j + 2] * uz, b = axes[j] * vx + axes[j + 1] * vy + axes[j + 2] * vz
        const l = a * a + b * b
        all += w
        if (!(l > 1e-12)) continue
        // Four times the angle: the same for the four ways a square can be read.
        const c2 = (a * a - b * b) / l, s2 = (2 * a * b) / l
        c += w * (c2 * c2 - s2 * s2); s += w * 2 * c2 * s2
      }
      const keep = E.KEEP * all
      if (firm[i] || !(all > 0)) {
        nextAxes[o] = axes[o]; nextAxes[o + 1] = axes[o + 1]; nextAxes[o + 2] = axes[o + 2]
        continue
      }
      const a = first[o] * ux + first[o + 1] * uy + first[o + 2] * uz, b = first[o] * vx + first[o + 1] * vy + first[o + 2] * vz
      const l = a * a + b * b
      if (l > 1e-12) {
        const c2 = (a * a - b * b) / l, s2 = (2 * a * b) / l
        c += keep * (c2 * c2 - s2 * s2); s += keep * 2 * c2 * s2
      }
      const turn = Math.atan2(s, c) / 4, cos = Math.cos(turn), sin = Math.sin(turn)
      nextAxes[o] = cos * ux + sin * vx; nextAxes[o + 1] = cos * uy + sin * vy; nextAxes[o + 2] = cos * uz + sin * vz
    }
    const a = axes
    axes = nextAxes
    nextAxes = a
  }

  // The sizes, as areas: then as many squares fit on the model after this as before.
  const sizes = new Float64Array(count)
  for (let i = 0; i < count; i++) sizes[i] = side[i] * side[i]
  lookAhead(count, P, N, axes, sizes, start, near, weight)

  // Back onto F. A vertex in a gap that has no candidates keeps what it has, and so does one on a clean hard line.
  const evened = Float32Array.from(cross), spacing = Float32Array.from(sizing.spacing), base = Float32Array.from(sizing.base)
  for (let i = 0; i < count; i++) base[of[i]] = Math.sqrt(sizes[i])
  const FN = field.vertexNormals, FP = field.positions, frame = new Float64Array(3)
  const { nearest, along } = candidates, own = candidates.spacing
  for (let x = 0; x < field.vertexCount; x++) {
    if (!(along[x] <= K.OWN_REACH * own[nearest[x]])) continue
    const o = x * 3, nx = FN[o], ny = FN[o + 1], nz = FN[o + 2], px = FP[o], py = FP[o + 1], pz = FP[o + 2]
    tangent(cross[o], cross[o + 1], cross[o + 2], nx, ny, nz, frame, 0)
    const ux = frame[0], uy = frame[1], uz = frame[2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    const reach = E.REACH * sizing.spacing[x], far = reach * reach
    let c = 0, s = 0, all = 0, size = 0
    grid.around(px, py, pz, reach, j => {
      const k = j * 3, dx = P[k] - px, dy = P[k + 1] - py, dz = P[k + 2] - pz
      const r2 = dx * dx + dy * dy + dz * dz
      if (r2 >= far || nx * N[k] + ny * N[k + 1] + nz * N[k + 2] <= K.COMPATIBLE) return
      const q = 1 - r2 / far, w = q * q
      all += w; size += w * sizes[j]
      const a = axes[k] * ux + axes[k + 1] * uy + axes[k + 2] * uz, b = axes[k] * vx + axes[k + 1] * vy + axes[k + 2] * vz
      const l = a * a + b * b
      if (!(l > 1e-12)) return
      const c2 = (a * a - b * b) / l, s2 = (2 * a * b) / l
      c += w * (c2 * c2 - s2 * s2); s += w * 2 * c2 * s2
    })
    if (!(all > 0)) continue
    spacing[x] = Math.sqrt(size / all)
    if (x < source.vertexCount && scaled.clean[x]) continue
    const turn = Math.atan2(s, c) / 4, cos = Math.cos(turn), sin = Math.sin(turn)
    evened[o] = cos * ux + sin * vx; evened[o + 1] = cos * uy + sin * vy; evened[o + 2] = cos * uz + sin * vz
  }
  return { cross: evened, sizing: { base, spacing } }
}

/** (x, y, z) in the plane of the unit normal, with length 1; any direction in the plane if it stands on it. */
function tangent(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Float64Array, at: number): void {
  const lean = x * nx + y * ny + z * nz
  x -= lean * nx; y -= lean * ny; z -= lean * nz
  let l = Math.sqrt(x * x + y * y + z * z)
  if (!(l > 1e-6)) {
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz), k = ax <= ay && ax <= az ? 0 : ay <= az ? 1 : 2
    const along = k === 0 ? nx : k === 1 ? ny : nz
    x = (k === 0 ? 1 : 0) - along * nx; y = (k === 1 ? 1 : 0) - along * ny; z = (k === 2 ? 1 : 0) - along * nz
    l = Math.sqrt(x * x + y * y + z * z)
  }
  out[at] = x / l; out[at + 1] = y / l; out[at + 2] = z / l
}

/** The sizes look ahead. Rows of squares that follow the directions run together in some places and apart in
 *  others: around a bend, towards a tip, on the inside of a ring. With squares of one size, rows must end where they
 *  run together and begin where they run apart, and each end leaves irregular vertices. So the squares are made
 *  smaller where the rows run together, and larger where they run apart, by as much as the turning of the
 *  directions says: going along a row, the size changes as fast as the rows across it turn, and the other way round.
 *  The size that the density asks for is the target that this starts from and stays near. `sizes` are areas. */
function lookAhead(
  count: number, P: Float32Array, N: Float32Array, axes: Float64Array, sizes: Float64Array,
  start: Uint32Array, near: Uint32Array, weight: Float32Array,
): void {
  // How the size is asked to change at every square: the gradient of its logarithm, in the plane of the square.
  const want = new Float64Array(count * 3)
  for (let i = 0; i < count; i++) {
    const o = i * 3, ux = axes[o], uy = axes[o + 1], uz = axes[o + 2], nx = N[o], ny = N[o + 1], nz = N[o + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    let aa = 0, ab = 0, bb = 0, at = 0, bt = 0
    for (let e = start[i]; e < start[i + 1]; e++) {
      const k = near[e] * 3, w = weight[e], dx = P[k] - P[o], dy = P[k + 1] - P[o + 1], dz = P[k + 2] - P[o + 2]
      const a = dx * ux + dy * uy + dz * uz, b = dx * vx + dy * vy + dz * vz
      const x = axes[k] * ux + axes[k + 1] * uy + axes[k + 2] * uz, y = axes[k] * vx + axes[k + 1] * vy + axes[k + 2] * vz
      if (!(x * x + y * y > 1e-12)) continue
      // How far the square there is turned against this one: the least of the four ways to read it.
      const turn = Math.atan2(y, x), least = Math.atan2(Math.sin(4 * turn), Math.cos(4 * turn)) / 4
      aa += w * a * a; ab += w * a * b; bb += w * b * b; at += w * a * least; bt += w * b * least
    }
    const firm = 1e-3 * (aa + bb) + 1e-30, det = (aa + firm) * (bb + firm) - ab * ab
    if (!(det > 0)) continue
    // The turning per length along both axes; the size changes along one axis as the squares turn along the other.
    const along = ((bb + firm) * at - ab * bt) / det, across = ((aa + firm) * bt - ab * at) / det
    let gx = across * ux - along * vx, gy = across * uy - along * vy, gz = across * uz - along * vz
    const g = Math.sqrt(gx * gx + gy * gy + gz * gz), most = E.TURN_MOST / Math.sqrt(sizes[i])
    if (g > most) { gx *= most / g; gy *= most / g; gz *= most / g }
    want[o] = gx; want[o + 1] = gy; want[o + 2] = gz
  }
  // The sizes that change so, as nearly as sizes can: each square takes what its neighbours say it should have.
  const grown = new Float64Array(count), pull = 1 + E.HOME
  for (let round = 0; round < E.AHEAD_ROUNDS; round++) {
    for (let i = 0; i < count; i++) {
      const o = i * 3
      let all = 0, sum = 0
      for (let e = start[i]; e < start[i + 1]; e++) {
        const j = near[e], k = j * 3, w = weight[e]
        const step = ((want[o] + want[k]) * (P[k] - P[o]) + (want[o + 1] + want[k + 1]) * (P[k + 1] - P[o + 1])
          + (want[o + 2] + want[k + 2]) * (P[k + 2] - P[o + 2])) / 2
        sum += w * (grown[j] - step); all += w
      }
      if (all > 0) grown[i] += E.OVER * (sum / (all * pull) - grown[i])
    }
  }
  const low = Math.log(E.SMALLEST), high = Math.log(E.LARGEST)
  for (let i = 0; i < count; i++) sizes[i] *= Math.exp(2 * Math.min(high, Math.max(low, grown[i])))
}
