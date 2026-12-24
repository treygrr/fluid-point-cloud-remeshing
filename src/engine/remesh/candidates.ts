// The vertices a cloud may start on (docs/DESIGN.md, section 2.2): every vertex of the model and, with Fill Long Gaps
// on, the vertices that are put along its long edges and across its long faces at the model's own typical spacing.
// They count as vertices of the model. With them come their graph (who is whose neighbour: all that the rank looks
// at), the area of the model that belongs to each, the mesh G that joining works on, and their tie to the field
// surface F.
//
// "Long" is measured in typical edges of the model, never in percent of its size. The longest edge of two flat
// triangles is their diagonal: alone it makes no face long, and its points are offered last, so a long face is filled
// with the grid of the faces around it and not along its diagonals.
import { SurfaceHit, type PreparedSource } from '../source'
import { tessellate } from '../source/tessellate'
import { K, type BuildCandidates, type Candidates, type FieldSurface, type Tessellation } from './contract'
import { PointGrid } from './grid'

/** The bits of Candidates.edgeKind. */
export const EDGE = { SHARP: 1, DIAGONAL: 2, LONG: 4 } as const

/** A graph in rows: the neighbours of vertex v are adj[adjStart[v] .. adjStart[v + 1] - 1], rising, none twice. */
export interface Graph { adjStart: Uint32Array; adj: Uint32Array }

/** The graph of `pairs` pairs (a[k], b[k]) over `count` vertices. A pair of a vertex with itself is left out, and a
 *  pair that comes more than once counts once. */
export function graphOf(count: number, a: Uint32Array, b: Uint32Array, pairs: number): Graph {
  const start = new Uint32Array(count + 1)
  for (let k = 0; k < pairs; k++) if (a[k] !== b[k]) { start[a[k] + 1]++; start[b[k] + 1]++ }
  for (let v = 0; v < count; v++) start[v + 1] += start[v]
  const rows = new Uint32Array(start[count]), fill = start.slice(0, count)
  for (let k = 0; k < pairs; k++) {
    if (a[k] === b[k]) continue
    rows[fill[a[k]]++] = b[k]
    rows[fill[b[k]]++] = a[k]
  }
  // Every row is sorted and its doubles are dropped; what stays is moved up to close the holes.
  const adjStart = new Uint32Array(count + 1)
  let kept = 0
  for (let v = 0; v < count; v++) {
    const from = start[v], to = start[v + 1]
    if (to - from > 16) rows.subarray(from, to).sort()
    else {
      for (let i = from + 1; i < to; i++) {
        const x = rows[i]
        let j = i
        while (j > from && rows[j - 1] > x) { rows[j] = rows[j - 1]; j-- }
        rows[j] = x
      }
    }
    for (let i = from; i < to; i++) if (i === from || rows[i] !== rows[i - 1]) rows[kept++] = rows[i]
    adjStart[v + 1] = kept
  }
  return { adjStart, adj: rows.slice(0, kept) }
}

/** A field of F at a candidate: read from its three vertices of F with their weights. At a vertex of the model it is
 *  the value of that vertex, bit for bit. */
export function atCandidate(candidates: Candidates, values: Float32Array, v: number): number {
  const o = v * 3, corner = candidates.fieldCorner, weight = candidates.fieldWeight
  return weight[o] * values[corner[o]] + weight[o + 1] * values[corner[o + 1]] + weight[o + 2] * values[corner[o + 2]]
}

/** The candidates before they are tied to F: the rows, their graph, and the area of the model each stands for. */
interface Rows {
  count: number
  positions: Float32Array
  normals: Float32Array
  kinds: Uint8Array
  areas: Float64Array
  graph: Graph
  mesh: Tessellation
  meshVertex: Uint32Array
  gapTriangle: Uint8Array
}

