// Pair, repair (docs/DESIGN.md, section 2.11): quads only from the triangles of the working mesh.
//
// Every triangle is paired with a neighbour across one of its edges, and the two become a quad. A triangle with a
// border edge may also be paired with a partner of its own beyond that edge, and then becomes a quad with one new
// vertex in the middle of the edge. Pairing all triangles is a perfect matching, and an oriented manifold always has
// one. No pair is ever forbidden, only weighed, so "quads only" does not hang on where the vertices are. The good
// pairs are taken greedily, best first; the triangles left over are paired by searching for augmenting paths (Edmonds,
// with blossoms), the path that loses the least first.
import { SurfaceHit } from '../source'
import type { Snapshot } from '../types'
import { K, KIND, type Cloud, type Pair, type RunContext, type WorkMesh } from './contract'
import { readCross } from './cross'
import { next, prev } from './table'

const STAGE = 'Joining into Quads'
/** How many triangles the searches for paths may look at between two yields: about 20 ms of work. */
const LOOKS_PER_YIELD = 1 << 18

/** What pairing needs to know at every vertex of the working mesh. */
interface Frames {
  size: Float64Array                    // the side of a cube there
  axis: Float64Array                    // xyz: one axis of the cross there
  normal: Float64Array                  // xyz
}

/** The quads over the vertices of the working mesh, and behind those the vertices that pairing made. */
interface Faces {
  quads: Int32Array                     // four vertices per quad, wound as the triangles
  count: number
  at: Float64Array                      // xyz of every vertex
  vertices: number
  splitParts: number
}

export const pair: Pair = function* (ctx, cloud, work, prior) {
  yield STAGE
  const read = fieldReader(ctx, cloud.scale)
  const weight = edgeWeights(work, framesOf(cloud, work, read))
  const mate = new Int32Array(work.triangles * 2).fill(-1)
  const firm = prior ? takePrior(cloud, work, prior, mate) : null
  takeBest(work, weight, mate)
  yield* augment(work, weight, mate, firm)

  yield STAGE
  const pairs = pairsOf(cloud, work, mate)
  const faces = toQuads(work, mate)
  // The vertex of each cube. Should two vertices name the same cube, the lower one is it.
  const cubes = cloud.count, rowOf = new Int32Array(faces.vertices).fill(-1), taken = new Uint8Array(cubes)
  for (let v = 0; v < work.vertices; v++) {
    const row = work.row[v]
    if (work.vc[v] < 0 || row < 0 || row >= cubes || taken[row]) continue
    rowOf[v] = row
    taken[row] = 1
  }
  repair(faces, rowOf)
  return { mesh: toMesh(cloud, faces, rowOf, read), dropped: work.dropped, splitParts: faces.splitParts, pairs }
}

/** The corner of triangle t that faces triangle m across an edge; -1 if they share none. */
function cornerTo(op: Int32Array, t: number, m: number): number {
  for (let c = t * 3; c < t * 3 + 3; c++) {
    const o = op[c]
    if (o >= 0 && ((o / 3) | 0) === m) return c
  }
  return -1
}

// ---- What the surface says at a point --------------------------------------------------------------------------

interface FieldReading { hit: SurfaceHit; axis: Float64Array; size: number }

/** Reads the fields under a point: the point of F nearest to it with its normal, the side of a cube and the axis of
 *  the cross there. The reading is overwritten by the next call. */
function fieldReader(ctx: RunContext, scale: number): (x: number, y: number, z: number) => FieldReading {
  const { field, cross } = ctx, spacing = ctx.sizing.spacing, corners = field.indices
  const reading: FieldReading = { hit: new SurfaceHit(), axis: new Float64Array(3), size: 0 }
  return (x, y, z) => {
    const { hit } = reading
    field.closest(x, y, z, hit)
    const c = hit.triangle * 3
    reading.size = scale * (hit.u * spacing[corners[c]] + hit.v * spacing[corners[c + 1]] + hit.w * spacing[corners[c + 2]])
    readCross(field, cross, hit, hit.nx, hit.ny, hit.nz, reading.axis, 0)
    return reading
  }
}

/** Size, axis and normal at every live vertex: those of its row of the cloud, or read from the fields where the
 *  vertex is no row. */
