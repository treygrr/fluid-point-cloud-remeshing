// The working mesh of joining as a corner table (docs/DESIGN.md, section 2.11, "Corner table" and "Cut").
//
// A corner is a triangle and one of its three vertices: corner c belongs to triangle floor(c / 3). tv[c] is the vertex
// at the corner, op[c] the corner that faces it across the edge opposite to it. Building the table cuts the mesh
// wherever it is not an oriented manifold, so that every vertex has one fan of triangles around it.
import { buildEdges } from '../source/edges'
import type { WorkMesh } from './contract'

export const next = (c: number): number => (c % 3 === 2 ? c - 2 : c + 1)
export const prev = (c: number): number => (c % 3 === 0 ? c + 2 : c - 1)

/** The corner table of a triangle mesh, cut where it is not an oriented manifold, with room for `spareTriangles`
 *  and `spareVertices` more. row is -1 and locked 0 everywhere. */
export function buildWorkMesh(
  positions: ArrayLike<number>, indices: ArrayLike<number>, spareTriangles: number, spareVertices: number,
): WorkMesh {
  const triangles = indices.length / 3, given = positions.length / 3, corners = triangles * 3
  const edges = buildEdges(indices instanceof Uint32Array ? indices : Uint32Array.from(indices), given)
  const tv = new Int32Array((triangles + spareTriangles) * 3).fill(-1)
  const op = new Int32Array(tv.length).fill(-1)
  for (let c = 0; c < corners; c++) tv[c] = indices[c]

  // Two triangles are joined across an edge only if it has no third triangle and they run along it in opposite
  // directions. Everything else stays a border, which is the cut. The edge from corner k to the next one lies
  // opposite the corner before k.
  for (let t = 0; t < triangles; t++) {
    for (let k = 0; k < 3; k++) {
      const e = edges.ofTriangle[t * 3 + k]
      if (edges.uses[e] !== 2) continue
      const o = edges.triangles[e * 2] === t ? edges.triangles[e * 2 + 1] : edges.triangles[e * 2]
      if (o === t) continue
      const ko = edges.ofTriangle[o * 3] === e ? 0 : edges.ofTriangle[o * 3 + 1] === e ? 1 : 2
      if (indices[t * 3 + k] === indices[o * 3 + ko]) continue
      op[t * 3 + (k + 2) % 3] = o * 3 + (ko + 2) % 3
    }
  }

  // Every fan after the first at a vertex gets a vertex of its own, at the same place.
  const first = new Int32Array(given).fill(-1), seen = new Uint8Array(corners)
  const cutFrom: number[] = [], cutCorner: number[] = []
  for (let c0 = 0; c0 < corners; c0++) {
    if (seen[c0]) continue
    const v = tv[c0]
    const own = first[v] < 0 ? v : given + cutFrom.length
    if (own === v) first[v] = c0
    else { cutFrom.push(v); cutCorner.push(c0) }
    walk(op, c0, c => { seen[c] = 1; tv[c] = own })
  }

  const vertices = given + cutFrom.length, room = vertices + spareVertices
  const pos = new Float64Array(room * 3), vc = new Int32Array(room).fill(-1)
  for (let i = 0; i < given * 3; i++) pos[i] = positions[i]
  vc.set(first)
  for (let i = 0; i < cutFrom.length; i++) {
    const from = cutFrom[i] * 3, to = (given + i) * 3
    pos[to] = positions[from]; pos[to + 1] = positions[from + 1]; pos[to + 2] = positions[from + 2]
    vc[given + i] = cutCorner[i]
  }
  return {
    triangles, vertices, tv, op, vc, pos,
    row: new Int32Array(room).fill(-1), locked: new Uint8Array(tv.length), dropped: 0,
  }
}

/** Calls visit(corner) for every corner at the vertex of corner c0, in the order of 2.11. */
export function fan(mesh: WorkMesh, c0: number, visit: (corner: number) => void): void {
  walk(mesh.op, c0, visit)
}

/** From c0 around its vertex until back at c0 or at a border; from a border, the other way round from c0. */
function walk(op: Int32Array, c0: number, visit: (corner: number) => void): void {
  visit(c0)
  let c = c0
  for (;;) {
    const o = op[next(c)]
    if (o < 0) break
    c = next(o)
    if (c === c0) return
    visit(c)
  }
  c = c0
  for (;;) {
    const o = op[prev(c)]
    if (o < 0) return
    c = prev(o)
    visit(c)
  }
}

/** Throws with the first fault it finds: op not mutual, two corners not agreeing on an edge, vc dead. For tests.
 *  Also a fault: a triangle that is half dead or has a vertex twice, a link to a dead triangle, and a vertex whose
 *  corners are not one fan. */
export function assertWorkMesh(mesh: WorkMesh): void {
  const { tv, op, vc, triangles, vertices } = mesh
  const fail = (what: string): never => { throw new Error(`The working mesh is broken: ${what}.`) }
  const cornersAt = new Uint32Array(vertices)
  for (let t = 0; t < triangles; t++) {
    const c = t * 3, a = tv[c], b = tv[c + 1], d = tv[c + 2]
    if (a < 0 || b < 0 || d < 0) {
      if (a >= 0 || b >= 0 || d >= 0) fail(`triangle ${t} is half dead (${a}, ${b}, ${d})`)
      for (let k = 0; k < 3; k++) if (op[c + k] >= 0) fail(`dead triangle ${t} is still linked at corner ${c + k}`)
      continue
    }
    if (a === b || b === d || d === a) fail(`triangle ${t} has a vertex twice (${a}, ${b}, ${d})`)
    for (let k = 0; k < 3; k++) {
      const at = c + k, v = tv[at], o = op[at]
      if (v >= vertices) fail(`corner ${at} is at vertex ${v}, and there are ${vertices}`)
      cornersAt[v]++
      if (o < 0) continue
      if (o >= triangles * 3 || tv[o] < 0) fail(`corner ${at} is linked to corner ${o} of a dead triangle`)
      if (op[o] !== at) fail(`op is not mutual: op[${at}] = ${o}, op[${o}] = ${op[o]}`)
      if (tv[next(at)] !== tv[prev(o)] || tv[prev(at)] !== tv[next(o)]) {
        fail(`corners ${at} and ${o} do not agree on their edge: ${tv[next(at)]} to ${tv[prev(at)]} against ${
          tv[next(o)]} to ${tv[prev(o)]}`)
      }
    }
  }
  for (let v = 0; v < vertices; v++) {
    const c = vc[v]
    if (c < 0) {
      if (cornersAt[v] > 0) fail(`vc is dead: vertex ${v} has ${cornersAt[v]} corners and vc ${c}`)
      continue
    }
    if (c >= triangles * 3 || tv[c] !== v) {
      fail(`vc is dead: vc[${v}] = ${c}, which is a corner of vertex ${c < tv.length ? tv[c] : -1}`)
    }
    let around = 0
    walk(op, c, at => {
      if (tv[at] !== v) fail(`the fan of vertex ${v} passes corner ${at} of vertex ${tv[at]}`)
      if (++around > cornersAt[v]) fail(`the fan of vertex ${v} does not close`)
    })
    if (around !== cornersAt[v]) fail(`vertex ${v} has ${cornersAt[v]} corners, and ${around} of them in its fan`)
  }
}