export const buildCandidates: BuildCandidates = (source, field, fillGaps, gapLength) => {
  const { edges, positions: p, vertexCount } = source
  const longFrom = Math.max(gapLength, K.GAP_LENGTH_MIN)

  const lengths = new Float64Array(edges.count)
  for (let e = 0; e < edges.count; e++) {
    const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
    lengths[e] = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2])
  }
  // The typical edge: the one in the middle when all are sorted by length.
  const typicalEdge = edges.count > 0 ? lengths.slice().sort()[edges.count >> 1] : 0
  let fillEdge = Math.min(typicalEdge, K.TYPICAL_CAP * source.diagonal), budgetScale = 1

  const areas = triangleAreas(source)
  const edgeKind = sharpAndDiagonal(source, lengths)
  let long = markLong(source, lengths, edgeKind, longFrom * fillEdge)

  // The budget: a fill that would add far more vertices than the model has is made coarser.
  if (fillGaps && long > 0) {
    let areaLong = 0, lengthLong = 0
    for (let t = 0; t < source.triangleCount; t++) if (isLong(edges.ofTriangle, edgeKind, t)) areaLong += areas[t]
    for (let e = 0; e < edges.count; e++) {
      if ((edgeKind[e] & EDGE.LONG) !== 0 && (edgeKind[e] & EDGE.DIAGONAL) === 0) lengthLong += lengths[e]
    }
    const byArea = areaLong / (fillEdge * fillEdge), byLength = lengthLong / fillEdge
    const most = Math.max(vertexCount, K.FILL_BUDGET), asked = Math.max(byArea, byLength)
    if (asked > most) {
      budgetScale = byLength > byArea ? asked / most : Math.sqrt(asked / most)
      fillEdge *= budgetScale
      long = markLong(source, lengths, edgeKind, longFrom * fillEdge)
    }
  }

  const rows = fillGaps && long > 0
    ? fillRows(source, lengths, edgeKind, fillEdge)
    : modelRows(source, edgeKind, areas, longFrom * fillEdge)
  const { count, graph } = rows
  const smoothed = smoothAreas(rows.areas, graph, fillEdge * fillEdge)
  const spacing = new Float32Array(count)
  for (let v = 0; v < count; v++) spacing[v] = Math.sqrt(smoothed[v])

  // The tie to F: a vertex of the model is the vertex of F with the same id; a filled vertex is looked up once.
  const fieldCorner = new Uint32Array(count * 3), fieldWeight = new Float32Array(count * 3)
  const hit = new SurfaceHit(), at = rows.positions
  for (let v = 0; v < count; v++) {
    const o = v * 3
    if (v < vertexCount) {
      fieldCorner[o] = fieldCorner[o + 1] = fieldCorner[o + 2] = v
      fieldWeight[o] = 1
      continue
    }
    field.closest(at[o], at[o + 1], at[o + 2], hit)
    const corner = hit.triangle * 3
    fieldCorner[o] = field.indices[corner]; fieldCorner[o + 1] = field.indices[corner + 1]
    fieldCorner[o + 2] = field.indices[corner + 2]
    fieldWeight[o] = hit.u; fieldWeight[o + 1] = hit.v; fieldWeight[o + 2] = hit.w
  }
  const { nearest, along } = nearestAlong(field, count, at, fieldCorner)

  return {
    count, modelVertices: vertexCount, filled: count - vertexCount,
    positions: rows.positions, normals: rows.normals, kinds: rows.kinds,
    areas: Float32Array.from(smoothed), spacing, adjStart: graph.adjStart, adj: graph.adj,
    mesh: rows.mesh, meshVertex: rows.meshVertex, edgeKind, gapTriangle: rows.gapTriangle,
    fieldCorner, fieldWeight, nearest, along,
    typicalEdge, fillEdge, budgetScale,
  }
}

function triangleAreas(source: PreparedSource): Float64Array {
  const { positions: p, indices, triangleCount } = source, areas = new Float64Array(triangleCount)
  for (let t = 0; t < triangleCount; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    areas[t] = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
  }
  return areas
}

/** Per model edge: sharp (other than two triangles, or bent by more than 30 degrees), or a diagonal (the strictly
 *  longest edge of both of its two triangles, which lie flat against each other). */
