// From quads to a texture layout: cuts the mesh into charts, lays each flat, and packs them.
import { cutCharts, halve, pieces, quadFacts, type QuadFacts } from './charts'
import { areaOf, flatten } from './flatten'
import { pack, type Piece } from './pack'

export interface Layout {
  /** The chart of every quad. */
  chart: Int32Array
  charts: number
  /** Eight per quad: where each corner is on the texture, 0 to 1, with v going up. */
  uv: Float32Array
  /** Six per quad: the corners, 0 to 3, of the two triangles that it is cut into. */
  cut: Uint8Array
  /** Four per quad: that side is a hard edge. */
  facts: QuadFacts
  /** The share of the texture that is used. */
  used: number
}

const ALONG = [0, 1, 2, 0, 2, 3], ACROSS = [0, 1, 3, 1, 2, 3]

/** Cuts every quad along its shorter diagonal, unless its two triangles then face away from each other and those of
 *  the other diagonal do not. */
export function cutQuads(points: Float32Array, quads: Uint32Array): Uint8Array {
  const cut = new Uint8Array((quads.length / 4) * 6)
  const facing = (q: number, way: number[]): number => {
    const n = [0, 3].map(i => {
      const [a, b, c] = [0, 1, 2].map(k => quads[q * 4 + way[i + k]] * 3)
      const ux = points[b] - points[a], uy = points[b + 1] - points[a + 1], uz = points[b + 2] - points[a + 2]
      const vx = points[c] - points[a], vy = points[c + 1] - points[a + 1], vz = points[c + 2] - points[a + 2]
      return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    })
    return n[0][0] * n[1][0] + n[0][1] * n[1][1] + n[0][2] * n[1][2]
  }
  const far = (a: number, b: number): number =>
    (points[a * 3] - points[b * 3]) ** 2 + (points[a * 3 + 1] - points[b * 3 + 1]) ** 2 + (points[a * 3 + 2] - points[b * 3 + 2]) ** 2
  for (let q = 0; q < quads.length / 4; q++) {
    let [way, other] = far(quads[q * 4], quads[q * 4 + 2]) <= far(quads[q * 4 + 1], quads[q * 4 + 3]) ? [ALONG, ACROSS] : [ACROSS, ALONG]
    if (facing(q, way) <= 0 && facing(q, other) > 0) [way, other] = [other, way]
    cut.set(way, q * 6)
  }
  return cut
}

/** One quad by itself: its two triangles, unfolded around their diagonal. That always lies flat. */
function unfold(points: Float32Array, corners: number[], cut: Uint8Array | number[]): Float64Array {
  const along = cut[4] === 2 && cut[3] === 0, [a, b, c, d] = along ? [0, 1, 2, 3] : [1, 2, 3, 0], uv = new Float64Array(8)
  const p = (k: number): [number, number, number] => [points[corners[k] * 3], points[corners[k] * 3 + 1], points[corners[k] * 3 + 2]]
  const A = p(a), C = p(c), l = Math.hypot(C[0] - A[0], C[1] - A[1], C[2] - A[2]) || 1e-9
  const lay = (k: number, up: number): void => {
    const P = p(k), x = ((P[0] - A[0]) * (C[0] - A[0]) + (P[1] - A[1]) * (C[1] - A[1]) + (P[2] - A[2]) * (C[2] - A[2])) / l
    const y = Math.sqrt(Math.max(0, (P[0] - A[0]) ** 2 + (P[1] - A[1]) ** 2 + (P[2] - A[2]) ** 2 - x * x))
    uv[k * 2] = x; uv[k * 2 + 1] = up * Math.max(y, l * 1e-3)
  }
  uv[c * 2] = l
  lay(b, -1); lay(d, 1)
  return uv
}

/** `margin` is the least distance between two charts, as a share of the side of the texture. */
export function unwrap(points: Float32Array, quads: Uint32Array, margin: number): Layout {
  const facts = quadFacts(points, quads), cut = cutQuads(points, quads), count = facts.count
  const { chart, charts } = cutCharts(points, quads, facts)
  const members: number[][] = Array.from({ length: charts }, () => [])
  for (let q = 0; q < count; q++) members[chart[q]].push(q)

  const done: { list: number[]; piece: Piece; at: Int32Array }[] = [], todo = members.filter(list => list.length > 0)
  while (todo.length > 0) {
    const list = todo.pop()!
    const local = new Map<number, number>(), at = new Int32Array(list.length * 4), corners = new Int32Array(list.length * 6)
    const axis = [0, 0, 0]
    list.forEach((q, i) => {
      for (let k = 0; k < 4; k++) {
        const v = quads[q * 4 + k]
        if (!local.has(v)) local.set(v, local.size)
        at[i * 4 + k] = local.get(v)!
      }
      for (let k = 0; k < 6; k++) corners[i * 6 + k] = at[i * 4 + cut[q * 6 + k]]
      for (let k = 0; k < 3; k++) axis[k] += facts.areas[q] * facts.normals[q * 3 + k]
    })
    const xyz = new Float64Array(local.size * 3)
    for (const [v, l] of local) for (let k = 0; k < 3; k++) xyz[l * 3 + k] = points[v * 3 + k]
    const length = Math.hypot(axis[0], axis[1], axis[2])
    const flat = length > 0 ? flatten(xyz, corners, axis.map(x => x / length)) : { uv: new Float64Array(local.size * 2), sound: false, turned: [] }
    if (!flat.sound && list.length === 1) {
      const q = list[0]
      flat.uv = unfold(points, [0, 1, 2, 3].map(k => quads[q * 4 + k]), cut.subarray(q * 6, q * 6 + 6))
      for (let k = 0; k < 4; k++) at[k] = k
      for (let k = 0; k < 6; k++) corners[k] = cut[q * 6 + k]
      flat.sound = true
    }
    if (flat.sound) {
      // Flat it has the area that it has on the model: every chart gets as many texels as its size asks for.
      let is = 0, was = 0
      for (let i = 0; i < corners.length / 3; i++) is += areaOf(flat.uv, corners, i) / 2
      for (const q of list) was += facts.areas[q]
      const s = is > 0 && was > 0 ? Math.sqrt(was / is) : 1
      for (let k = 0; k < flat.uv.length; k++) flat.uv[k] *= s
      done.push({ list, piece: { uv: flat.uv, corners }, at })
      continue
    }
    // A few quads that are turned over are taken out; else the chart is halved.
    const odd = new Set(flat.turned.map(i => list[i >> 1]))
    if (odd.size > 0 && odd.size < list.length * 0.25) {
      const inside = new Set(list), touch = (q: number, _k: number, o: number): boolean => inside.has(o) && odd.has(q) === odd.has(o)
      todo.push(...pieces(facts, q => inside.has(q), touch))
    } else todo.push(...halve(facts, list).filter(half => half.length > 0))
  }

  pack(done.map(d => d.piece), margin)
  const uv = new Float32Array(count * 8)
  let used = 0
  done.forEach(({ list, piece, at }, c) => {
    list.forEach((q, i) => {
      chart[q] = c
      for (let k = 0; k < 4; k++) { uv[q * 8 + k * 2] = piece.uv[at[i * 4 + k] * 2]; uv[q * 8 + k * 2 + 1] = piece.uv[at[i * 4 + k] * 2 + 1] }
    })
    for (let i = 0; i < piece.corners.length / 3; i++) used += areaOf(piece.uv, piece.corners, i) / 2
  })
  return { chart, charts: done.length, uv, cut, facts, used }
}
