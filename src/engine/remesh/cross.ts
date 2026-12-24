// The cross field (docs/DESIGN.md, section 2.6): one unit tangent per vertex of F, meant up to quarter turns about the
// vertex normal. It says which way the rows of cubes run.
//
// Some vertices are told their direction: firmly on a sharp edge, a border or the border of a gap (along it), softly
// where a direction is painted or where the surface bends more one way than the other. Everywhere else the field is
// as smooth as it can be: a vertex takes the mean of its neighbours' crosses, each turned by the quarter turn that
// brings it closest. Plain sweeps of that carry a direction one edge per sweep, so the field is solved on ever
// coarser copies of F first; and where firm directions exist it is also flooded from them, which is exact on flat
// faces. Of the two answers each connected part keeps the smoother one.
import type { PreparedSource } from '../source'
import { buildCurvature, readCurvature, type Curvature } from '../source/curvature'
import { K, type BuildCross, type FieldSurface, type Lines, type PaintFields, type ReadCross, type Seams } from './contract'
import { beyondSeams, seamDirections } from './seams'

/** F, or a coarser copy of it. */
interface Level {
  n: number
  normals: Float32Array           // xyz per vertex, unit
  areas: Float32Array
  adjStart: Uint32Array           // vertex v has neighbours adj[adjStart[v] .. adjStart[v + 1] - 1]
  adj: Uint32Array
  wanted: Float32Array            // xyz per vertex: the direction it is told, a unit tangent
  firm: Float32Array              // per vertex: how firmly, 0 (not at all) to 1 (it is that direction)
  parent: Uint32Array | null      // per vertex: its vertex in the next coarser level
  axes: Float32Array              // xyz per vertex: the field
}

const NONE = 0xffffffff
/** Vertices are taken in order of their area, sorted into this many steps of it. */
const BUCKETS = 1024
/** Normals agree in steps of 1 / 64 of their dot product, so that rounding noise does not decide a pairing. */
const AGREE = 64
/** A group of a coarser level holds at most this many vertices of the finer one. */
const GROUP = 4

/** Any tangent of a normal: the world axis that it leans on least (x before y before z), put into its plane. */
function anyTangent(nx: number, ny: number, nz: number, out: Float32Array | Float64Array, at: number): void {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz)
  const k = ax <= ay && ax <= az ? 0 : ay <= az ? 1 : 2, lean = k === 0 ? nx : k === 1 ? ny : nz
  const x = (k === 0 ? 1 : 0) - lean * nx, y = (k === 1 ? 1 : 0) - lean * ny, z = (k === 2 ? 1 : 0) - lean * nz
  const l = Math.sqrt(x * x + y * y + z * z)
  out[at] = x / l; out[at + 1] = y / l; out[at + 2] = z / l
}

/** Puts a direction into the plane of a normal and gives it length 1. False, and nothing written, if it stands on
 *  the plane. */
function intoPlane(
  x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Float32Array | Float64Array, at: number,
): boolean {
  const along = x * nx + y * ny + z * nz
  x -= along * nx; y -= along * ny; z -= along * nz
  const l = Math.sqrt(x * x + y * y + z * z)
  if (!(l > 1e-6)) return false
  out[at] = x / l; out[at + 1] = y / l; out[at + 2] = z / l
  return true
}

// ---- What the vertices are told --------------------------------------------------------------------------------

/** The way the model bends at the vertices of F that are not vertices of the model: the tensors of the corners of the
 *  model triangle they lie in, by their weights there, read on their own normal. Direction xyz and anisotropy, four
 *  numbers per vertex of F; the model's own vertices are left at zero. */