function sharpAndDiagonal(source: PreparedSource, lengths: Float64Array): Uint8Array {
  const { edges, faceNormals: n } = source, of = edges.ofTriangle, kind = new Uint8Array(edges.count)
  const longestOf = (t: number): number => {
    const e0 = of[t * 3], e1 = of[t * 3 + 1], e2 = of[t * 3 + 2]
    if (lengths[e0] > lengths[e1] && lengths[e0] > lengths[e2]) return e0
    if (lengths[e1] > lengths[e0] && lengths[e1] > lengths[e2]) return e1
    if (lengths[e2] > lengths[e0] && lengths[e2] > lengths[e1]) return e2
    return -1
  }
  for (let e = 0; e < edges.count; e++) {
    if (edges.uses[e] !== 2) { kind[e] = EDGE.SHARP; continue }
    const s = edges.triangles[e * 2], t = edges.triangles[e * 2 + 1]
    const dot = n[s * 3] * n[t * 3] + n[s * 3 + 1] * n[t * 3 + 1] + n[s * 3 + 2] * n[t * 3 + 2]
    if (dot < K.SHARP_COS) kind[e] = EDGE.SHARP
    else if (dot > K.FLAT_DOT && longestOf(s) === e && longestOf(t) === e) kind[e] = EDGE.DIAGONAL
  }
  return kind
}

/** Sets the long bit of every edge anew and returns how many have it. An edge that is no diagonal is long when it is
 *  longer than `limit`; a diagonal only if, besides, one of its two triangles has such an edge. */
function markLong(source: PreparedSource, lengths: Float64Array, kind: Uint8Array, limit: number): number {
  const { edges } = source, of = edges.ofTriangle
  let long = 0
  if (!(limit > 0)) limit = Infinity
  for (let e = 0; e < edges.count; e++) {
    kind[e] &= ~EDGE.LONG
    if ((kind[e] & EDGE.DIAGONAL) === 0 && lengths[e] > limit) { kind[e] |= EDGE.LONG; long++ }
  }
  for (let e = 0; e < edges.count; e++) {
    if ((kind[e] & EDGE.DIAGONAL) === 0 || !(lengths[e] > limit)) continue
    for (let side = 0; side < 2 && (kind[e] & EDGE.LONG) === 0; side++) {
      const t = edges.triangles[e * 2 + side]
      for (let c = 0; c < 3; c++) {
        const other = kind[of[t * 3 + c]]
        if ((other & EDGE.LONG) !== 0 && (other & EDGE.DIAGONAL) === 0) { kind[e] |= EDGE.LONG; long++; break }
      }
    }
  }
  return long
}

/** A triangle is long if one of its edges is. */
function isLong(ofTriangle: Uint32Array, kind: Uint8Array, t: number): boolean {
  return ((kind[ofTriangle[t * 3]] | kind[ofTriangle[t * 3 + 1]] | kind[ofTriangle[t * 3 + 2]]) & EDGE.LONG) !== 0
}

/** Nothing is filled: the candidates are the vertices of the model and G is the model itself. A long face belongs to
 *  nobody: its edges are not in the graph, and a vertex beside it has the area it would have if the faces that are
 *  not long went all the way round it. `gap` is the area of a vertex that has long faces only. */
function modelRows(source: PreparedSource, edgeKind: Uint8Array, triangleArea: Float64Array, gap: number): Rows {
  const { edges, positions: p, indices, vertexCount, triangleCount } = source
  const gapTriangle = new Uint8Array(triangleCount)
  let gaps = 0
  for (let t = 0; t < triangleCount; t++) if (isLong(edges.ofTriangle, edgeKind, t)) { gapTriangle[t] = 1; gaps++ }

  const areas = new Float64Array(vertexCount)
  if (gaps === 0) {
    for (let c = 0; c < indices.length; c++) areas[indices[c]] += triangleArea[(c / 3) | 0] / 3
  } else {
    // The angle that the triangles take up at each vertex: all of them, and those that are not long.
    const all = new Float64Array(vertexCount), own = new Float64Array(vertexCount)
    for (let t = 0; t < triangleCount; t++) {
      for (let c = 0; c < 3; c++) {
        const v = indices[t * 3 + c], a = v * 3
        const b = indices[t * 3 + (c + 1) % 3] * 3, d = indices[t * 3 + (c + 2) % 3] * 3
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
        const vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2]
        const angle = Math.atan2(
          Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx), ux * vx + uy * vy + uz * vz)
        all[v] += angle
        if (gapTriangle[t] === 0) { own[v] += angle; areas[v] += triangleArea[t] / 3 }
      }
    }
    for (let v = 0; v < vertexCount; v++) areas[v] = own[v] > 0 ? (areas[v] * all[v]) / own[v] : gap * gap
  }

  const a = new Uint32Array(edges.count), b = new Uint32Array(edges.count)
  let pairs = 0
  for (let e = 0; e < edges.count; e++) {
    if ((edgeKind[e] & EDGE.LONG) !== 0) continue
    a[pairs] = edges.vertices[e * 2]; b[pairs++] = edges.vertices[e * 2 + 1]
  }
  const meshVertex = new Uint32Array(vertexCount)
  for (let v = 0; v < vertexCount; v++) meshVertex[v] = v
  const parent = new Uint32Array(triangleCount), childStart = new Uint32Array(triangleCount + 1)
  for (let t = 0; t < triangleCount; t++) parent[t] = childStart[t] = t
  childStart[triangleCount] = triangleCount
  return {
    count: vertexCount, positions: p, normals: source.vertexNormals, kinds: new Uint8Array(vertexCount), areas,
    graph: graphOf(vertexCount, a, b, pairs),
    mesh: {
      positions: p, indices, parent, childStart, sourceVertices: vertexCount,
      edgeStart: new Uint32Array(edges.count).fill(vertexCount), edgeSegments: new Uint32Array(edges.count).fill(1),
    },
    meshVertex, gapTriangle,
  }
}

