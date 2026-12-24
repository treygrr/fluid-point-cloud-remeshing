// Cut, insert, label, collapse, flip (docs/DESIGN.md, section 2.11): from the cloud at rest to the triangle mesh whose
// vertices are the rows of the cloud.
//
// The working mesh starts as G, cut into an oriented manifold. Every row of the cloud, cube or added place, becomes a
// vertex of it, a source: it takes over a vertex that lies where it is, or the edge or the triangle under it is cut
// at it. Every other vertex is given the source that is nearest to it along the edges, and is collapsed into it
// wherever the link conditions allow. Then edges are flipped where that makes the triangles rounder. An edge of G
// between two held cubes that lie exactly on its two vertices is never flipped: where the cloud is held on the
// vertices, the mesh stays the one it was, so that a cloud of every vertex gives the model's own triangles.
//
// None of these steps changes the surface: cutting an edge or a triangle does not, a collapse under the link
// conditions does not, and a flip onto an edge that was not there does not. So the triangles that come out have the
// parts, handles, borders and winding of the model, wherever the cubes are.
import { SurfaceHit } from '../source'
import { K, KIND, type Cloud, type RunContext, type Triangulate, type WorkMesh } from './contract'
import { PointGrid } from './grid'
import { seamPairs } from './seams'
import { buildWorkMesh, next, prev } from './table'

const STAGE = 'Joining into Quads'
/** At most this many points are added on the seams to make the sides of them even. */
const EVEN_MOST = 128

/** A source whose least weight in its piece is no more than this lies on an edge of the piece, or beyond it: that
 *  edge is cut at it, not the piece. Cutting the piece would leave a triangle without area along the edge. */
const ON_EDGE = 1e-4
/** A source whose triangle of F puts it this far outside every piece, by its least weight, is looked up on the
 *  surface. */
const OUTSIDE = -1e-2

export const triangulate: Triangulate = function* (ctx, cloud) {
  yield STAGE
  const work = new Work(roomForParts(tableOf(ctx, cloud), cloud.rows))
  yield STAGE
  const vertexOf = insertSources(ctx, cloud, work)
  const chains = chainsOf(ctx, cloud, work, vertexOf)
  yield STAGE
  const labels = labelVertices(work, cloud.rows, vertexOf)
  yield STAGE
  collapseVertices(work, labels)
  // A source is where its row is only now: until here every vertex was where G has it.
  const { pos } = work, p = cloud.positions
  for (let i = 0; i < cloud.rows; i++) {
    const v = vertexOf[i] * 3, o = i * 3
    if (v < 0) continue
    pos[v] = p[o]; pos[v + 1] = p[o + 1]; pos[v + 2] = p[o + 2]
  }
  yield STAGE
  const drawn = seamEdges(seamPairs(ctx, cloud), vertexOf), follow = drawn.length > 0 ? withPairs(work, chains, drawn) : chains
  const normals = normalsOf(ctx, cloud, work)
  if (drawn.length > 0) bridge(work, follow, normals, drawn)
  flipEdges(work, follow, normals, standingEdges(ctx, work))
  lockEdges(work, follow)
  if (drawn.length > 0) lockSeams(ctx, work, drawn)
  return work.mesh
}

/** G as a corner table, with room for a vertex and two triangles per row of the cloud. */
function tableOf(ctx: RunContext, cloud: Cloud): WorkMesh {
  const { positions, indices } = ctx.candidates.mesh
  const more = ctx.seams?.seams.length ? EVEN_MOST : 0
  return buildWorkMesh(positions, indices, 2 * (cloud.rows + more) + 8, cloud.rows + more)
}

/** The same mesh with room for one vertex more per part of it: sets of triangles joined across edges. */
function roomForParts(mesh: WorkMesh, rows: number): WorkMesh {
  const { tv, op, triangles } = mesh, seen = new Uint8Array(triangles), stack = new Int32Array(triangles)
  let parts = 0
  for (let first = 0; first < triangles; first++) {
    if (seen[first] || tv[first * 3] < 0) continue
    parts++
    seen[first] = 1
    let top = 0
    stack[top++] = first
    while (top > 0) {
      const t = stack[--top] * 3
      for (let k = 0; k < 3; k++) {
        const o = op[t + k]
        if (o < 0) continue
        const other = (o / 3) | 0
        if (!seen[other]) { seen[other] = 1; stack[top++] = other }
      }
    }
  }
  const room = mesh.vc.length + parts
  const vc = new Int32Array(room).fill(-1), row = new Int32Array(room).fill(-1), pos = new Float64Array(room * 3)
  vc.set(mesh.vc.subarray(0, mesh.vertices))
  pos.set(mesh.pos.subarray(0, mesh.vertices * 3))
  return { ...mesh, vc, row, pos }
}

// ---- The mesh and what is done to it -----------------------------------------------------------------------------

/** The working mesh with the changes that are made to it. Each of them leaves a sound corner table. */
class Work {
  readonly tv: Int32Array
  readonly op: Int32Array
  readonly vc: Int32Array
  readonly pos: Float64Array
  /** Per vertex: 1 = a source. A source is never removed. */
  readonly source: Uint8Array
  /** Per vertex: 1 = a held cube took this vertex of G over and lies exactly where G has it. */
  readonly standing: Uint8Array
  /** Per triangle: the next piece of the triangle of G that it is a piece of, -1 at the last. */
  readonly nextPiece: Int32Array
  /** The corners of the fans last asked for: two lists, so that two fans can be held at a time. */
  readonly rings = [new Int32Array(32), new Int32Array(32)]
  /** Whether the fan last asked for ends at a border, and if so the place in its list of the corner at which it first
   *  came to one. */
  open = false
  turn = 0
  /** The neighbours last asked for. It is replaced when it is too short, so read it after the call. */
  around = new Int32Array(33)
  /** The weights of the point last weighed, at the three corners of its triangle. */
  w0 = 0; w1 = 0; w2 = 0
  private readonly stamp: Int32Array
  private stamped = 0

  constructor(readonly mesh: WorkMesh) {
    this.tv = mesh.tv; this.op = mesh.op; this.vc = mesh.vc; this.pos = mesh.pos
    this.source = new Uint8Array(mesh.vc.length)
    this.standing = new Uint8Array(mesh.vc.length)
    this.stamp = new Int32Array(mesh.vc.length)
    this.nextPiece = new Int32Array(mesh.tv.length / 3).fill(-1)
  }

  /** The corners at the vertex of corner c0, in the order of the fan, into rings[slot]; returns how many. */
  fan(c0: number, slot: 0 | 1 = 0): number {
    const { op } = this
    let ring: Int32Array = this.rings[slot], n = 0, c = c0
    this.open = false
    for (;;) {
      if (n === ring.length) ring = this.longer(slot)
      ring[n++] = c
      const o = op[next(c)]
      if (o < 0) { this.open = true; break }
      c = next(o)
      if (c === c0) return n
    }
    this.turn = n - 1
    c = c0
    for (;;) {
      const o = op[prev(c)]
      if (o < 0) return n
      c = prev(o)
      if (n === ring.length) ring = this.longer(slot)
      ring[n++] = c
    }
  }