function bendBetween(source: PreparedSource, field: FieldSurface, curvature: Curvature): Float32Array {
  const { positions: p, indices } = source, { tensors } = curvature
  const f = field.positions, normals = field.vertexNormals, own = field.sourceVertices
  const bend = new Float32Array(field.vertexCount * 4), done = new Uint8Array(field.vertexCount)
  const read = new Float64Array(4), tensor = new Float64Array(6)
  for (let c = 0; c < field.indices.length; c++) {
    const x = field.indices[c]
    if (x < own || done[x]) continue
    done[x] = 1
    const t = field.parent[(c / 3) | 0] * 3, ia = indices[t], ib = indices[t + 1], ic = indices[t + 2]
    const a = ia * 3, b = ib * 3, cc = ic * 3, o = x * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[cc] - p[a], vy = p[cc + 1] - p[a + 1], vz = p[cc + 2] - p[a + 2]
    const wx = f[o] - p[a], wy = f[o + 1] - p[a + 1], wz = f[o + 2] - p[a + 2]
    const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz
    const wu = wx * ux + wy * uy + wz * uz, wv = wx * vx + wy * vy + wz * vz, det = uu * vv - uv * uv
    const sb = det > 0 ? (vv * wu - uv * wv) / det : 0, sc = det > 0 ? (uu * wv - uv * wu) / det : 0, sa = 1 - sb - sc
    for (let k = 0; k < 6; k++) tensor[k] = sa * tensors[ia * 6 + k] + sb * tensors[ib * 6 + k] + sc * tensors[ic * 6 + k]
    readCurvature(tensor[0], tensor[1], tensor[2], tensor[3], tensor[4], tensor[5],
      normals[o], normals[o + 1], normals[o + 2], curvature.flat, read)
    bend[x * 4] = read[0]; bend[x * 4 + 1] = read[1]; bend[x * 4 + 2] = read[2]; bend[x * 4 + 3] = read[3]
  }
  return bend
}