/** The long edges and faces are cut at the spacing `fillEdge`, which gives G, and of G's new vertices those are taken
 *  as candidates that keep their distance from the ones taken before them. */
function fillRows(source: PreparedSource, lengths: Float64Array, edgeKind: Uint8Array, fillEdge: number): Rows {
  const { edges, positions: p, indices, vertexCount, faceNormals } = source
  const segments = new Uint32Array(edges.count).fill(1), target = new Float64Array(edges.count).fill(Infinity)
  for (let e = 0; e < edges.count; e++) {
    if ((edgeKind[e] & EDGE.LONG) === 0) continue
    segments[e] = Math.max(1, Math.round(lengths[e] / fillEdge))
    if (segments[e] > 1) target[e] = lengths[e] / segments[e]
  }
  const mesh = tessellate(p, indices, edges, segments, target)
  const g = mesh.positions, gi = mesh.indices, total = g.length / 3, pieces = gi.length / 3

  // What each new vertex is offered as: 0 on a long sharp edge, 1 on another long edge that is no diagonal, 2 inside
  // a face, 3 on a diagonal. With it the distance it must keep, and its normal: on an edge the mean of the edge's
  // faces, inside a face the normal of that face.
  const offered = new Uint8Array(total).fill(2), keep = new Float64Array(total).fill(K.EXCLUDE * fillEdge)
  const normals = new Float32Array(total * 3)
  normals.set(source.vertexNormals)
  const shortest = new Float64Array(vertexCount).fill(Infinity)
  for (let e = 0; e < edges.count; e++) {
    const a = edges.vertices[e * 2], b = edges.vertices[e * 2 + 1]
    if (lengths[e] < shortest[a]) shortest[a] = lengths[e]
    if (lengths[e] < shortest[b]) shortest[b] = lengths[e]
  }
  for (let e = 0; e < edges.count; e++) {
    const n = mesh.edgeSegments[e]
    if (n < 2) continue
    const s = edges.triangles[e * 2] * 3, t = edges.triangles[e * 2 + 1] * 3
    let nx = faceNormals[s], ny = faceNormals[s + 1], nz = faceNormals[s + 2]
    if (t >= 0) {
      const mx = nx + faceNormals[t], my = ny + faceNormals[t + 1], mz = nz + faceNormals[t + 2]
      const l = Math.hypot(mx, my, mz)
      if (l > 1e-6) { nx = mx / l; ny = my / l; nz = mz / l }
    }
    const diagonal = (edgeKind[e] & EDGE.DIAGONAL) !== 0
    const as = (edgeKind[e] & EDGE.SHARP) !== 0 ? 0 : diagonal ? 3 : 1
    const distance = K.EXCLUDE * (diagonal
      ? fillEdge : Math.min(fillEdge, shortest[edges.vertices[e * 2]], shortest[edges.vertices[e * 2 + 1]]))
    for (let v = mesh.edgeStart[e], end = v + n - 1; v < end; v++) {
      offered[v] = as
      keep[v] = distance
      normals[v * 3] = nx; normals[v * 3 + 1] = ny; normals[v * 3 + 2] = nz
    }
  }
  for (let t = 0; t < pieces; t++) {
    const face = mesh.parent[t] * 3
    for (let c = 0; c < 3; c++) {
      const v = gi[t * 3 + c]
      if (v < vertexCount || offered[v] !== 2) continue
      normals[v * 3] = faceNormals[face]; normals[v * 3 + 1] = faceNormals[face + 1]
      normals[v * 3 + 2] = faceNormals[face + 2]
    }
  }

  // Greedy: every vertex of the model is taken. A new vertex is refused if one that was taken lies nearer than the
  // distance it must keep, on the same side of the model.
  const taken = new Uint8Array(total).fill(1, 0, vertexCount)
  const grid = new PointGrid()
  grid.build(g, vertexCount, K.EXCLUDE * fillEdge)
  let x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0, limit = 0, refused = false
  const tooNear = (j: number): boolean => {
    const o = j * 3, dx = g[o] - x, dy = g[o + 1] - y, dz = g[o + 2] - z
    if (dx * dx + dy * dy + dz * dz >= limit) return false
    if (normals[o] * nx + normals[o + 1] * ny + normals[o + 2] * nz <= K.OTHER_SIDE_DOT) return false
    refused = true
    return true
  }
  let count = vertexCount
  for (let as = 0; as < 4; as++) {
    for (let v = vertexCount; v < total; v++) {
      if (offered[v] !== as) continue
      const o = v * 3
      x = g[o]; y = g[o + 1]; z = g[o + 2]
      nx = normals[o]; ny = normals[o + 1]; nz = normals[o + 2]
      limit = keep[v] * keep[v]
      refused = false
      grid.around(x, y, z, keep[v], tooNear)
      if (refused) continue
      taken[v] = 1
      count++
      grid.add(v, x, y, z)
    }
  }

  // The rows: the vertices of the model, then the new ones that were taken, in rising id of G.
  const positions = new Float32Array(count * 3), rowNormals = new Float32Array(count * 3)
  const kinds = new Uint8Array(count), meshVertex = new Uint32Array(count)
  // Every vertex of G stands for a candidate: itself, or the lowest one that its neighbours stand for.
  const stands = new Int32Array(total).fill(-1)
  for (let v = 0, row = 0; v < total; v++) {
    if (taken[v] === 0) continue
    for (let k = 0; k < 3; k++) { positions[row * 3 + k] = g[v * 3 + k]; rowNormals[row * 3 + k] = normals[v * 3 + k] }
    kinds[row] = v < vertexCount ? 0 : offered[v] === 0 ? 1 : offered[v] === 1 ? 2 : 3
    meshVertex[row] = v
    stands[v] = row++
  }
  const best = new Int32Array(total)
  for (let open = total - count; open > 0;) {
    best.fill(-1)
    for (let c = 0; c < gi.length; c++) {
      const a = gi[c], b = gi[c % 3 === 2 ? c - 2 : c + 1]
      if (stands[a] < 0 && stands[b] >= 0 && (best[a] < 0 || stands[b] < best[a])) best[a] = stands[b]
      if (stands[b] < 0 && stands[a] >= 0 && (best[b] < 0 || stands[a] < best[b])) best[b] = stands[a]
    }
    let found = 0
    for (let v = vertexCount; v < total; v++) if (stands[v] < 0 && best[v] >= 0) { stands[v] = best[v]; found++ }
    if (found === 0) break
    open -= found
  }

  // Two candidates are neighbours when an edge of G joins vertices that stand for them, and every triangle of G
  // gives a third of its area to the candidate of each corner.
  const a = new Uint32Array(gi.length), b = new Uint32Array(gi.length), areas = new Float64Array(count)
  let pairs = 0
  for (let t = 0; t < pieces; t++) {
    const c = t * 3, i = gi[c] * 3, j = gi[c + 1] * 3, k = gi[c + 2] * 3
    const ux = g[j] - g[i], uy = g[j + 1] - g[i + 1], uz = g[j + 2] - g[i + 2]
    const vx = g[k] - g[i], vy = g[k + 1] - g[i + 1], vz = g[k + 2] - g[i + 2]
    const third = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6
    for (let s = 0; s < 3; s++) {
      const from = stands[gi[c + s]], to = stands[gi[c + (s + 1) % 3]]
      if (from >= 0) areas[from] += third
      if (from >= 0 && to >= 0 && from !== to) { a[pairs] = from; b[pairs++] = to }
    }
  }
  return {
    count, positions, normals: rowNormals, kinds, areas, graph: graphOf(count, a, b, pairs), mesh, meshVertex,
    gapTriangle: new Uint8Array(source.triangleCount),
  }
}