  private longer(slot: 0 | 1): Int32Array {
    const ring = new Int32Array(this.rings[slot].length * 2)
    ring.set(this.rings[slot])
    return this.rings[slot] = ring
  }

  /** The vertices joined to v by an edge, each once, into `around`; returns how many. */
  neighbours(v: number): number {
    const { tv } = this, n = this.fan(this.vc[v]), ring = this.rings[0]
    if (this.around.length < n + 1) this.around = new Int32Array(ring.length + 1)
    const out = this.around
    // Going round, the vertex after each corner is a new one; at a border the vertex before the last corner on that
    // way is one more.
    for (let i = 0; i < n; i++) out[i] = tv[next(ring[i])]
    if (!this.open) return n
    out[n] = tv[prev(ring[this.turn])]
    return n + 1
  }

  /** The number of edges at v. */
  degree(v: number): number {
    const n = this.fan(this.vc[v])
    return this.open ? n + 1 : n
  }

  /** The corner that faces the edge from a to b, in one of its triangles; -1 if no edge joins them. */
  facing(a: number, b: number): number {
    const { tv } = this, n = this.fan(this.vc[a]), ring = this.rings[0]
    for (let i = 0; i < n; i++) if (tv[next(ring[i])] === b) return prev(ring[i])
    if (this.open && tv[prev(ring[this.turn])] === b) return next(ring[this.turn])
    return -1
  }

  /** The weights of a point in triangle t, as seen in the plane of the triangle, to w0, w1 and w2; returns the least
   *  of them. A triangle without area gives -Infinity. */
  weigh(t: number, x: number, y: number, z: number): number {
    const { tv, pos } = this, a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    const wx = x - pos[a], wy = y - pos[a + 1], wz = z - pos[a + 2]
    const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz
    const wu = wx * ux + wy * uy + wz * uz, wv = wx * vx + wy * vy + wz * vz
    const den = uu * vv - uv * uv
    if (!(den > 0)) { this.w0 = this.w1 = this.w2 = 0; return -Infinity }
    const s = (wu * vv - wv * uv) / den, r = (wv * uu - wu * uv) / den
    this.w0 = 1 - s - r; this.w1 = s; this.w2 = r
    return Math.min(this.w0, s, r)
  }

  private vertex(x: number, y: number, z: number): number {
    const m = this.mesh.vertices++, o = m * 3
    this.pos[o] = x; this.pos[o + 1] = y; this.pos[o + 2] = z
    return m
  }

  /** Makes the corners a and b face each other; b may be a border. */
  private link(a: number, b: number): void {
    this.op[a] = b
    if (b >= 0) this.op[b] = a
  }

  /** Puts a new triangle behind an old one in the list of pieces. */
  private piece(old: number, made: number): void {
    this.nextPiece[made] = this.nextPiece[old]
    this.nextPiece[old] = made
  }

  /** Cuts triangle t (a, b, c) into three at a new vertex m at (x, y, z): t becomes (a, b, m), and (b, c, m) and
   *  (c, a, m) are new. Returns m. */
  splitFace(t: number, x: number, y: number, z: number): number {
    const { tv, op, vc, mesh } = this, at = t * 3
    const m = this.vertex(x, y, z), t1 = mesh.triangles++, t2 = mesh.triangles++, c1 = t1 * 3, c2 = t2 * 3
    const a = tv[at], b = tv[at + 1], c = tv[at + 2], overA = op[at], overB = op[at + 1]
    tv[at + 2] = m
    tv[c1] = b; tv[c1 + 1] = c; tv[c1 + 2] = m
    tv[c2] = c; tv[c2 + 1] = a; tv[c2 + 2] = m
    this.link(c1 + 2, overA)
    this.link(c2 + 2, overB)
    this.link(at, c1 + 1)
    this.link(c1, c2 + 1)
    this.link(c2, at + 1)
    vc[m] = at + 2
    vc[c] = c1 + 1
    this.piece(t, t2)
    this.piece(t, t1)
    return m
  }

  /** Cuts the edge that corner c faces at a new vertex m at (x, y, z): its two triangles become four, its one
   *  triangle two where the edge is a border. Returns m. */
  splitEdge(c: number, x: number, y: number, z: number): number {
    const { tv, op, vc, mesh } = this
    const n = next(c), p = prev(c), o = op[c], far = tv[p]
    const m = this.vertex(x, y, z), t1 = mesh.triangles++, c1 = t1 * 3
    // With A at c: (A, B, C) becomes (A, B, m), and (A, m, C) is new.
    const overB = op[n]
    tv[p] = m
    tv[c1] = tv[c]; tv[c1 + 1] = m; tv[c1 + 2] = far
    this.link(c1 + 1, overB)
    this.link(n, c1 + 2)
    vc[m] = p
    vc[far] = c1 + 2
    this.piece((c / 3) | 0, t1)
    if (o < 0) { op[c1] = -1; return m }
    // Across the edge, with D at o: (D, C, B) becomes (D, m, B), and (D, C, m) is new.
    const on = next(o), po = prev(o), t2 = mesh.triangles++, c2 = t2 * 3, overFar = op[po]
    tv[on] = m
    tv[c2] = tv[o]; tv[c2 + 1] = far; tv[c2 + 2] = m
    this.link(c2 + 2, overFar)
    this.link(po, c2 + 1)
    this.link(c1, c2)
    this.piece((o / 3) | 0, t2)
    return m
  }