/** The direction every vertex of F is told, and how firmly. */
function constraints(
  source: PreparedSource, field: FieldSurface, lines: Lines, paint: PaintFields, seams: Seams | null, rest: Float32Array | null,
): { wanted: Float32Array; firm: Float32Array } {
  const n = field.vertexCount, normals = field.vertexNormals, p = source.positions
  const wanted = new Float32Array(n * 3), firm = new Float32Array(n)
  // On a line the line decides, also where it leaves the vertex free: a corner.
  const onLine = new Uint8Array(n)
  const tell = (x: number, dx: number, dy: number, dz: number): void => {
    const o = x * 3
    onLine[x] = 1
    if (intoPlane(dx, dy, dz, normals[o], normals[o + 1], normals[o + 2], wanted, o)) firm[x] = 1
  }

  // A point inside a line edge runs along the edge. A vertex of the model on a line runs along the mean of its line
  // edges, each taken the way that agrees with the first.
  const vertices = source.vertexCount, first = new Float64Array(vertices * 3), mean = new Float64Array(vertices * 3)
  const met = new Uint8Array(vertices)
  for (let e = 0; e < source.edges.count; e++) {
    if (!lines.edgeLine[e]) continue
    const a = source.edges.vertices[e * 2], b = source.edges.vertices[e * 2 + 1]
    let dx = p[b * 3] - p[a * 3], dy = p[b * 3 + 1] - p[a * 3 + 1], dz = p[b * 3 + 2] - p[a * 3 + 2]
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (!(l > 0)) continue
    dx /= l; dy /= l; dz /= l
    for (let k = 1; k < field.edgeSegments[e]; k++) tell(field.edgeStart[e] + k - 1, dx, dy, dz)
    for (let end = 0; end < 2; end++) {
      const v = end === 0 ? a : b, o = v * 3
      if (!met[v]) {
        met[v] = 1
        first[o] = mean[o] = dx; first[o + 1] = mean[o + 1] = dy; first[o + 2] = mean[o + 2] = dz
      } else {
        const s = first[o] * dx + first[o + 1] * dy + first[o + 2] * dz < 0 ? -1 : 1
        mean[o] += s * dx; mean[o + 1] += s * dy; mean[o + 2] += s * dz
      }
    }
  }
  for (let v = 0; v < vertices && v < n; v++) {
    if (lines.vertexKind[v] === 1 && met[v]) tell(v, mean[v * 3], mean[v * 3 + 1], mean[v * 3 + 2])
    else if (lines.vertexKind[v] !== 0) onLine[v] = 1
  }

  // The lines drawn by hand: a seam and the middle of a flow hold as a hard edge does, where no hard edge is.
  const drawn = seams ? seamDirections(field, seams) : null
  if (drawn) {
    for (let x = 0; x < n; x++) {
      if (drawn.firm[x] >= 1 && !onLine[x]) tell(x, drawn.way[x * 3], drawn.way[x * 3 + 1], drawn.way[x * 3 + 2])
    }
  }

  // Further from them than they reach the field is the one without them: a line changes what is around it alone.
  const far = seams && rest ? beyondSeams(field, seams) : null
  if (far && rest) for (let x = 0; x < n; x++) if (far[x] && !onLine[x]) tell(x, rest[x * 3], rest[x * 3 + 1], rest[x * 3 + 2])

  // Everywhere else: softly what is painted, and where little or nothing is painted the way the model bends most.
  // Both are directions up to quarter turns, so they are added as numbers z = e^(i 4 angle) in the basis of the vertex.
  const curvature = buildCurvature(source), bend = bendBetween(source, field, curvature)
  const z = paint.direction, basis = new Float64Array(6), own = Math.min(field.sourceVertices, vertices)
  for (let x = 0; x < n; x++) {
    if (onLine[x]) continue
    let re = z[x * 2], im = z[x * 2 + 1]
    if (drawn && drawn.firm[x] > 0) {
      // Beside a flow: its direction goes over what is painted, as firmly as it is felt there.
      field.basis(x, basis)
      const w = drawn.firm[x], dx = drawn.way[x * 3], dy = drawn.way[x * 3 + 1], dz = drawn.way[x * 3 + 2]
      const c = dx * basis[0] + dy * basis[1] + dz * basis[2], s = dx * basis[3] + dy * basis[4] + dz * basis[5], l = c * c + s * s
      if (l > 0.01) {
        const c2 = (c * c - s * s) / l, s2 = (2 * c * s) / l
        re = (1 - w) * re + w * (c2 * c2 - s2 * s2); im = (1 - w) * im + w * 2 * c2 * s2
      }
    }
    const painted = Math.min(1, Math.sqrt(re * re + im * im))
    const anisotropy = x < own ? curvature.anisotropy[x] : bend[x * 4 + 3]
    const bends = anisotropy >= K.ANISOTROPY_MIN && painted < 1
    if (painted === 0 && !bends) continue
    field.basis(x, basis)
    if (bends) {
      const d = x < own ? curvature.directions : bend, o = x < own ? x * 3 : x * 4
      const c = d[o] * basis[0] + d[o + 1] * basis[1] + d[o + 2] * basis[2]
      const s = d[o] * basis[3] + d[o + 1] * basis[4] + d[o + 2] * basis[5], l = c * c + s * s
      if (l > 1e-12) {
        // The angle of the direction doubled, and doubled again.
        const c2 = (c * c - s * s) / l, s2 = (2 * c * s) / l, pull = (1 - painted) * K.CURVATURE_PULL * anisotropy
        re += pull * (c2 * c2 - s2 * s2); im += pull * 2 * c2 * s2
      }
    }
    const size = Math.sqrt(re * re + im * im)
    if (!(size > 1e-6)) continue
    const angle = Math.atan2(im, re) / 4, c = Math.cos(angle), s = Math.sin(angle), o = x * 3
    wanted[o] = c * basis[0] + s * basis[3]; wanted[o + 1] = c * basis[1] + s * basis[4]
    wanted[o + 2] = c * basis[2] + s * basis[5]
    firm[x] = Math.min(1, size)
  }
  return { wanted, firm }
}

// ---- Solving ---------------------------------------------------------------------------------------------------

/** The next coarser level: groups of neighbouring vertices whose normals agree. Null when grouping no longer makes
 *  the level smaller by a tenth.
 *  The vertices are gone through smallest first. Each that is still free takes the free neighbour whose normal agrees
 *  best with its own (of equals the smaller, then the lower); then each that found none joins the group of its best
 *  neighbour, while that has room. So no vertex with a neighbour of its side stays alone. */
