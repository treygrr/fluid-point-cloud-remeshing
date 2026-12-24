// The rebuild (docs/DESIGN.md): from the film at rest to a mesh of quads only. Anchors that surface tension
// has brought together become one vertex, every hold is a vertex, and every square whose four anchors became four
// vertices is a face. Where the film has a flaw, where squares overlap or leave a gap, the join of the vertices fills
// in: it makes quads only on the surface of the model from any vertices (join.ts).
import { SurfaceHit } from '../source'
import { Cloud, K, KIND, NO_ORIGIN, type Joined, type RunContext } from './contract'
import { readCross } from './cross'
import { PointGrid } from './grid'
import { join } from './join'
import type { Film, Holds } from './tension'

/** Anchors of spheres that are not connected there, and lie this near to each other, are one vertex all the same, in
 *  sides of a square; and two vertices that come to lie this near to each other are one, whatever they are of. */
export const WELD = { REACH: 0.45, SAME: 0.3 } as const

const FACING = { minDot: K.COMPATIBLE }

export interface Welded {
  /** The vertices, as a cloud that the join takes: the holds first, then the anchors. */
  vertices: Cloud
  /** Four per sphere: the vertex that each of its anchors became. */
  corner: Int32Array
  /** The squares whose four anchors became four vertices, each twice, once per diagonal: what the join pairs first. */
  squares: Uint32Array
  /** How many anchors are in a vertex with 1, 2, 3, 4 and more anchors (index 0 to 4), and on holds (index 5). */
  bonds: number[]
}