  /** Moves vertex u onto vertex v along the edge between them and removes u, if the link conditions C1 to C5 allow
   *  it: then the mesh is the same surface afterwards. Returns whether it did. */
  collapse(u: number, v: number): boolean {
    const { tv, op, vc, stamp } = this
    const nu = this.fan(vc[u], 0), openU = this.open
    const nv = this.fan(vc[v], 1), openV = this.open
    const ringU = this.rings[0], ringV = this.rings[1]
    // The triangles that hold both, at most two of them by their corner at u; and a mark on every neighbour of u.
    const mark = ++this.stamped
    let shared = 0, first = -1, second = -1
    for (let i = 0; i < nu; i++) {
      const c = ringU[i], a = tv[next(c)], b = tv[prev(c)]
      stamp[a] = mark; stamp[b] = mark
      if (a === v || b === v) {
        if (shared === 0) first = c
        else second = c
        shared++
      }
    }
    if (shared === 0 || shared > 2) return false                                   // C1
    if (shared === 2 && openU && openV) return false                               // C2
    // C3: the vertices joined to both are those of the shared triangles and no other.
    const counted = ++this.stamped
    let common = 0
    for (let i = 0; i < nv; i++) {
      const c = ringV[i]
      for (let k = 0; k < 2; k++) {
        const a = k === 0 ? tv[next(c)] : tv[prev(c)]
        if (stamp[a] === mark) { common++; stamp[a] = counted }
      }
    }
    if (common !== shared) return false
    if (shared === 2) {
      // C4: u and v with their two common neighbours must not be a tetrahedron.
      const a = tv[next(first)] === v ? tv[prev(first)] : tv[next(first)]
      const b = tv[next(second)] === v ? tv[prev(second)] : tv[next(second)]
      let atU = false, atV = false
      for (let i = 0; i < nu; i++) {
        const p = tv[next(ringU[i])], q = tv[prev(ringU[i])]
        if ((p === a && q === b) || (p === b && q === a)) atU = true
      }
      for (let i = 0; i < nv; i++) {
        const p = tv[next(ringV[i])], q = tv[prev(ringV[i])]
        if ((p === a && q === b) || (p === b && q === a)) atV = true
      }
      if (atU && atV) return false
    } else {
      // C5: a triangle that stands alone stays.
      const cv = tv[next(first)] === v ? next(first) : prev(first)
      if (op[cv] < 0 && op[first] < 0) return false
    }

    // Each shared triangle goes: what lay across its two other edges is joined.
    for (let k = 0; k < shared; k++) {
      const cu = k === 0 ? first : second, towards = tv[next(cu)] === v
      const cv = towards ? next(cu) : prev(cu), ca = towards ? prev(cu) : next(cu)
      const x = op[cv], y = op[cu], a = tv[ca]
      if (x >= 0) op[x] = y
      if (y >= 0) op[y] = x
      if (x >= 0) vc[a] = tv[next(x)] === a ? next(x) : prev(x)
      else if (y >= 0) vc[a] = tv[next(y)] === a ? next(y) : prev(y)
      const t = cu - (cu % 3)
      tv[t] = tv[t + 1] = tv[t + 2] = -1
      op[t] = op[t + 1] = op[t + 2] = -1
    }
    // Every corner that u has left is one of v now.
    let live = -1
    for (let i = 0; i < nu; i++) {
      const c = ringU[i]
      if (tv[c] >= 0) { tv[c] = v; live = c }
    }
    for (let i = 0; live < 0 && i < nv; i++) if (tv[ringV[i]] >= 0) live = ringV[i]
    vc[v] = live
    vc[u] = -1
    return true
  }

  /** Turns the edge that corner c faces, from B to C, into the edge from A at c to D across it. */
  flip(c: number): void {
    const { tv, op, vc } = this
    const o = op[c], n = next(c), p = prev(c), on = next(o), po = prev(o)
    const x = op[on], y = op[n]
    this.link(c, x)
    this.link(o, y)
    this.link(n, on)
    tv[p] = tv[o]
    tv[po] = tv[c]
    vc[tv[c]] = c; vc[tv[n]] = n; vc[tv[on]] = on; vc[tv[o]] = o
  }
}

// ---- Insert ------------------------------------------------------------------------------------------------------

/** Makes every row of the cloud a vertex of the mesh, and returns the vertex of each row: -1 for a row that lies on
 *  a row before it and so becomes none. Vertices stay where G has them; a new one lies where its row is. */