function coarsen(fine: Level): Level | null {
  const { n, normals: N, areas: A, adjStart, adj } = fine
  let largest = 0
  for (let i = 0; i < n; i++) if (A[i] > largest) largest = A[i]
  const start = new Uint32Array(BUCKETS + 1), bucket = new Uint16Array(n)
  for (let i = 0; i < n; i++) {
    bucket[i] = largest > 0 ? Math.min(BUCKETS - 1, Math.floor(Math.sqrt(A[i] / largest) * BUCKETS)) : 0
    start[bucket[i] + 1]++
  }
  for (let b = 0; b < BUCKETS; b++) start[b + 1] += start[b]
  const order = new Uint32Array(n)
  for (let i = 0; i < n; i++) order[start[bucket[i]]++] = i

  const parent = new Uint32Array(n).fill(NONE), members = new Uint8Array(n), area = new Float64Array(n)
  let m = 0
  const agree = (i: number, j: number): number =>
    Math.round((N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2]) * AGREE)
  for (let q = 0; q < n; q++) {
    const i = order[q]
    if (parent[i] !== NONE) continue
    let best = NONE, bestAgree = 0, bestArea = Infinity
    for (let s = adjStart[i]; s < adjStart[i + 1]; s++) {
      const j = adj[s]
      if (parent[j] !== NONE || j === i) continue
      const d = agree(i, j)
      if (d > bestAgree || (d === bestAgree && d > 0 && (A[j] < bestArea || (A[j] === bestArea && j < best)))) {
        best = j; bestAgree = d; bestArea = A[j]
      }
    }
    if (best === NONE) continue
    parent[i] = parent[best] = m
    members[m] = 2
    area[m++] = A[i] + A[best]
  }
  for (let q = 0; q < n; q++) {
    const i = order[q]
    if (parent[i] !== NONE) continue
    let best = NONE, bestAgree = 0, bestArea = Infinity
    for (let s = adjStart[i]; s < adjStart[i + 1]; s++) {
      const j = adj[s], g = parent[j]
      if (g === NONE || members[g] >= GROUP) continue
      const d = agree(i, j)
      if (d > bestAgree || (d === bestAgree && d > 0 && (area[g] < bestArea || (area[g] === bestArea && g < best)))) {
        best = g; bestAgree = d; bestArea = area[g]
      }
    }
    if (best === NONE) {
      parent[i] = m
      members[m] = 1
      area[m++] = A[i]
    } else {
      parent[i] = best
      members[best]++
      area[best] += A[i]
    }
  }
  if (m > n * 0.9) return null

  // A group has the normal and the area of its vertices together, and is told what the heaviest of them is told.
  const sum = new Float64Array(m * 3), heaviest = new Float64Array(m), told = new Int32Array(m).fill(-1)
  const eldest = new Int32Array(m).fill(-1)
  for (let i = 0; i < n; i++) {
    const g = parent[i], o = i * 3
    sum[g * 3] += N[o] * A[i]; sum[g * 3 + 1] += N[o + 1] * A[i]; sum[g * 3 + 2] += N[o + 2] * A[i]
    if (eldest[g] < 0) eldest[g] = i
    if (fine.firm[i] * A[i] > heaviest[g]) { heaviest[g] = fine.firm[i] * A[i]; told[g] = i }
  }
  const normals = new Float32Array(m * 3), wanted = new Float32Array(m * 3), firm = new Float32Array(m)
  for (let g = 0; g < m; g++) {
    const o = g * 3, l = Math.sqrt(sum[o] * sum[o] + sum[o + 1] * sum[o + 1] + sum[o + 2] * sum[o + 2])
    if (l > 1e-20) { normals[o] = sum[o] / l; normals[o + 1] = sum[o + 1] / l; normals[o + 2] = sum[o + 2] / l }
    else normals.set(N.subarray(eldest[g] * 3, eldest[g] * 3 + 3), o)
    const i = told[g]
    if (i < 0) continue
    const w = fine.wanted
    if (intoPlane(w[i * 3], w[i * 3 + 1], w[i * 3 + 2], normals[o], normals[o + 1], normals[o + 2], wanted, o)) {
      firm[g] = fine.firm[i]
    }
  }

  // Two groups are neighbours if vertices of theirs are.
  const childStart = new Uint32Array(m + 1)
  for (let i = 0; i < n; i++) childStart[parent[i] + 1]++
  for (let g = 0; g < m; g++) childStart[g + 1] += childStart[g]
  const fill = childStart.slice(0, m), children = new Uint32Array(n)
  for (let i = 0; i < n; i++) children[fill[parent[i]]++] = i
  const seen = new Int32Array(m).fill(-1), groupStart = new Uint32Array(m + 1), list = new Uint32Array(adj.length)
  let count = 0
  for (let g = 0; g < m; g++) {
    seen[g] = g
    for (let q = childStart[g]; q < childStart[g + 1]; q++) {
      const i = children[q]
      for (let s = adjStart[i]; s < adjStart[i + 1]; s++) {
        const h = parent[adj[s]]
        if (seen[h] !== g) { seen[h] = g; list[count++] = h }
      }
    }
    groupStart[g + 1] = count
  }
  fine.parent = parent
  return {
    n: m, normals, areas: Float32Array.from(area.subarray(0, m)), adjStart: groupStart, adj: list.slice(0, count),
    wanted, firm, parent: null, axes: new Float32Array(m * 3),
  }
}