function framesOf(cloud: Cloud, work: WorkMesh, read: (x: number, y: number, z: number) => FieldReading): Frames {
  const { pos, row, vc } = work, n = work.vertices, rows = cloud.rows
  const size = new Float64Array(n), axis = new Float64Array(n * 3), normal = new Float64Array(n * 3)
  for (let v = 0; v < n; v++) {
    if (vc[v] < 0) continue
    const o = v * 3, r = row[v]
    if (r >= 0 && r < rows) {
      size[v] = cloud.sizes[r]
      for (let k = 0; k < 3; k++) { axis[o + k] = cloud.axes[r * 3 + k]; normal[o + k] = cloud.normals[r * 3 + k] }
    } else {
      const { hit, axis: u, size: h } = read(pos[o], pos[o + 1], pos[o + 2])
      size[v] = h
      axis[o] = u[0]; axis[o + 1] = u[1]; axis[o + 2] = u[2]
      normal[o] = hit.nx; normal[o + 1] = hit.ny; normal[o + 2] = hit.nz
    }
  }
  return { size, axis, normal }
}

// ---- Weights ---------------------------------------------------------------------------------------------------

/** The sine of the corner at vertex o between its edges to a and to b, seen along the normal (nx, ny, nz). */
function cornerSine(
  p: Float64Array, o: number, a: number, b: number, nx: number, ny: number, nz: number,
): number {
  const o3 = o * 3, a3 = a * 3, b3 = b * 3
  const ux = p[a3] - p[o3], uy = p[a3 + 1] - p[o3 + 1], uz = p[a3 + 2] - p[o3 + 2]
  const vx = p[b3] - p[o3], vy = p[b3 + 1] - p[o3 + 1], vz = p[b3 + 2] - p[o3 + 2]
  const l = Math.sqrt((ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz))
  if (!(l > 0)) return -1
  return ((uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz) / l
}

/** s of the quad (a, b, c, d): the least sine of its four corners, each seen along the normal of the quad, which is
 *  the cross product of its diagonals. 1 is a rectangle; 0 and below, a quad with a corner turned in or folded over;
 *  -1 one without area. */
function leastSine(p: Float64Array, a: number, b: number, c: number, d: number): number {
  const a3 = a * 3, b3 = b * 3, c3 = c * 3, d3 = d * 3
  const ex = p[c3] - p[a3], ey = p[c3 + 1] - p[a3 + 1], ez = p[c3 + 2] - p[a3 + 2]
  const fx = p[d3] - p[b3], fy = p[d3 + 1] - p[b3 + 1], fz = p[d3 + 2] - p[b3 + 2]
  let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
  if (!(l > 0)) return -1
  nx /= l; ny /= l; nz /= l
  return Math.min(cornerSine(p, a, b, d, nx, ny, nz), cornerSine(p, b, c, a, nx, ny, nz),
    cornerSine(p, c, d, b, nx, ny, nz), cornerSine(p, d, a, c, nx, ny, nz))
}

/** The weight of every pair, at both corners that face its edge: w = s (0.5 + 0.5 f l) for the quad (A, B, D, C) that
 *  pairing across the edge BC makes. f is 1 where BC runs diagonally to the axes of the cubes at its ends, l is 1
 *  where BC is as long as the diagonal of a cube. A locked edge weighs -1, and so does a pair whose quad would be
 *  folded: they are paired only when nothing else is left. */
function edgeWeights(work: WorkMesh, frames: Frames): Float32Array {
  const { tv, op, pos, locked } = work, { size, axis, normal } = frames
  const corners = work.triangles * 3, weight = new Float32Array(corners)
  for (let c = 0; c < corners; c++) {
    const o = op[c]
    if (tv[c] < 0 || o < c) continue
    if (locked[c] || locked[o]) { weight[c] = weight[o] = -1; continue }
    const A = tv[c], B = tv[next(c)], C = tv[prev(c)], D = tv[o], b3 = B * 3, c3 = C * 3
    const s = leastSine(pos, A, B, D, C)

    const dx = pos[c3] - pos[b3], dy = pos[c3 + 1] - pos[b3 + 1], dz = pos[c3 + 2] - pos[b3 + 2]
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
    // The axis at C is turned by quarter turns about its normal to the one nearest the axis at B; f is |sin 2 theta|
    // for the angle theta between BC and the mean of the two.
    const ux = axis[b3], uy = axis[b3 + 1], uz = axis[b3 + 2], wx = axis[c3], wy = axis[c3 + 1], wz = axis[c3 + 2]
    const nx = normal[c3], ny = normal[c3 + 1], nz = normal[c3 + 2]
    const tx = ny * wz - nz * wy, ty = nz * wx - nx * wz, tz = nx * wy - ny * wx
    const along = ux * wx + uy * wy + uz * wz, across = ux * tx + uy * ty + uz * tz
    let mx: number, my: number, mz: number
    if (Math.abs(along) >= Math.abs(across)) {
      const sign = along < 0 ? -1 : 1
      mx = ux + sign * wx; my = uy + sign * wy; mz = uz + sign * wz
    } else {
      const sign = across < 0 ? -1 : 1
      mx = ux + sign * tx; my = uy + sign * ty; mz = uz + sign * tz
    }
    const ml = Math.sqrt(mx * mx + my * my + mz * mz)
    let f = 0
    if (length > 0 && ml > 0) {
      const cos = Math.min(1, Math.abs(dx * mx + dy * my + dz * mz) / (length * ml))
      f = 2 * cos * Math.sqrt(1 - cos * cos)
    }
    const r = length / (Math.SQRT2 * (size[A] + size[B] + size[C] + size[D]) / 4)
    const l = r > 0 && r < Infinity ? Math.min(r, 1 / r) : 0

    // A pair that would fold weighs as a locked one: its quad would face along the normal of none of its corners.
    const a3 = A * 3, d3 = D * 3
    const ex = pos[d3] - pos[a3], ey = pos[d3 + 1] - pos[a3 + 1], ez = pos[d3 + 2] - pos[a3 + 2]
    const qx = ey * dz - ez * dy, qy = ez * dx - ex * dz, qz = ex * dy - ey * dx
    if (!(qx * normal[a3] + qy * normal[a3 + 1] + qz * normal[a3 + 2] > 0
      || qx * normal[b3] + qy * normal[b3 + 1] + qz * normal[b3 + 2] > 0
      || qx * normal[c3] + qy * normal[c3 + 1] + qz * normal[c3 + 2] > 0
      || qx * normal[d3] + qy * normal[d3 + 1] + qz * normal[d3 + 2] > 0)) { weight[c] = weight[o] = -1; continue }

    const w = s * (0.5 + 0.5 * f * l)
    weight[c] = weight[o] = w === w ? w : -1
  }
  return weight
}

// ---- The matching ----------------------------------------------------------------------------------------------

/** The pairs of two triangles whose four vertices are all rows of the cloud, as (A, B, D, C) across the edge BC,
 *  in rows. */
function pairsOf(cloud: Cloud, work: WorkMesh, mate: Int32Array): Uint32Array {
  const { tv, op, row } = work, T = work.triangles, rows = cloud.rows
  const out = new Uint32Array(T * 2)
  let n = 0
  for (let t = 0; t < T; t++) {
    const m = mate[t]
    if (tv[t * 3] < 0 || m <= t || m >= T) continue
    const c = cornerTo(op, t, m)
    const a = row[tv[c]], b = row[tv[next(c)]], d = row[tv[op[c]]], e = row[tv[prev(c)]]
    if (a < 0 || b < 0 || d < 0 || e < 0 || a >= rows || b >= rows || d >= rows || e >= rows) continue
    out[n++] = a; out[n++] = b; out[n++] = d; out[n++] = e
  }
  return out.slice(0, n)
}

/** An incremental run (2.13): the pairs of the run before, four rows each, are paired again wherever their two
 *  triangles are there again, before anything is weighed. So the mesh away from what changed stays the mesh it
 *  was, and is not paired anew from one end to the other. A pair that is taken here can still be given up by the
 *  search for paths, where no other way pairs every triangle. */
function takePrior(cloud: Cloud, work: WorkMesh, prior: Uint32Array, mate: Int32Array): Uint8Array {
  const { tv, op, row, vc } = work, n = work.vertices, rows = cloud.rows, corners = work.triangles * 3
  const vertexOf = new Int32Array(rows).fill(-1)
  for (let v = 0; v < n; v++) {
    const r = row[v]
    if (vc[v] >= 0 && r >= 0 && r < rows && vertexOf[r] < 0) vertexOf[r] = v
  }
  // The corner that faces every edge with a triangle on both sides, by the two vertices of the edge.
  const facing = new Map<number, number>()
  for (let c = 0; c < corners; c++) {
    if (tv[c] < 0 || op[c] < c) continue
    const a = tv[next(c)], b = tv[prev(c)]
    facing.set(a < b ? a * n + b : b * n + a, c)
  }
  /** Pairs the two triangles on the edge (b, d) if they are the quad (a, b, c, d). */
  const across = (a: number, b: number, c: number, d: number): void => {
    const x = facing.get(b < d ? b * n + d : d * n + b)
    if (x === undefined) return
    const A = tv[x], D = tv[op[x]]
    if (!((A === a && D === c) || (A === c && D === a))) return
    const t = (x / 3) | 0, o = (op[x] / 3) | 0
    if (mate[t] >= 0 || mate[o] >= 0) return
    mate[t] = o
    mate[o] = t
  }
  for (let q = 0; q + 3 < prior.length; q += 4) {
    if (prior[q] >= rows || prior[q + 1] >= rows || prior[q + 2] >= rows || prior[q + 3] >= rows) continue
    const a = vertexOf[prior[q]], b = vertexOf[prior[q + 1]], c = vertexOf[prior[q + 2]], d = vertexOf[prior[q + 3]]
    if (a < 0 || b < 0 || c < 0 || d < 0) continue
    across(a, b, c, d)
  }
  // Per triangle: 1 = it is in a pair of the run before.
  const firm = new Uint8Array(work.triangles)
  for (let t = 0; t < work.triangles; t++) if (mate[t] >= 0) firm[t] = 1
  return firm
}

/** Greedy: the pairs that weigh more than K.GREEDY_MIN, heaviest first, each taken when both its triangles are free. */
function takeBest(work: WorkMesh, weight: Float32Array, mate: Int32Array): void {
  const { tv, op } = work, corners = work.triangles * 3
  let n = 0
  for (let c = 0; c < corners; c++) if (tv[c] >= 0 && op[c] > c && weight[c] > K.GREEDY_MIN) n++
  const order = new Uint32Array(n)
  n = 0
  for (let c = 0; c < corners; c++) if (tv[c] >= 0 && op[c] > c && weight[c] > K.GREEDY_MIN) order[n++] = c
  order.sort((a, b) => weight[b] - weight[a] || a - b)
  for (let i = 0; i < n; i++) {
    const t = (order[i] / 3) | 0, o = (op[order[i]] / 3) | 0
    if (mate[t] < 0 && mate[o] < 0) { mate[t] = o; mate[o] = t }
  }
}

/** Pairs every triangle that is still free, by augmenting paths. The nodes are the triangles, 0 .. T-1, and for
 *  every triangle t with a border edge its partner T + t, which has t as its only neighbour. First without the
 *  partners, so that a triangle gets one only when there is no other way; then with them for what is still free.
 *
 *  One search grows a tree of alternating paths from a free triangle, the root. A node is even when a path of even
 *  length leads to it from the root; the search goes on from the even node that was reached at the least loss of
 *  weight. An edge between two even nodes closes a blossom, an odd ring, all of whose nodes become even; `base` says
 *  which blossom a node is in. `par` leads from a node back towards the root, for turning the path over. */
function* augment(
  work: WorkMesh, weight: Float32Array, mate: Int32Array, firm: Uint8Array | null = null,
): Generator<string, void> {
  const { tv, op } = work, T = work.triangles, nodes = T * 2
  const par = new Int32Array(nodes).fill(-1), base = new Int32Array(nodes), even = new Uint8Array(nodes)
  const mark = new Uint32Array(nodes), touched = new Int32Array(nodes), noted = new Int32Array(nodes + 2)
  // The even nodes that the search has still to go on from, as a binary heap: the node and the loss it was reached at.
  const heap = new Int32Array(nodes), heapLoss = new Float64Array(nodes)
  // A triangle whose search found nothing while the partners were left out, and every node of its tree: no path of
  // a later search can lead through them, so they are left out until the partners come in.
  const spent = new Uint8Array(nodes)
  const border = new Uint8Array(T)
  for (let i = 0; i < nodes; i++) base[i] = i
  for (let t = 0; t < T; t++) {
    const c = t * 3
    if (tv[c] >= 0 && (op[c] < 0 || op[c + 1] < 0 || op[c + 2] < 0)) border[t] = 1
  }
  // An edge of a seam is crossed only when nothing else is left: not even a point more at a border.
  const { locked } = work, drawn = locked.includes(2)
  let touchedCount = 0, heapCount = 0, notedCount = 0, stamp = 0, partners = false, across = !drawn
  /** The loss of the node that pop() gave last. */
  let reached = 0

  const find = (v: number): number => {
    while (base[v] !== v) v = base[v] = base[base[v]]
    return v
  }
  // The heap gives the node with the least loss first, and of two with the same loss the lower one.
  const push = (v: number, cost: number): void => {
    let i = heapCount++
    while (i > 0) {
      const up = (i - 1) >> 1, c = heapLoss[up]
      if (c < cost || (c === cost && heap[up] < v)) break
      heap[i] = heap[up]; heapLoss[i] = c
      i = up
    }
    heap[i] = v; heapLoss[i] = cost
  }
  const pop = (): number => {
    const top = heap[0]
    reached = heapLoss[0]
    const v = heap[--heapCount], cost = heapLoss[heapCount]
    let i = 0
    for (;;) {
      let j = 2 * i + 1
      if (j >= heapCount) break
      if (j + 1 < heapCount) {
        const l = heapLoss[j], r = heapLoss[j + 1]
        if (r < l || (r === l && heap[j + 1] < heap[j])) j++
      }
      const c = heapLoss[j]
      if (cost < c || (cost === c && v < heap[j])) break
      heap[i] = heap[j]; heapLoss[i] = c
      i = j
    }
    if (heapCount > 0) { heap[i] = v; heapLoss[i] = cost }
    return top
  }
  /** What the pair of node t with its mate weighs. */
  const held = (t: number): number => {
    const m = mate[t]
    if (t >= T || m >= T) return K.BORDER_WEIGHT
    // A pair of the run before is given up only for what no other path gives (2.13).
    return weight[cornerTo(op, t, m)] + (firm !== null && firm[t] ? K.LOCAL_FIRM : 0)
  }
  /** The base of the blossom that an edge between the even nodes a and b closes: where their ways to the root meet.
   *  The two ways are gone up in turn, a step each, so that the cost is the length of the ring and not that of the
   *  way to the root. */
  const meet = (a: number, b: number): number => {
    stamp++
    for (;;) {
      if (a >= 0) {
        a = find(a)
        if (mark[a] === stamp) return a
        mark[a] = stamp
        a = mate[a] < 0 ? -1 : par[mate[a]]
      }
      const other = a
      a = b
      b = other
    }
  }
  /** One side of a blossom, from the even node v up to its base b: every node on the way is noted, the odd ones
   *  become even at the loss of the node that closed the blossom, and par is turned so that a path can go round the
   *  ring either way. The bases are joined only after both sides are walked: the walk needs them as they were. */
  const walk = (v: number, b: number, child: number, cost: number): void => {
    for (let at = find(v); at !== b; at = find(v)) {
      const m = mate[v]
      noted[notedCount++] = at
      noted[notedCount++] = find(m)
      par[v] = child
      child = m
      if (!even[m]) { even[m] = 1; push(m, cost) }
      v = par[m]
    }
  }
  /** Looks from the node v, which was reached at the loss `cost`, across one of its edges to the node `to`. Returns
   *  true if `to` is free: then par leads from it back to the root. */
  const look = (root: number, v: number, to: number, w: number, cost: number): boolean => {
    if (mate[v] === to || spent[to] || find(v) === find(to)) return false
    if (to === root || (mate[to] >= 0 && par[mate[to]] >= 0)) {
      const b = meet(v, to)
      notedCount = 0
      walk(v, b, to, cost)
      walk(to, b, v, cost)
      for (let i = 0; i < notedCount; i++) {
        const r = find(noted[i])
        if (r !== b) base[r] = b
      }
    } else if (par[to] < 0) {
      par[to] = v
      touched[touchedCount++] = to
      const m = mate[to]
      if (m < 0) return true
      touched[touchedCount++] = m
      even[m] = 1
      push(m, cost + held(to) - w)
    }
    return false
  }
  /** The free node that the search from `root` ends at, or -1 if there is no augmenting path from it. */
  const search = (root: number): number => {
    heapCount = 0
    touched[0] = root
    touchedCount = 1
    even[root] = 1
    push(root, 0)
    while (heapCount > 0) {
      const v = pop(), cost = reached
      // A partner has no neighbour but its triangle, which is its mate.
      if (v >= T) continue
      for (let c = v * 3; c < v * 3 + 3; c++) {
        const o = op[c]
        if (o < 0 || (!across && locked[c] === 2)) continue
        const to = (o / 3) | 0
        if (look(root, v, to, weight[c], cost)) return to
      }
      if (partners && border[v] && look(root, v, T + v, K.BORDER_WEIGHT, cost)) return T + v
    }
    return -1
  }

  let looked = 0
  for (let phase = 0; phase < (drawn ? 3 : 2); phase++) {
    partners = phase >= 1
    across = !drawn || phase === 2
    if (partners) spent.fill(0)
    for (let root = 0; root < T; root++) {
      if (tv[root * 3] < 0 || mate[root] >= 0) continue
      const end = search(root)
      // The path from the end back to the root is turned over: every node on it gets the mate it was reached from.
      for (let v = end; v >= 0;) {
        const from = par[v], on = mate[from]
        mate[v] = from
        mate[from] = v
        if (firm !== null) {
          if (v < T) firm[v] = 0
          if (from < T) firm[from] = 0
        }
        v = on
      }
      for (let i = 0; i < touchedCount; i++) {
        const x = touched[i]
        par[x] = -1; base[x] = x; even[x] = 0
        if (end < 0 && !partners) spent[x] = 1
      }
      looked += touchedCount
      if (looked >= LOOKS_PER_YIELD) { looked = 0; yield STAGE }
    }
  }
}

// ---- Quads -----------------------------------------------------------------------------------------------------

/** The pairs as quads. A pair of two triangles is the quad (A, B, D, C) across their edge BC; a triangle paired with
 *  its partner is (A, B, M, C), with M a new vertex in the middle of its first border edge.
 *
 *  Every triangle has a mate by now. Should one have none, or should a pair lie on the same three vertices (its quad
 *  would have a vertex twice), the part it is in is split instead: a pair into four quads and a triangle into three,
 *  around a vertex in the middle of each and one in the middle of every edge. That keeps the result quads only, and
 *  the part is counted. */
function toQuads(work: WorkMesh, mate: Int32Array): Faces {
  const { tv, op, pos } = work, T = work.triangles, given = work.vertices
  /** Whether triangle t and its mate make a quad of four different vertices. */
  const whole = (t: number): boolean => {
    const m = mate[t]
    if (m < 0 || m >= T) return false
    const c = cornerTo(op, t, m)
    return tv[c] !== tv[op[c]]
  }
  let partnered = 0, faulty = 0
  for (let t = 0; t < T; t++) {
    if (tv[t * 3] < 0) continue
    if (mate[t] === T + t) partnered++
    else if (!whole(t)) faulty++
  }

  // The parts to split: every triangle that can be reached from a faulty one.
  let split: Uint8Array | null = null, splitParts = 0, splitTriangles = 0
  if (faulty > 0) {
    split = new Uint8Array(T)
    const stack = new Int32Array(T)
    for (let t0 = 0; t0 < T; t0++) {
      if (tv[t0 * 3] < 0 || split[t0] || mate[t0] === T + t0 || whole(t0)) continue
      splitParts++
      let depth = 0
      split[t0] = 1
      stack[depth++] = t0
      while (depth > 0) {
        const t = stack[--depth]
        splitTriangles++
        for (let c = t * 3; c < t * 3 + 3; c++) {
          const o = op[c] < 0 ? -1 : (op[c] / 3) | 0
          if (o >= 0 && !split[o]) { split[o] = 1; stack[depth++] = o }
        }
      }
    }
  }

  const quads = new Int32Array((T + splitTriangles * 2) * 4)
  const at = new Float64Array((given + partnered + splitTriangles * 4) * 3)
  at.set(pos.subarray(0, given * 3))
  let count = 0, vertices = given
  const quad = (a: number, b: number, c: number, d: number): void => {
    const q = count++ * 4
    quads[q] = a; quads[q + 1] = b; quads[q + 2] = c; quads[q + 3] = d
  }
  /** A new vertex in the middle of the given ones. */
  const middle = (a: number, b: number, c = -1, d = -1): number => {
    const o = vertices * 3, n = c < 0 ? 2 : d < 0 ? 3 : 4
    for (let k = 0; k < 3; k++) {
      at[o + k] = (at[a * 3 + k] + at[b * 3 + k] + (c < 0 ? 0 : at[c * 3 + k]) + (d < 0 ? 0 : at[d * 3 + k])) / n
    }
    return vertices++
  }
  // In a part that is split: the vertex in the middle of the edge that faces each corner, made when first asked for.
  const mid = split ? new Int32Array(T * 3).fill(-1) : null
  const midOf = (c: number): number => {
    const m = mid!
    if (m[c] < 0) {
      m[c] = middle(tv[next(c)], tv[prev(c)])
      if (op[c] >= 0) m[op[c]] = m[c]
    }
    return m[c]
  }

  for (let t = 0; t < T; t++) {
    const c0 = t * 3, m = mate[t]
    if (tv[c0] < 0) continue
    if (split && split[t]) {
      if (whole(t)) {
        if (m < t) continue
        const c = cornerTo(op, t, m), o = op[c], A = tv[c], B = tv[next(c)], C = tv[prev(c)], D = tv[o]
        const centre = middle(A, B, D, C)
        const ab = midOf(prev(c)), ca = midOf(next(c)), bd = midOf(next(o)), dc = midOf(prev(o))
        quad(A, ab, centre, ca); quad(B, bd, centre, ab); quad(D, dc, centre, bd); quad(C, ca, centre, dc)
      } else {
        const A = tv[c0], B = tv[c0 + 1], C = tv[c0 + 2], centre = middle(A, B, C)
        const ab = midOf(c0 + 2), bc = midOf(c0), ca = midOf(c0 + 1)
        quad(A, ab, centre, ca); quad(B, bc, centre, ab); quad(C, ca, centre, bc)
      }
    } else if (m === T + t) {
      const c = op[c0] < 0 ? c0 : op[c0 + 1] < 0 ? c0 + 1 : c0 + 2, B = tv[next(c)], C = tv[prev(c)]
      quad(tv[c], B, middle(B, C), C)
    } else if (m > t) {
      const c = cornerTo(op, t, m)
      quad(tv[c], tv[next(c)], tv[op[c]], tv[prev(c)])
    }
  }
  return { quads, count, at, vertices, splitParts }
}

/** Repair: a vertex that is not a cube and lies between exactly two quads, (v, a, x, b) and (v, b, y, a), is taken
 *  out, and the two become the one quad (a, x, b, y), unless that one would have a corner turned in. Taking one out
 *  can leave another between two quads that may go, so the four are looked at again. rowOf is -1 for every vertex
 *  that is no cube. */
function repair(faces: Faces, rowOf: Int32Array): void {
  const { quads, at } = faces, total = faces.count, n = faces.vertices
  // The quads at every vertex, as they are before anything is taken out. A quad that was joined to another one says
  // into which.
  const start = new Uint32Array(n + 1)
  for (let i = 0; i < total * 4; i++) start[quads[i] + 1]++
  for (let v = 0; v < n; v++) start[v + 1] += start[v]
  const items = new Uint32Array(total * 4), fill = start.slice(0, n), around = new Uint32Array(n)
  for (let i = 0; i < total * 4; i++) items[fill[quads[i]]++] = i >> 2
  for (let v = 0; v < n; v++) around[v] = start[v + 1] - start[v]
  const into = new Int32Array(total).fill(-1)

  const list = new Int32Array(n + total * 4)
  let head = 0, tail = 0, gone = 0
  for (let v = 0; v < n; v++) if (rowOf[v] < 0 && around[v] === 2) list[tail++] = v
  while (head < tail) {
    const v = list[head++]
    if (around[v] !== 2) continue
    let q1 = -1, q2 = -1
    for (let i = start[v]; i < start[v + 1] && q2 < 0; i++) {
      let q = items[i]
      while (into[q] >= 0) q = into[q]
      if (q1 < 0) q1 = q
      else if (q !== q1) q2 = q
    }
    if (q2 < 0) continue
    const o1 = q1 * 4, o2 = q2 * 4
    let k1 = 0, k2 = 0
    while (quads[o1 + k1] !== v) k1++
    while (quads[o2 + k2] !== v) k2++
    const a = quads[o1 + ((k1 + 1) & 3)], x = quads[o1 + ((k1 + 2) & 3)], b = quads[o1 + ((k1 + 3) & 3)]
    const y = quads[o2 + ((k2 + 2) & 3)]
    // Only a vertex inside the mesh: both its edges lie between the two quads.
    if (quads[o2 + ((k2 + 1) & 3)] !== b || quads[o2 + ((k2 + 3) & 3)] !== a || x === y) continue
    if (!(leastSine(at, a, x, b, y) > 0)) continue
    quads[o1] = a; quads[o1 + 1] = x; quads[o1 + 2] = b; quads[o1 + 3] = y
    into[q2] = q1
    gone++
    around[v] = 0
    around[a]--
    around[b]--
    // The four that are left each face another vertex now, or have a quad less.
    if (around[a] === 2 && rowOf[a] < 0) list[tail++] = a
    if (around[b] === 2 && rowOf[b] < 0) list[tail++] = b
    if (around[x] === 2 && rowOf[x] < 0) list[tail++] = x
    if (around[y] === 2 && rowOf[y] < 0) list[tail++] = y
  }
  if (gone === 0) return

  let kept = 0
  for (let q = 0; q < total; q++) {
    if (into[q] >= 0) continue
    if (kept < q) quads.copyWithin(kept * 4, q * 4, q * 4 + 4)
    kept++
  }
  faces.count = kept
}

/** The final snapshot, in arrays of its own: the cubes in their rows, bit for bit; behind them every other vertex
 *  that a quad uses, put on the surface, with normal, size and axis read from the fields there. */
function toMesh(
  cloud: Cloud, faces: Faces, rowOf: Int32Array, read: (x: number, y: number, z: number) => FieldReading,
): Snapshot {
  const { at, count } = faces, cubes = cloud.count
  const used = new Uint8Array(faces.vertices)
  for (let i = 0; i < count * 4; i++) used[faces.quads[i]] = 1
  let rows = cubes
  for (let v = 0; v < faces.vertices; v++) if (used[v] && rowOf[v] < 0) rowOf[v] = rows++

  const points = new Float32Array(rows * 3), normals = new Float32Array(rows * 3), axes = new Float32Array(rows * 3)
  const sizes = new Float32Array(rows), kinds = new Uint8Array(rows)
  points.set(cloud.positions.subarray(0, cubes * 3))
  normals.set(cloud.normals.subarray(0, cubes * 3))
  axes.set(cloud.axes.subarray(0, cubes * 3))
  sizes.set(cloud.sizes.subarray(0, cubes))
  kinds.set(cloud.kinds.subarray(0, cubes))
  for (let v = 0; v < faces.vertices; v++) {
    const row = rowOf[v]
    if (row < cubes) continue
    const { hit, axis, size } = read(at[v * 3], at[v * 3 + 1], at[v * 3 + 2]), o = row * 3
    points[o] = hit.x; points[o + 1] = hit.y; points[o + 2] = hit.z
    normals[o] = hit.nx; normals[o + 1] = hit.ny; normals[o + 2] = hit.nz
    axes[o] = axis[0]; axes[o + 1] = axis[1]; axes[o + 2] = axis[2]
    sizes[row] = size
    kinds[row] = KIND.ADDED
  }

  const quads = new Uint32Array(count * 4)
  for (let i = 0; i < count * 4; i++) quads[i] = rowOf[faces.quads[i]]
  return { points, normals, sizes, axes, kinds, quads }
}