function insertSources(ctx: RunContext, cloud: Cloud, work: Work): Int32Array {
  const { field, candidates, source } = ctx, { mesh, tv, vc, pos, nextPiece } = work
  const G = candidates.mesh, edges = source.edges
  const rows = cloud.rows, cubes = cloud.count, p = cloud.positions, kinds = cloud.kinds, sizes = cloud.sizes
  const vertexOf = new Int32Array(rows).fill(-1)
  if (rows === 0) return vertexOf

  const gone = welded(cloud, K.WELD * source.diagonal, Math.sqrt(source.area / rows))
  for (let i = 0; i < cubes; i++) mesh.dropped += gone[i]

  // The vertices that are there before any row cuts the mesh are those of G, and the copies that the cut made of them.
  const given = mesh.vertices
  const take = (v: number, i: number): void => {
    work.source[v] = 1
    mesh.row[v] = i
    vertexOf[i] = v
    if (
      kinds[i] === KIND.HELD && v < given
      && pos[v * 3] === p[i * 3] && pos[v * 3 + 1] === p[i * 3 + 1] && pos[v * 3 + 2] === p[i * 3 + 2]
    ) work.standing[v] = 1
  }
  /** Whether v is a vertex in use that no source has taken. */
  const free = (v: number): boolean => v >= 0 && v < mesh.vertices && vc[v] >= 0 && work.source[v] === 0
  /** The distance from row i to vertex v, squared. */
  const apart = (i: number, v: number): number => {
    const dx = pos[v * 3] - p[i * 3], dy = pos[v * 3 + 1] - p[i * 3 + 1], dz = pos[v * 3 + 2] - p[i * 3 + 2]
    return dx * dx + dy * dy + dz * dz
  }
  /** The model edge that row i lies on as a LINE row; -1 for any other row. */
  const lineOf = (i: number): number =>
    kinds[i] === KIND.LINE && cloud.lineEdge[i] >= 0 && cloud.lineEdge[i] < edges.count ? cloud.lineEdge[i] : -1

  // The vertices along the model edges that carry LINE rows, an ordered list per edge: the two ends, and between
  // them the points that G has on the edge. They are read off the first triangle at the edge while the table is
  // still as it was built, which is one side of the edge where the cut has taken its sides apart.
  let lineRows = 0, entries = 0
  for (let i = 0; i < rows; i++) if (!gone[i] && lineOf(i) >= 0) lineRows++
  const head = new Int32Array(lineRows > 0 ? edges.count : 0).fill(-1)        // per model edge: where its list begins
  for (let i = 0; i < rows; i++) {
    const e = gone[i] ? -1 : lineOf(i)
    if (e >= 0 && head[e] === -1) { head[e] = -2; entries += G.edgeSegments[e] + 1 }
  }
  const entryVertex = new Int32Array(entries + lineRows).fill(-1), entryAt = new Float64Array(entries + lineRows)
  const entryNext = new Int32Array(entries + lineRows).fill(-1)
  let made = 0
  for (let e = 0; e < head.length; e++) {
    if (head[e] !== -2) continue
    const n = G.edgeSegments[e], start = G.edgeStart[e], lo = edges.vertices[e * 2], hi = edges.vertices[e * 2 + 1]
    const t = edges.triangles[e * 2], base = made
    for (let c = G.childStart[t] * 3, end = G.childStart[t + 1] * 3; c < end; c++) {
      const g = G.indices[c]
      const k = g === lo ? 0 : g === hi ? n : g >= start && g < start + n - 1 ? g - start + 1 : -1
      if (k >= 0) entryVertex[base + k] = tv[c]
    }
    for (let k = 0; k <= n; k++) {
      entryAt[base + k] = k / n
      entryNext[base + k] = k < n ? base + k + 1 : -1
    }
    head[e] = base
    made += n + 1
  }

  // First the rows that have a vertex of their own: a cube that is still where it started has the vertex it started
  // on, a corner row the vertex of its corner. A row that only lies near a vertex must not take it from them.
  for (let i = 0; i < rows; i++) {
    if (gone[i]) continue
    const o = i * 3
    let v = -1
    if (kinds[i] === KIND.CORNER) {
      const corner = cloud.lineVertex[i]
      // Its vertex only if it has come to its corner: a row that is still on its way goes in where it is.
      if (corner >= 0 && corner < G.sourceVertices && free(corner) && apart(i, corner) <= sizes[i] * sizes[i]) v = corner
    }
    if (v < 0 && i < cubes && cloud.origins[i] < candidates.count
      && p[o] === cloud.starts[o] && p[o + 1] === cloud.starts[o + 1] && p[o + 2] === cloud.starts[o + 2]) {
      v = candidates.meshVertex[cloud.origins[i]]
    }
    if (free(v)) take(v, i)
  }

  /** The vertex for a LINE row on model edge e: one of its two neighbours in the list of the edge if it lies on it
   *  and no source has it, else a new one that cuts the edge between the two. -1 if the row is not on the edge, or
   *  the edge is no longer as the list has it. */
  const onLine = (i: number, e: number): number => {
    const o = i * 3, x = p[o], y = p[o + 1], z = p[o + 2], size = sizes[i]
    const at = Math.min(1, Math.max(0, cloud.lineAt[i]))
    const lo = edges.vertices[e * 2] * 3, hi = edges.vertices[e * 2 + 1] * 3, m = source.positions
    const dx = m[lo] + (m[hi] - m[lo]) * at - x, dy = m[lo + 1] + (m[hi + 1] - m[lo + 1]) * at - y
    const dz = m[lo + 2] + (m[hi + 2] - m[lo + 2]) * at - z
    if (!(dx * dx + dy * dy + dz * dz <= size * size)) return -1
    let j = head[e]
    for (let k = entryNext[j]; entryNext[k] >= 0 && entryAt[k] <= at; k = entryNext[k]) j = k
    const a = entryVertex[j], b = entryVertex[entryNext[j]]
    if (a < 0 || b < 0) return -1
    const snap = K.SNAP * size, reach = snap * snap
    const da = free(a) ? apart(i, a) : Infinity, db = free(b) ? apart(i, b) : Infinity
    if (da <= reach && da <= db) return a
    if (db <= reach) return b
    const c = work.facing(a, b)
    if (c < 0) return -1
    const v = work.splitEdge(c, x, y, z), entry = made++
    entryVertex[entry] = v; entryAt[entry] = at; entryNext[entry] = entryNext[j]
    entryNext[j] = entry
    return v
  }

  const hit = new SurfaceHit()
  let best = 0, piece = 0
  /** Looks for the piece of model triangle t in which the least weight of the point is the largest so far. */
  const search = (t: number, x: number, y: number, z: number): void => {
    for (let g = G.childStart[t], end = G.childStart[t + 1]; g < end && best < 0; g++) {
      for (let q = g; q >= 0 && best < 0; q = nextPiece[q]) {
        const least = work.weigh(q, x, y, z)
        if (least > best || piece < 0) { best = least; piece = q }
      }
    }
  }
  /** The vertex for a row anywhere on the surface: a corner of the piece of G under it if it lies on one that no
   *  source has, else a new one that cuts the piece, or the edge of the piece that it lies on. */
  const onFace = (i: number): number => {
    const o = i * 3, x = p[o], y = p[o + 1], z = p[o + 2]
    let under = cloud.triangles[i]
    const known = under >= 0 && under < field.triangleCount
    if (!known) { field.closest(x, y, z, hit); under = hit.triangle }
    best = -Infinity; piece = -1
    search(field.parent[under], x, y, z)
    if (known && best < OUTSIDE) {
      field.closest(x, y, z, hit)
      if (field.parent[hit.triangle] !== field.parent[under]) search(field.parent[hit.triangle], x, y, z)
    }
    work.weigh(piece, x, y, z)
    const snap = K.SNAP * sizes[i]
    let near = -1, reach = snap * snap
    for (let k = 0; k < 3; k++) {
      const v = tv[piece * 3 + k]
      if (work.source[v]) continue
      const d = apart(i, v)
      if (d <= reach && (near < 0 || d < reach)) { near = v; reach = d }
    }
    if (near >= 0) return near
    const { w0, w1, w2 } = work, least = w0 <= w1 && w0 <= w2 ? 0 : w1 <= w2 ? 1 : 2
    if (Math.min(w0, w1, w2) <= ON_EDGE) return work.splitEdge(piece * 3 + least, x, y, z)
    return work.splitFace(piece, x, y, z)
  }

  for (let i = 0; i < rows; i++) {
    if (gone[i] || vertexOf[i] >= 0) continue
    const e = lineOf(i)
    let v = e >= 0 ? onLine(i, e) : -1
    if (v < 0) v = onFace(i)
    take(v, i)
  }
  return vertexOf
}

/** Per row: 1 = it lies within `reach` of a row before it that stays. */
function welded(cloud: Cloud, reach: number, cell: number): Uint8Array {
  const rows = cloud.rows, p = cloud.positions, gone = new Uint8Array(rows), grid = new PointGrid()
  cell = Math.max(cell, reach * 4)
  if (!(cell > 0 && cell < Infinity)) return gone
  grid.build(p, rows, cell)
  const limit = reach * reach
  let i = 0, x = 0, y = 0, z = 0
  const visit = (j: number): boolean => {
    if (j >= i || gone[j]) return false
    const dx = p[j * 3] - x, dy = p[j * 3 + 1] - y, dz = p[j * 3 + 2] - z
    if (dx * dx + dy * dy + dz * dz > limit) return false
    gone[i] = 1
    return true
  }
  for (i = 0; i < rows; i++) {
    x = p[i * 3]; y = p[i * 3 + 1]; z = p[i * 3 + 2]
    grid.around(x, y, z, reach, visit)
  }
  return gone
}

// ---- Rows that follow each other on a line -------------------------------------------------------------------------

/** Which sources follow each other on a chain of the lines, with no other between them. On a chain are its LINE rows,
 *  the CORNER rows that took the vertex of their corner, and every held cube that lies exactly on a vertex of the
 *  model that the chain passes: it stands on the line as much as they do. */
interface Chains {
  /** Per vertex: its place in `start`, -1 for a vertex that is on no chain. */
  slot: Int32Array
  /** Vertex with place s follows, and is followed by, the vertices list[start[s] .. start[s + 1] - 1]. */
  start: Int32Array
  list: Int32Array
}