/** A start that depends on nothing: what a vertex is told if it is told anything, else any tangent. */
function begin(level: Level): void {
  const { n, normals: N, axes, wanted, firm } = level
  for (let i = 0; i < n; i++) {
    const o = i * 3
    if (firm[i] > 0) { axes[o] = wanted[o]; axes[o + 1] = wanted[o + 1]; axes[o + 2] = wanted[o + 2] }
    else anyTangent(N[o], N[o + 1], N[o + 2], axes, o)
  }
}

/** One sweep, the vertices in index order, each using what the ones before it have become. A vertex becomes the mean
 *  of its neighbours' crosses: one after the other is added to the sum so far, of the two axes of each cross the pair
 *  that agrees best, the neighbour's turned over if they point against each other. What the vertex is told comes
 *  last, as one more neighbour that outweighs the others by firm / (1 - firm). */
function sweep(level: Level): void {
  const { n, normals: N, axes: O, wanted, firm, adjStart, adj } = level
  for (let i = 0; i < n; i++) {
    const o = i * 3, nx = N[o], ny = N[o + 1], nz = N[o + 2], end = adjStart[i + 1]
    let sx = O[o], sy = O[o + 1], sz = O[o + 2], weight = 0
    for (let s = adjStart[i]; s <= end; s++) {
      let bx: number, by: number, bz: number, mx: number, my: number, mz: number, w: number
      if (s < end) {
        const j = adj[s] * 3
        bx = O[j]; by = O[j + 1]; bz = O[j + 2]; mx = N[j]; my = N[j + 1]; mz = N[j + 2]; w = 1
      } else {
        const f = firm[i]
        if (f === 0) break
        bx = wanted[o]; by = wanted[o + 1]; bz = wanted[o + 2]; mx = nx; my = ny; mz = nz
        if (f >= 1) { sx = bx; sy = by; sz = bz; weight = 1; break }
        w = (weight * f) / (1 - f)
      }
      // The other axis of each cross.
      const tx = ny * sz - nz * sy, ty = nz * sx - nx * sz, tz = nx * sy - ny * sx
      const cx = my * bz - mz * by, cy = mz * bx - mx * bz, cz = mx * by - my * bx
      const d00 = sx * bx + sy * by + sz * bz, d01 = sx * cx + sy * cy + sz * cz
      const d10 = tx * bx + ty * by + tz * bz, d11 = tx * cx + ty * cy + tz * cz
      let best = Math.abs(d00), ax = sx, ay = sy, az = sz, qx = bx, qy = by, qz = bz, sign = d00
      if (Math.abs(d01) > best) { best = Math.abs(d01); qx = cx; qy = cy; qz = cz; sign = d01 }
      if (Math.abs(d10) > best) { best = Math.abs(d10); ax = tx; ay = ty; az = tz; qx = bx; qy = by; qz = bz; sign = d10 }
      if (Math.abs(d11) > best) { ax = tx; ay = ty; az = tz; qx = cx; qy = cy; qz = cz; sign = d11 }
      const f = sign < 0 ? -w : w
      sx = ax * weight + qx * f; sy = ay * weight + qy * f; sz = az * weight + qz * f
      weight += w
      const along = sx * nx + sy * ny + sz * nz
      sx -= along * nx; sy -= along * ny; sz -= along * nz
      const l = Math.sqrt(sx * sx + sy * sy + sz * sz)
      if (l > 1e-20) { sx /= l; sy /= l; sz /= l }
    }
    if (weight > 0 && sx * sx + sy * sy + sz * sz > 0.5) { O[o] = sx; O[o + 1] = sy; O[o + 2] = sz }
  }
}