/** Twice: every candidate takes the mean area of itself and its neighbours, and all are scaled so that their sum
 *  stays what it was. An area that is nothing becomes `least`, so that no candidate is without a size. */
function smoothAreas(areas: Float64Array, graph: Graph, least: number): Float64Array {
  const count = areas.length, { adjStart, adj } = graph
  let total = 0
  for (let v = 0; v < count; v++) total += areas[v]
  const once = new Float64Array(count), twice = new Float64Array(count)
  for (let pass = 0; pass < 2; pass++) {
    const from = pass === 0 ? areas : once, to = pass === 0 ? once : twice
    let sum = 0
    for (let v = 0; v < count; v++) {
      let around = from[v]
      for (let i = adjStart[v]; i < adjStart[v + 1]; i++) around += from[adj[i]]
      to[v] = around / (adjStart[v + 1] - adjStart[v] + 1)
      sum += to[v]
    }
    const scale = sum > 0 ? total / sum : 1
    for (let v = 0; v < count; v++) to[v] *= scale
  }
  for (let v = 0; v < count; v++) if (!(twice[v] > 0)) twice[v] = least > 0 ? least : 1
  return twice
}

/** For every vertex of F the candidate that is nearest along the edges of F, and how far that is. A candidate
 *  starts at its three vertices of F, at their distance from it; of two equally near the lower row wins. */