function chainsOf(ctx: RunContext, cloud: Cloud, work: Work, vertexOf: Int32Array): Chains | null {
  const { lines, source } = ctx, edges = source.edges, rows = cloud.rows, kinds = cloud.kinds
  const chains = lines.chainClosed.length, { chainStart, chainVertices, chainEdges } = lines
  if (chains === 0 || rows === 0) return null

  // The row that stands on each vertex of the model: the first CORNER row of that corner, or else the held cube that
  // lies exactly on it.
  const rowOn = new Int32Array(source.vertexCount).fill(-1)
  let lineRows = 0
  for (let i = 0; i < rows; i++) {
    if (vertexOf[i] < 0) continue
    const v = cloud.lineVertex[i]
    if (kinds[i] === KIND.CORNER && v >= 0 && v < rowOn.length && rowOn[v] < 0) rowOn[v] = i
    if (kinds[i] === KIND.LINE) lineRows++
  }
  for (let v = 0; v < rowOn.length; v++) if (rowOn[v] < 0 && work.standing[v] === 1) rowOn[v] = work.mesh.row[v]

  // The rows on each chain, with where they are on it: the number of the vertex before them, and how far they are
  // on the way from it to the next one.
  const edgeChain = new Int32Array(edges.count).fill(-1), edgeEntry = new Int32Array(edges.count)
  let room = lineRows
  for (let c = 0; c < chains; c++) {
    const from = chainStart[c], to = chainStart[c + 1]
    room += to - from
    // The last vertex of an open chain has no edge to a next one.
    for (let j = from, last = lines.chainClosed[c] ? to : to - 1; j < last; j++) {
      const e = chainEdges[j]
      if (e < edges.count) { edgeChain[e] = c; edgeEntry[e] = j }
    }
  }
  const ofChain = new Int32Array(room), where = new Float64Array(room), ofRow = new Int32Array(room)
  let n = 0
  for (let i = 0; i < rows; i++) {
    const e = cloud.lineEdge[i]
    if (vertexOf[i] < 0 || kinds[i] !== KIND.LINE || e < 0 || e >= edges.count || edgeChain[e] < 0) continue
    const j = edgeEntry[e], at = Math.min(1, Math.max(0, cloud.lineAt[i]))
    ofChain[n] = edgeChain[e]
    where[n] = j + (chainVertices[j] === edges.vertices[e * 2] ? at : 1 - at)
    ofRow[n++] = i
  }
  for (let c = 0; c < chains; c++) {
    for (let j = chainStart[c]; j < chainStart[c + 1]; j++) {
      const i = chainVertices[j] < rowOn.length ? rowOn[chainVertices[j]] : -1
      if (i < 0) continue
      ofChain[n] = c; where[n] = j; ofRow[n++] = i
    }
  }
  if (n < 2) return null
  const order = new Int32Array(n)
  for (let k = 0; k < n; k++) order[k] = k
  order.sort((a, b) => ofChain[a] - ofChain[b] || where[a] - where[b] || ofRow[a] - ofRow[b])

  // Neighbours in that order follow each other, and on a closed chain the last and the first do.
  const pairs = new Int32Array(n * 2 + 2)
  let made = 0
  const follow = (a: number, b: number): void => {
    const va = vertexOf[ofRow[a]], vb = vertexOf[ofRow[b]]
    if (va !== vb) { pairs[made++] = va; pairs[made++] = vb }
  }
  for (let from = 0; from < n;) {
    let to = from + 1
    while (to < n && ofChain[order[to]] === ofChain[order[from]]) to++
    for (let k = from; k + 1 < to; k++) follow(order[k], order[k + 1])
    if (lines.chainClosed[ofChain[order[from]]] && to - from > 2) follow(order[to - 1], order[from])
    from = to
  }
  if (made === 0) return null

  const slot = new Int32Array(work.mesh.vertices).fill(-1)
  let slots = 0
  for (let k = 0; k < made; k++) if (slot[pairs[k]] < 0) slot[pairs[k]] = slots++
  const start = new Int32Array(slots + 1), list = new Int32Array(made)
  for (let k = 0; k < made; k++) start[slot[pairs[k]] + 1]++
  for (let s = 0; s < slots; s++) start[s + 1] += start[s]
  const fill = start.slice(0, slots)
  for (let k = 0; k < made; k += 2) {
    list[fill[slot[pairs[k]]]++] = pairs[k + 1]
    list[fill[slot[pairs[k + 1]]]++] = pairs[k]
  }
  return { slot, start, list }
}

/** The rows that follow each other on the seams, as pairs of vertices. */
function seamEdges(pairs: readonly number[], vertexOf: Int32Array): number[] {
  const out: number[] = []
  for (let k = 0; k < pairs.length; k += 2) {
    const a = vertexOf[pairs[k]], b = vertexOf[pairs[k + 1]]
    if (a >= 0 && b >= 0 && a !== b) out.push(a, b)
  }
  return out
}

/** The chains with the vertices that follow each other on the seams added: `drawn` holds two per pair. */
function withPairs(work: Work, chains: Chains | null, drawn: readonly number[]): Chains {
  const lists = new Map<number, Set<number>>()
  const put = (a: number, b: number): void => {
    const list = lists.get(a)
    if (list) list.add(b); else lists.set(a, new Set([b]))
  }
  if (chains) {
    for (let v = 0; v < chains.slot.length; v++) {
      const s = chains.slot[v]
      if (s >= 0) for (let k = chains.start[s]; k < chains.start[s + 1]; k++) put(v, chains.list[k])
    }
  }
  for (let k = 0; k < drawn.length; k += 2) { put(drawn[k], drawn[k + 1]); put(drawn[k + 1], drawn[k]) }
  const slot = new Int32Array(work.mesh.vertices).fill(-1), start = new Int32Array(lists.size + 1), list: number[] = []
  let s = 0
  for (const [v, others] of lists) { slot[v] = s; list.push(...others); start[++s] = list.length }
  return { slot, start, list: Int32Array.from(list) }
}

/** Two rows that follow each other on a seam have an edge between them: where there is none, the edges that lie
 *  across the way from the one to the other are flipped, nearest first, as long as no triangle is turned over. */
function bridge(work: Work, chains: Chains | null, N: Float64Array, drawn: readonly number[]): void {
  const { tv, op, pos } = work
  const faces = (a: number, b: number, c: number): number => {
    const p = a * 3, q = b * 3, r = c * 3
    const ux = pos[q] - pos[p], uy = pos[q + 1] - pos[p + 1], uz = pos[q + 2] - pos[p + 2]
    const vx = pos[r] - pos[p], vy = pos[r + 1] - pos[p + 1], vz = pos[r + 2] - pos[p + 2]
    return (uy * vz - uz * vy) * (N[p] + N[q] + N[r]) + (uz * vx - ux * vz) * (N[p + 1] + N[q + 1] + N[r + 1])
      + (ux * vy - uy * vx) * (N[p + 2] + N[q + 2] + N[r + 2])
  }
  for (let k = 0; k < drawn.length; k += 2) {
    const a = drawn[k], b = drawn[k + 1]
    for (let turns = 0; turns < 8 && work.facing(a, b) < 0 && work.facing(b, a) < 0; turns++) {
      // The triangle at a that the way to b goes through, and across its far edge the next one.
      const n = work.fan(work.vc[a]), corners = Array.from(work.rings[0].subarray(0, n))
      let flipped = false
      for (const c of corners) {
        const o = op[c]
        if (o < 0) continue
        const B = tv[next(c)], C = tv[prev(c)], D = tv[o]
        if (!(faces(a, B, b) > 0 && faces(a, b, C) > 0) && D !== b) continue
        if (follows(chains, B, C) || work.degree(B) <= 3 || work.degree(C) <= 3 || work.facing(a, D) >= 0) continue
        if (!(faces(a, B, D) > 0 && faces(D, C, a) > 0)) continue
        work.flip(c)
        flipped = true
        break
      }
      if (!flipped) break
    }
  }
}