/** Every vertex of the finer level takes the direction of its group, put into its own plane. */
function hand(coarse: Level, fine: Level): void {
  const parent = fine.parent!, { normals: N, axes } = fine
  for (let i = 0; i < fine.n; i++) {
    const g = parent[i] * 3, o = i * 3, from = coarse.axes
    if (!intoPlane(from[g], from[g + 1], from[g + 2], N[o], N[o + 1], N[o + 2], axes, o)) {
      anyTangent(N[o], N[o + 1], N[o + 2], axes, o)
    }
  }
}

/** Solves from the coarsest level down: there a direction crosses the whole model in a few sweeps. */
function solveByLevels(base: Level): void {
  const levels = [base]
  for (;;) {
    const top = levels[levels.length - 1]
    if (top.n <= K.CROSS_TOP) break
    const coarser = coarsen(top)
    if (!coarser) break
    levels.push(coarser)
  }
  begin(levels[levels.length - 1])
  for (let l = levels.length - 1; l >= 0; l--) {
    for (let s = 0; s < K.CROSS_SWEEPS; s++) sweep(levels[l])
    if (l > 0) hand(levels[l], levels[l - 1])
  }
}

/** Solves from the vertices that are told firmly: breadth first from them, in index order, every vertex taking the
 *  direction of the one it was reached from; then the sweeps. */
function solveByFlood(level: Level): void {
  const { n, normals: N, axes, firm, adjStart, adj } = level
  begin(level)
  const reached = new Uint8Array(n), queue = new Uint32Array(n)
  let head = 0, tail = 0
  for (let i = 0; i < n; i++) if (firm[i] >= 1) { reached[i] = 1; queue[tail++] = i }
  while (head < tail) {
    const i = queue[head++], o = i * 3
    for (let s = adjStart[i]; s < adjStart[i + 1]; s++) {
      const j = adj[s]
      if (reached[j]) continue
      reached[j] = 1
      queue[tail++] = j
      intoPlane(axes[o], axes[o + 1], axes[o + 2], N[j * 3], N[j * 3 + 1], N[j * 3 + 2], axes, j * 3)
    }
  }
  for (let s = 0; s < K.CROSS_SWEEPS; s++) sweep(level)
}

/** How far the field is from smooth, per connected part: over its edges, 1 - the best agreement of the two crosses. */
function roughness(level: Level, part: Uint32Array, parts: number): Float64Array {
  const { n, normals: N, axes: O, adjStart, adj } = level, rough = new Float64Array(parts)
  for (let i = 0; i < n; i++) {
    const o = i * 3, sx = O[o], sy = O[o + 1], sz = O[o + 2]
    const tx = N[o + 1] * sz - N[o + 2] * sy, ty = N[o + 2] * sx - N[o] * sz, tz = N[o] * sy - N[o + 1] * sx
    for (let s = adjStart[i]; s < adjStart[i + 1]; s++) {
      const j = adj[s] * 3
      if (j <= o) continue
      const bx = O[j], by = O[j + 1], bz = O[j + 2]
      const cx = N[j + 1] * bz - N[j + 2] * by, cy = N[j + 2] * bx - N[j] * bz, cz = N[j] * by - N[j + 1] * bx
      rough[part[i]] += 1 - Math.max(
        Math.abs(sx * bx + sy * by + sz * bz), Math.abs(sx * cx + sy * cy + sz * cz),
        Math.abs(tx * bx + ty * by + tz * bz), Math.abs(tx * cx + ty * cy + tz * cz))
    }
  }
  return rough
}

export const buildCross: BuildCross = (source, field, lines, paint, seams = null, rest = null) => {
  const n = field.vertexCount, { wanted, firm } = constraints(source, field, lines, paint, seams, rest)
  const byLevels: Level = {
    n, normals: field.vertexNormals, areas: field.vertexAreas, adjStart: field.adjStart, adj: field.adj,
    wanted, firm, parent: null, axes: new Float32Array(n * 3),
  }
  solveByLevels(byLevels)
  let told = false
  for (let i = 0; i < n && !told; i++) told = firm[i] >= 1
  if (!told) return byLevels.axes

  // The connected parts of F, numbered by their lowest vertex, and which of them have a vertex that is told firmly.
  const { adjStart, adj } = field, part = new Uint32Array(n).fill(NONE), queue = new Uint32Array(n)
  let parts = 0
  for (let v = 0; v < n; v++) {
    if (part[v] !== NONE) continue
    let head = 0, tail = 0
    part[v] = parts
    queue[tail++] = v
    while (head < tail) {
      const i = queue[head++]
      for (let s = adjStart[i]; s < adjStart[i + 1]; s++) {
        const j = adj[s]
        if (part[j] === NONE) { part[j] = parts; queue[tail++] = j }
      }
    }
    parts++
  }
  const byFlood: Level = { ...byLevels, parent: null, axes: new Float32Array(n * 3) }
  solveByFlood(byFlood)
  const partTold = new Uint8Array(parts)
  for (let i = 0; i < n; i++) if (firm[i] >= 1) partTold[part[i]] = 1
  const rough = roughness(byLevels, part, parts), roughFlood = roughness(byFlood, part, parts)
  const cross = byLevels.axes
  for (let i = 0; i < n; i++) {
    const g = part[i]
    if (partTold[g] && roughFlood[g] < rough[g]) cross.set(byFlood.axes.subarray(i * 3, i * 3 + 3), i * 3)
  }
  return cross
}