export function weld(ctx: RunContext, cloud: Cloud, holds: Holds, film: Film): Welded {
  const spheres = cloud.count, total = spheres * 4, { anchors, held, knot, knots } = film, sizes = cloud.sizes
  const hit = new SurfaceHit(), { field } = ctx

  // The anchors as the film has them: the spheres that are connected around a corner share one. Those that are on
  // no hold are the places for vertices.
  const at = new Float32Array(knots * 3), wide = new Float32Array(knots), shared = new Uint16Array(knots)
  const lean = new Float32Array(knots * 3), onHold = new Uint8Array(knots), first = new Uint32Array(knots + 1)
  let widest = 0
  for (let a = 0; a < total; a++) {
    const k = knot[a], s = (a >> 2) * 3
    if (held[a] >= 0) onHold[k] = 1
    at[k * 3] = anchors[a * 3]; at[k * 3 + 1] = anchors[a * 3 + 1]; at[k * 3 + 2] = anchors[a * 3 + 2]
    wide[k] += sizes[a >> 2]; shared[k]++
    lean[k * 3] += cloud.normals[s]; lean[k * 3 + 1] += cloud.normals[s + 1]; lean[k * 3 + 2] += cloud.normals[s + 2]
    first[k + 1]++
    widest = Math.max(widest, sizes[a >> 2])
  }
  for (let k = 0; k < knots; k++) { wide[k] /= Math.max(1, shared[k]); first[k + 1] += first[k] }
  // The spheres of every anchor.
  const of = new Uint32Array(total), filled = new Uint32Array(knots)
  for (let a = 0; a < total; a++) { const k = knot[a]; of[first[k] + filled[k]++] = a >> 2 }

  // Where the film is not connected, anchors of different spheres still come to lie together: those are one vertex
  // too. Two anchors of one sphere are never made one for being near: that would take a side from its square.
  const grid = new PointGrid()
  grid.build(at, knots, Math.max(WELD.REACH * widest, 1e-12))
  const order = Uint32Array.from({ length: knots }, (_, k) => k).sort((a, b) => shared[b] - shared[a] || a - b)
  const cluster = new Int32Array(knots).fill(-1), centre: number[] = [], members: number[] = [], side: number[] = []
  const nx: number[] = [], ny: number[] = [], nz: number[] = [], inside = new Set<number>()
  for (const k of order) {
    if (cluster[k] >= 0 || onHold[k]) continue
    const id = members.length
    let x = 0, y = 0, z = 0, n = 0, h = 0, ax = 0, ay = 0, az = 0
    inside.clear()
    const take = (j: number): void => {
      cluster[j] = id
      const w = shared[j]
      x += w * at[j * 3]; y += w * at[j * 3 + 1]; z += w * at[j * 3 + 2]; h += w * wide[j]; n += w
      ax += lean[j * 3]; ay += lean[j * 3 + 1]; az += lean[j * 3 + 2]
      for (let e = first[j]; e < first[j + 1]; e++) inside.add(of[e])
    }
    take(k)
    grid.around(at[k * 3], at[k * 3 + 1], at[k * 3 + 2], WELD.REACH * widest, j => {
      if (cluster[j] >= 0 || onHold[j]) return
      const d = Math.hypot(at[k * 3] - at[j * 3], at[k * 3 + 1] - at[j * 3 + 1], at[k * 3 + 2] - at[j * 3 + 2])
      const reach = (wide[k] + wide[j]) / 2
      if (d > WELD.REACH * reach) return
      if (d > WELD.SAME * reach) for (let e = first[j]; e < first[j + 1]; e++) if (inside.has(of[e])) return
      take(j)
    })
    centre.push(x / n, y / n, z / n); members.push(n); side.push(h / n)
    const l = Math.hypot(ax, ay, az) || 1
    nx.push(ax / l); ny.push(ay / l); nz.push(az / l)
  }

  // The vertices: every hold, then every such place that does not lie on an earlier one.
  const H = holds.count, vertices = new Cloud(), rowOf = new Int32Array(members.length).fill(-1)
  const px: number[] = [], sz: number[] = []
  for (let i = 0; i < H; i++) { px.push(holds.positions[i * 3], holds.positions[i * 3 + 1], holds.positions[i * 3 + 2]); sz.push(holds.sizes[i]) }
  const placed = new PointGrid()
  placed.build(Float32Array.from(px), H, Math.max(widest, 1e-12))
  const landed: { x: number; y: number; z: number; nx: number; ny: number; nz: number; triangle: number; u: number; v: number; w: number }[] = []
  for (let c = 0; c < members.length; c++) {
    let x = centre[c * 3], y = centre[c * 3 + 1], z = centre[c * 3 + 2], normal = [nx[c], ny[c], nz[c]], triangle = -1, u = 1, v = 0, w = 0
    if (field.closestFacing(x, y, z, nx[c], ny[c], nz[c], hit, FACING)) {
      x = hit.x; y = hit.y; z = hit.z; normal = [hit.nx, hit.ny, hit.nz]; triangle = hit.triangle; u = hit.u; v = hit.v; w = hit.w
    }
    let same = -1, least = WELD.SAME * side[c]
    placed.around(x, y, z, WELD.SAME * side[c], r => {
      const d = Math.hypot(px[r * 3] - x, px[r * 3 + 1] - y, px[r * 3 + 2] - z)
      if (d < least) { least = d; same = r }
    })
    if (same >= 0) { rowOf[c] = same; continue }
    rowOf[c] = sz.length
    placed.add(sz.length, x, y, z)
    px.push(x, y, z); sz.push(side[c])
    landed.push({ x, y, z, nx: normal[0], ny: normal[1], nz: normal[2], triangle, u, v, w })
  }

  const rows = sz.length
  vertices.resize(rows)
  vertices.scale = cloud.scale
  for (let r = 0; r < rows; r++) {
    const o = r * 3
    vertices.positions[o] = vertices.starts[o] = px[o]; vertices.positions[o + 1] = vertices.starts[o + 1] = px[o + 1]
    vertices.positions[o + 2] = vertices.starts[o + 2] = px[o + 2]
    vertices.sizes[r] = sz[r]
    vertices.origins[r] = NO_ORIGIN
    vertices.lineEdge[r] = -1; vertices.lineVertex[r] = -1
    let normal: number[]
    if (r < H) {
      normal = [holds.normals[o], holds.normals[o + 1], holds.normals[o + 2]]
      vertices.kinds[r] = holds.kinds[r]
      vertices.lineEdge[r] = holds.edge[r]; vertices.lineAt[r] = holds.at[r]; vertices.lineVertex[r] = holds.vertex[r]
      field.closest(px[o], px[o + 1], px[o + 2], hit)
    } else {
      const l = landed[r - H]
      normal = [l.nx, l.ny, l.nz]
      vertices.kinds[r] = KIND.FREE
      hit.x = l.x; hit.y = l.y; hit.z = l.z; hit.triangle = l.triangle; hit.u = l.u; hit.v = l.v; hit.w = l.w
      if (l.triangle < 0) field.closest(l.x, l.y, l.z, hit)
    }
    vertices.triangles[r] = hit.triangle
    for (let k = 0; k < 3; k++) vertices.normals[o + k] = normal[k]
    readCross(field, ctx.cross, hit, normal[0], normal[1], normal[2], vertices.axes, o)
  }

  // Which vertex every anchor became, and the squares that are whole.
  const corner = new Int32Array(total).fill(-1), bonds = [0, 0, 0, 0, 0, 0], inVertex = new Uint16Array(rows)
  for (let a = 0; a < total; a++) {
    corner[a] = held[a] >= 0 ? held[a] : rowOf[cluster[knot[a]]]
    inVertex[corner[a]]++
  }
  for (let a = 0; a < total; a++) bonds[held[a] >= 0 ? 5 : Math.min(4, inVertex[corner[a]] - 1)]++
  const squares: number[] = []
  for (let i = 0; i < spheres; i++) {
    const [a, b, c, d] = [corner[i * 4], corner[i * 4 + 1], corner[i * 4 + 2], corner[i * 4 + 3]]
    if (a === b || a === c || a === d || b === c || b === d || c === d) continue
    squares.push(a, b, c, d, b, c, d, a)
  }
  return { vertices, corner, squares: Uint32Array.from(squares), bonds }
}

/** The quads: yields the name of each stage as the join does. */
export function* rebuild(ctx: RunContext, welded: Welded): Generator<string, Joined> {
  return yield* join(ctx, welded.vertices, welded.squares)
}