/** Locks the edges of the seams for good (`locked` 2): no quad may lie across one. Then the triangles on either side of
 *  a seam are paired among themselves, which takes an even number of them. Where two sides have an odd one each, an
 *  edge of the seam between them gets a point in its middle: that is one triangle more on both. */
function lockSeams(ctx: RunContext, work: Work, drawn: number[]): void {
  const { op, tv, pos, mesh } = work, { locked } = mesh, part = new Int32Array(tv.length / 3)
  const lock = (): void => {
    for (let k = 0; k < drawn.length; k += 2) {
      const c = work.facing(drawn[k], drawn[k + 1])
      if (c < 0) continue
      locked[c] = 2
      if (op[c] >= 0) locked[op[c]] = 2
    }
  }
  lock()
  // The parts that the seams leave, whether each is odd, and which edges of the seams lie between which.
  part.fill(-1)
  const odd: number[] = [], stack: number[] = []
  for (let first = 0; first < mesh.triangles; first++) {
    if (tv[first * 3] < 0 || part[first] >= 0) continue
    const id = odd.length
    let count = 0
    part[first] = id
    stack.push(first)
    for (let t = stack.pop(); t !== undefined; t = stack.pop()) {
      count++
      for (let c = t * 3; c < t * 3 + 3; c++) {
        const o = op[c], other = (o / 3) | 0
        if (o < 0 || locked[c] === 2 || part[other] >= 0) continue
        part[other] = id
        stack.push(other)
      }
    }
    odd.push(count % 2)
  }
  if (!odd.includes(1)) return
  const doors = new Map<number, Map<number, number>>()         // from part to part: the longest edge between them, as a pair
  const long = (k: number): number =>
    Math.hypot(...[0, 1, 2].map(c => pos[drawn[k] * 3 + c] - pos[drawn[k + 1] * 3 + c]))
  for (let k = 0; k < drawn.length; k += 2) {
    const c = work.facing(drawn[k], drawn[k + 1])
    if (c < 0 || op[c] < 0) continue
    const a = part[(c / 3) | 0], b = part[(op[c] / 3) | 0]
    if (a === b) continue
    for (const [from, to] of [[a, b], [b, a]]) {
      const list = doors.get(from) ?? doors.set(from, new Map()).get(from)!
      const known = list.get(to)
      if (known === undefined || long(k) > long(known)) list.set(to, k)
    }
  }
  let added = 0
  const hit = new SurfaceHit()
  for (let start = 0; start < odd.length; start++) {
    if (!odd[start]) continue
    // The nearest other odd part, over as few seams as there are between.
    const from = new Map<number, number>([[start, -1]]), queue = [start]
    let end = -1
    for (let q = 0; q < queue.length && end < 0; q++) {
      for (const to of doors.get(queue[q])?.keys() ?? []) {
        if (from.has(to)) continue
        from.set(to, queue[q])
        if (odd[to]) { end = to; break }
        queue.push(to)
      }
    }
    if (end < 0) continue
    odd[start] = odd[end] = 0
    for (let at = end; from.get(at)! >= 0; at = from.get(at)!) {
      const before = from.get(at)!, k = doors.get(before)!.get(at)!, a = drawn[k], b = drawn[k + 1], c = work.facing(a, b)
      if (c < 0 || added >= EVEN_MOST) continue
      const [x, y, z] = [0, 1, 2].map(i => (pos[a * 3 + i] + pos[b * 3 + i]) / 2)
      ctx.field.closest(x, y, z, hit)
      // The two triangles are cut in two, and the corners of the new ones start unlocked.
      const o = op[c], corners = [next(c), prev(c), ...(o < 0 ? [] : [next(o), prev(o)])], were = corners.map(i => [tv[next(i)], tv[prev(i)], locked[i]])
      const m = work.splitEdge(c, hit.x, hit.y, hit.z)
      added++
      for (const i of [c, next(c), prev(c), ...(o < 0 ? [] : [o, next(o), prev(o)])]) locked[i] = 0
      for (const [p, q, was] of were) {
        const again = was ? work.facing(p, q) : -1
        if (again >= 0) { locked[again] = was; if (op[again] >= 0) locked[op[again]] = was }
      }
      // The half that is nearer to a takes the place of the edge in the list, the other goes to its end.
      drawn[k + 1] = m
      drawn.push(m, b)
      lock()
    }
  }
}

function follows(chains: Chains | null, a: number, b: number): boolean {
  if (!chains) return false
  const s = chains.slot[a]
  if (s < 0 || chains.slot[b] < 0) return false
  for (let k = chains.start[s], end = chains.start[s + 1]; k < end; k++) if (chains.list[k] === b) return true
  return false
}

// ---- Label -------------------------------------------------------------------------------------------------------

/** What every vertex knows of the source nearest to it along the edges. */
interface Labels {
  label: Int32Array       // the row of that source; rows and up for a source that was added for a part without one
  dist: Float64Array      // how far it is
  parent: Int32Array      // the vertex before this one on the way from it; -1 for a source
}

/** Gives every vertex the source nearest to it along the edges; of two that are equally near, the lower row. A part
 *  that no source reaches gets one at its lowest vertex. */