function nearestAlong(
  field: FieldSurface, count: number, positions: Float32Array, fieldCorner: Uint32Array,
): { nearest: Uint32Array; along: Float32Array } {
  const vertices = field.vertexCount, f = field.positions, { adjStart, adj, adjLength } = field
  const far = new Float64Array(vertices).fill(Infinity), nearest = new Uint32Array(vertices)
  for (let row = 0; row < count; row++) {
    for (let k = 0; k < 3; k++) {
      const x = fieldCorner[row * 3 + k], a = x * 3, b = row * 3
      const d = Math.hypot(f[a] - positions[b], f[a + 1] - positions[b + 1], f[a + 2] - positions[b + 2])
      if (d < far[x]) { far[x] = d; nearest[x] = row }
    }
  }

  // A heap of the vertices that are reached and not done, the nearest on top; `where` is the place of each in it.
  const heap = new Int32Array(vertices), where = new Int32Array(vertices).fill(-1)
  let size = 0
  const before = (a: number, b: number): boolean =>
    far[a] < far[b] || (far[a] === far[b] && (nearest[a] < nearest[b] || (nearest[a] === nearest[b] && a < b)))
  const up = (at: number): void => {
    const v = heap[at]
    while (at > 0) {
      const above = (at - 1) >> 1
      if (!before(v, heap[above])) break
      heap[at] = heap[above]; where[heap[at]] = at
      at = above
    }
    heap[at] = v; where[v] = at
  }
  const down = (at: number): void => {
    const v = heap[at]
    for (;;) {
      let child = 2 * at + 1
      if (child >= size) break
      if (child + 1 < size && before(heap[child + 1], heap[child])) child++
      if (!before(heap[child], v)) break
      heap[at] = heap[child]; where[heap[at]] = at
      at = child
    }
    heap[at] = v; where[v] = at
  }
  for (let x = 0; x < vertices; x++) if (far[x] < Infinity) { heap[size] = x; up(size++) }
  const done = new Uint8Array(vertices)
  while (size > 0) {
    const v = heap[0], last = heap[--size]
    done[v] = 1
    if (size > 0) { heap[0] = last; down(0) }
    for (let i = adjStart[v]; i < adjStart[v + 1]; i++) {
      const u = adj[i]
      if (done[u] === 1) continue
      const d = far[v] + adjLength[i]
      if (!(d < far[u] || (d === far[u] && nearest[v] < nearest[u]))) continue
      const fresh = far[u] === Infinity
      far[u] = d; nearest[u] = nearest[v]
      if (fresh) { heap[size] = u; up(size++) } else up(where[u])
    }
  }
  return { nearest, along: Float32Array.from(far) }
}