/** The triangles of F around which the cross does not come back to itself, in rising order: going from corner to
 *  corner, each cross turned by the quarter turn that brings it closest to the one before, it arrives turned. There
 *  a row of cubes ends or one more begins, and no square lattice fits around it. */
export function singularTriangles(field: FieldSurface, cross: Float32Array): Uint32Array {
  const { indices, vertexNormals: N } = field
  /** How many quarter turns the cross of vertex j is from that of vertex i. */
  const turns = (i: number, j: number): number => {
    const a = i * 3, b = j * 3, bx = cross[b], by = cross[b + 1], bz = cross[b + 2]
    const cx = N[b + 1] * bz - N[b + 2] * by, cy = N[b + 2] * bx - N[b] * bz, cz = N[b] * by - N[b + 1] * bx
    const along = cross[a] * bx + cross[a + 1] * by + cross[a + 2] * bz
    const across = cross[a] * cx + cross[a + 1] * cy + cross[a + 2] * cz
    return Math.abs(along) >= Math.abs(across) ? (along >= 0 ? 0 : 2) : (across >= 0 ? 1 : 3)
  }
  const found: number[] = []
  for (let c = 0; c < indices.length; c += 3) {
    const i = indices[c], j = indices[c + 1], k = indices[c + 2]
    if ((turns(i, j) + turns(j, k) + turns(k, i)) % 4 !== 0) found.push(c / 3)
  }
  return Uint32Array.from(found)
}

export const readCross: ReadCross = (field, cross, hit, nx, ny, nz, out, at) => {
  // The corner the hit leans on most is taken as it is; the crosses of the other two are turned by the quarter turn
  // about their own normal that brings them closest to it. Then the three are added by their weights.
  const t = hit.triangle * 3, lead = hit.u >= hit.v && hit.u >= hit.w ? 0 : hit.v >= hit.w ? 1 : 2
  const r = field.indices[t + lead] * 3, rx = cross[r], ry = cross[r + 1], rz = cross[r + 2]
  const weight = lead === 0 ? hit.u : lead === 1 ? hit.v : hit.w, N = field.vertexNormals
  let x = weight * rx, y = weight * ry, z = weight * rz
  for (let k = 0; k < 3; k++) {
    if (k === lead) continue
    const w = k === 0 ? hit.u : k === 1 ? hit.v : hit.w, j = field.indices[t + k] * 3
    const bx = cross[j], by = cross[j + 1], bz = cross[j + 2]
    const cx = N[j + 1] * bz - N[j + 2] * by, cy = N[j + 2] * bx - N[j] * bz, cz = N[j] * by - N[j + 1] * bx
    const along = rx * bx + ry * by + rz * bz, across = rx * cx + ry * cy + rz * cz
    if (Math.abs(along) >= Math.abs(across)) {
      const f = along < 0 ? -w : w
      x += f * bx; y += f * by; z += f * bz
    } else {
      const f = across < 0 ? -w : w
      x += f * cx; y += f * cy; z += f * cz
    }
  }
  // Into the plane of the normal. If the sum stands on it, the leading corner alone; if that does too, any tangent.
  if (intoPlane(x, y, z, nx, ny, nz, out, at)) return
  if (!intoPlane(rx, ry, rz, nx, ny, nz, out, at)) anyTangent(nx, ny, nz, out, at)
}