function labelVertices(work: Work, rows: number, vertexOf: Int32Array): Labels {
  const { mesh, tv, op, vc, pos } = work, vertices = mesh.vertices
  const label = new Int32Array(vertices).fill(-1), parent = new Int32Array(vertices).fill(-1)
  const dist = new Float64Array(vertices).fill(Infinity)
  const wanted = new Int32Array(vertices).fill(0x7fffffff)       // the lowest label that has reached it at dist

  // A heap of (distance, label) with the vertex and where it was reached from. An entry is added for every time a
  // vertex is reached on a shorter way, which is at most once per edge and direction.
  let room = vertices + 1
  for (let c = 0; c < mesh.triangles * 3; c++) if (tv[c] >= 0) room += op[c] < 0 ? 2 : 1
  const heapD = new Float64Array(room), heapL = new Int32Array(room), heapV = new Int32Array(room)
  const heapP = new Int32Array(room)
  let size = 0
  const push = (d: number, l: number, v: number, from: number): void => {
    let i = size++
    while (i > 0) {
      const up = (i - 1) >> 1
      if (heapD[up] < d || (heapD[up] === d && heapL[up] <= l)) break
      heapD[i] = heapD[up]; heapL[i] = heapL[up]; heapV[i] = heapV[up]; heapP[i] = heapP[up]
      i = up
    }
    heapD[i] = d; heapL[i] = l; heapV[i] = v; heapP[i] = from
  }
  /** Takes the top off: the last entry sinks in from there. */
  const drop = (): void => {
    const d = heapD[--size], l = heapL[size], v = heapV[size], from = heapP[size]
    let i = 0
    for (;;) {
      let down = 2 * i + 1
      if (down >= size) break
      if (down + 1 < size && (heapD[down + 1] < heapD[down]
        || (heapD[down + 1] === heapD[down] && heapL[down + 1] < heapL[down]))) down++
      if (d < heapD[down] || (d === heapD[down] && l <= heapL[down])) break
      heapD[i] = heapD[down]; heapL[i] = heapL[down]; heapV[i] = heapV[down]; heapP[i] = heapP[down]
      i = down
    }
    heapD[i] = d; heapL[i] = l; heapV[i] = v; heapP[i] = from
  }
  const spread = (): void => {
    while (size > 0) {
      const d = heapD[0], l = heapL[0], v = heapV[0], from = heapP[0]
      drop()
      if (label[v] >= 0) continue
      label[v] = l; dist[v] = d; parent[v] = from
      const n = work.neighbours(v), around = work.around, o = v * 3
      for (let i = 0; i < n; i++) {
        const u = around[i]
        if (label[u] >= 0) continue
        const q = u * 3, dx = pos[q] - pos[o], dy = pos[q + 1] - pos[o + 1], dz = pos[q + 2] - pos[o + 2]
        const to = d + Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (to < dist[u] || (to === dist[u] && l < wanted[u])) {
          dist[u] = to; wanted[u] = l
          push(to, l, u, v)
        }
      }
    }
  }

  for (let i = 0; i < rows; i++) if (vertexOf[i] >= 0) push(0, i, vertexOf[i], -1)
  spread()
  let added = 0
  for (let v = 0; v < vertices; v++) {
    if (vc[v] < 0 || label[v] >= 0) continue
    work.source[v] = 1
    push(0, rows + added++, v, -1)
    spread()
  }
  return { label, dist, parent }
}

// ---- Collapse ----------------------------------------------------------------------------------------------------

/** Removes every vertex that is not a source, as far as the link conditions allow: from the furthest in, each into
 *  the vertex it was reached from, and what could not go that way into a neighbour of its own source, for a few
 *  rounds. What is left is an extra: it stays a vertex, where it is. */
function collapseVertices(work: Work, { label, dist, parent }: Labels): void {
  const { vc, source, mesh } = work, vertices = mesh.vertices
  let left = 0
  const order = new Int32Array(vertices)
  for (let v = 0; v < vertices; v++) if (vc[v] >= 0 && !source[v]) order[left++] = v
  const sorted = order.subarray(0, left).sort((a, b) => dist[b] - dist[a] || a - b)

  // A vertex that went stands for the one it went into.
  const into = new Int32Array(vertices)
  for (let v = 0; v < vertices; v++) into[v] = v
  const survivor = (v: number): number => {
    while (into[v] !== v) v = into[v] = into[into[v]]
    return v
  }
  let waiting = 0
  for (let k = 0; k < left; k++) {
    const u = sorted[k], to = parent[u] >= 0 ? survivor(parent[u]) : -1
    if (to >= 0 && to !== u && work.collapse(u, to)) into[u] = to
    else sorted[waiting++] = u
  }

  let tries = new Int32Array(32)
  for (let round = 0; round < K.COLLAPSE_ROUNDS && waiting > 0; round++) {
    let still = 0
    for (let k = 0; k < waiting; k++) {
      const u = sorted[k]
      // Its neighbours with its label: a source first, then the nearer to the source, then the lower.
      const n = work.neighbours(u), around = work.around
      if (tries.length < n) tries = new Int32Array(around.length)
      let m = 0
      for (let i = 0; i < n; i++) {
        const v = around[i]
        if (label[v] !== label[u]) continue
        let at = m++
        while (at > 0) {
          const w = tries[at - 1]
          if (source[w] > source[v] || (source[w] === source[v] && (dist[w] < dist[v] || (dist[w] === dist[v] && w < v)))) break
          tries[at] = w
          at--
        }
        tries[at] = v
      }
      let went = false
      for (let i = 0; i < m && !went; i++) went = work.collapse(u, tries[i])
      if (!went) sorted[still++] = u
    }
    if (still === waiting) break
    waiting = still
  }
}

// ---- Flips -------------------------------------------------------------------------------------------------------

/** The normal of the surface at every vertex that is left: of a row its own, of any other the surface's where it
 *  is. */
function normalsOf(ctx: RunContext, cloud: Cloud, work: Work): Float64Array {
  const { mesh, vc, pos } = work, of = cloud.normals, hit = new SurfaceHit()
  const normals = new Float64Array(mesh.vertices * 3)
  for (let v = 0; v < mesh.vertices; v++) {
    if (vc[v] < 0) continue
    const o = v * 3, r = mesh.row[v] * 3
    if (r >= 0) { normals[o] = of[r]; normals[o + 1] = of[r + 1]; normals[o + 2] = of[r + 2]; continue }
    ctx.field.closest(pos[o], pos[o + 1], pos[o + 2], hit)
    normals[o] = hit.nx; normals[o + 1] = hit.ny; normals[o + 2] = hit.nz
  }
  return normals
}

/** The edges of G whose two ends are vertices that held cubes stand on: such an edge is one of the mesh that the
 *  cloud is held on, and stays. list[start[v] .. start[v + 1] - 1] holds the other end of every such edge that a
 *  triangle of G runs along from vertex v. */
interface Kept { start: Int32Array; list: Int32Array }

function standingEdges(ctx: RunContext, work: Work): Kept | null {
  const { indices, positions } = ctx.candidates.mesh, { standing } = work, vertices = positions.length / 3
  // The table has G's vertices under their numbers, and behind them the copies that the cut made: those are no
  // vertices of G, and no edge of G is told by them.
  const start = new Int32Array(vertices + 1)
  let count = 0
  for (let c = 0; c < indices.length; c++) {
    const a = indices[c], b = indices[next(c)]
    if (standing[a] === 1 && standing[b] === 1) { start[a + 1]++; count++ }
  }
  if (count === 0) return null
  for (let v = 0; v < vertices; v++) start[v + 1] += start[v]
  const list = new Int32Array(count), fill = start.slice(0, vertices)
  for (let c = 0; c < indices.length; c++) {
    const a = indices[c], b = indices[next(c)]
    if (standing[a] === 1 && standing[b] === 1) list[fill[a]++] = b
  }
  return { start, list }
}

/** Whether the edge between a and b is one that stays. */
function keeps(kept: Kept, a: number, b: number): boolean {
  const { start, list } = kept, vertices = start.length - 1
  if (a >= vertices || b >= vertices) return false
  for (let k = start[a], end = start[a + 1]; k < end; k++) if (list[k] === b) return true
  for (let k = start[b], end = start[b + 1]; k < end; k++) if (list[k] === a) return true
  return false
}

/** Flips edges until none is left that should be, or the sweeps are used up. An edge is flipped when the two angles
 *  that face it are more than a half turn together, the two new triangles face the way the old ones do, its ends
 *  keep three edges each, the edge it becomes is not there yet, it is not locked, and it is not an edge of G between
 *  two held cubes that stand on its vertices.
 *
 *  A triangle faces the surface if its normal has a positive dot product with the sum of the normals at its corners.
 *  Where one of the two triangles at an edge does and the other does not, the one is turned over onto the other, and
 *  their angles say nothing: that edge is flipped if the two new triangles face as the sound one does, and face the
 *  surface. A bend between two triangles locks their edge only if both face the surface: a fold is not a crease of
 *  the model. */
function flipEdges(work: Work, chains: Chains | null, normals: Float64Array, kept: Kept | null): void {
  const { tv, op, pos, mesh, standing } = work, N = normals
  for (let sweep = 0; sweep < K.FLIP_SWEEPS; sweep++) {
    let flipped = 0
    for (let c = 0; c < mesh.triangles * 3; c++) {
      if (tv[c] < 0) continue
      const o = op[c]
      if (o < 0) continue
      const A = tv[c], B = tv[next(c)], C = tv[prev(c)], D = tv[o]
      if (kept && standing[B] === 1 && standing[C] === 1 && keeps(kept, B, C)) continue
      const a = A * 3, b = B * 3, cc = C * 3, d = D * 3
      const abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2]
      const acx = pos[cc] - pos[a], acy = pos[cc + 1] - pos[a + 1], acz = pos[cc + 2] - pos[a + 2]
      const dcx = pos[cc] - pos[d], dcy = pos[cc + 1] - pos[d + 1], dcz = pos[cc + 2] - pos[d + 2]
      const dbx = pos[b] - pos[d], dby = pos[b + 1] - pos[d + 1], dbz = pos[b + 2] - pos[d + 2]
      const adx = pos[d] - pos[a], ady = pos[d + 1] - pos[a + 1], adz = pos[d + 2] - pos[a + 2]
      // The normals of (A, B, C) and (D, C, B), as long as twice their areas, and of what a flip makes of them:
      // (A, B, D) and (D, C, A).
      const n1x = aby * acz - abz * acy, n1y = abz * acx - abx * acz, n1z = abx * acy - aby * acx
      const n2x = dcy * dbz - dcz * dby, n2y = dcz * dbx - dcx * dbz, n2z = dcx * dby - dcy * dbx
      const n3x = aby * adz - abz * ady, n3y = abz * adx - abx * adz, n3z = abx * ady - aby * adx
      const n4x = ady * dcz - adz * dcy, n4y = adz * dcx - adx * dcz, n4z = adx * dcy - ady * dcx
      const bcx = N[b] + N[cc], bcy = N[b + 1] + N[cc + 1], bcz = N[b + 2] + N[cc + 2]
      const sound1 = n1x * (bcx + N[a]) + n1y * (bcy + N[a + 1]) + n1z * (bcz + N[a + 2]) > 0
      const sound2 = n2x * (bcx + N[d]) + n2y * (bcy + N[d + 1]) + n2z * (bcz + N[d + 2]) > 0
      let sx: number, sy: number, sz: number
      if (sound1 !== sound2) {
        const nx = N[a] + N[d], ny = N[a + 1] + N[d + 1], nz = N[a + 2] + N[d + 2]
        if (!(n3x * (nx + N[b]) + n3y * (ny + N[b + 1]) + n3z * (nz + N[b + 2]) > 0)) continue
        if (!(n4x * (nx + N[cc]) + n4y * (ny + N[cc + 1]) + n4z * (nz + N[cc + 2]) > 0)) continue
        sx = sound1 ? n1x : n2x; sy = sound1 ? n1y : n2y; sz = sound1 ? n1z : n2z
      } else {
        // Wanted: the cotangents of the angles at A and at D sum to less than nothing.
        const l1 = Math.sqrt(n1x * n1x + n1y * n1y + n1z * n1z), l2 = Math.sqrt(n2x * n2x + n2y * n2y + n2z * n2z)
        const cots = (abx * acx + aby * acy + abz * acz) / l1 + (dcx * dbx + dcy * dby + dcz * dbz) / l2
        if (!(cots < -K.FLIP_EPS)) continue
        if (sound1 && n1x * n2x + n1y * n2y + n1z * n2z < K.CREASE_COS * l1 * l2) continue
        sx = n1x + n2x; sy = n1y + n2y; sz = n1z + n2z
      }
      // Not folded: the new triangles face the way the old ones do.
      if (!(n3x * sx + n3y * sy + n3z * sz > 0 && n4x * sx + n4y * sy + n4z * sz > 0)) continue
      if (follows(chains, B, C)) continue
      if (work.degree(B) <= 3 || work.degree(C) <= 3) continue
      if (work.facing(A, D) >= 0) continue
      work.flip(c)
      flipped++
    }
    if (flipped === 0) break
  }
}

/** Marks the edges that are locked, at both corners that face them: those between two rows that follow each other
 *  on a line, and those whose two triangles are bent by more than 40 degrees, be it a crease or a fold. */
function lockEdges(work: Work, chains: Chains | null): void {
  const { tv, op, pos, mesh } = work, locked = mesh.locked
  locked.fill(0)
  for (let c = 0; c < mesh.triangles * 3; c++) {
    const o = op[c]
    if (tv[c] < 0 || o < c) continue
    const B = tv[next(c)], C = tv[prev(c)]
    let lock = follows(chains, B, C)
    if (!lock) {
      const a = tv[c] * 3, b = B * 3, cc = C * 3, d = tv[o] * 3
      const abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2]
      const acx = pos[cc] - pos[a], acy = pos[cc + 1] - pos[a + 1], acz = pos[cc + 2] - pos[a + 2]
      const dcx = pos[cc] - pos[d], dcy = pos[cc + 1] - pos[d + 1], dcz = pos[cc + 2] - pos[d + 2]
      const dbx = pos[b] - pos[d], dby = pos[b + 1] - pos[d + 1], dbz = pos[b + 2] - pos[d + 2]
      const n1x = aby * acz - abz * acy, n1y = abz * acx - abx * acz, n1z = abx * acy - aby * acx
      const n2x = dcy * dbz - dcz * dby, n2y = dcz * dbx - dcx * dbz, n2z = dcx * dby - dcy * dbx
      const l1 = Math.sqrt(n1x * n1x + n1y * n1y + n1z * n1z), l2 = Math.sqrt(n2x * n2x + n2y * n2y + n2z * n2z)
      lock = n1x * n2x + n1y * n2y + n1z * n2z < K.CREASE_COS * l1 * l2
    }
    if (lock) locked[c] = locked[o] = 1
  }
}
