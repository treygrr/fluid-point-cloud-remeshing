// Cleaning a dropped mesh: weld, drop broken and doubled triangles, close the gaps that flat triangles would leave,
// and make the winding agree. Never fails on a non-manifold mesh; throws only when no triangle is left.
import { buildEdges, type EdgeTable } from './edges'

export interface CleanReport {
  /** Vertices merged into another one. */
  welded: number
  /** Triangles dropped: collapsed, flat, doubled, or with a broken index or coordinate. */
  dropped: number
  /** Triangles turned over so that neighbours agree. */
  flipped: number
  /** The whole mesh was inside out and has been turned. */
  insideOut: boolean
  /** Edges with more than two triangles, before the sheets that touch there were taken apart. */
  nonManifoldEdges: number
}

export interface CleanMesh {
  positions: Float32Array
  indices: Uint32Array
  edges: EdgeTable
  /** Per triangle, the one of the input that it is, or is a part of. */
  origin: Uint32Array
  report: CleanReport
}

/** Triangles, and per triangle the one of the input that it came from. */
interface Faces { indices: Uint32Array; origin: Uint32Array }

/** Merges vertices closer than `tolerance`. Returns the representative of every vertex (its own id if kept). */
function weld(positions: Float32Array, used: Uint8Array, min: number[], tolerance: number): Uint32Array {
  const n = used.length
  const target = new Uint32Array(n)
  let bits = 4
  while (1 << bits < n * 2) bits++
  const mask = (1 << bits) - 1
  const head = new Int32Array(mask + 1).fill(-1), next = new Int32Array(n).fill(-1)
  const inv = 1 / (tolerance * 8), limit = tolerance * tolerance, reach = 0.125
  const hash = (i: number, j: number, k: number): number => {
    let h = Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
    return (h ^ (h >>> 13)) & mask
  }
  for (let v = 0; v < n; v++) {
    target[v] = v
    if (!used[v]) continue
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2]
    const gx = (x - min[0]) * inv, gy = (y - min[1]) * inv, gz = (z - min[2]) * inv
    // Nearly always one cell; more only when the point is within the tolerance of a cell wall.
    const i0 = Math.floor(gx - reach), i1 = Math.floor(gx + reach)
    const j0 = Math.floor(gy - reach), j1 = Math.floor(gy + reach)
    const k0 = Math.floor(gz - reach), k1 = Math.floor(gz + reach)
    let found = -1
    for (let i = i0; i <= i1 && found < 0; i++) {
      for (let j = j0; j <= j1 && found < 0; j++) {
        for (let k = k0; k <= k1 && found < 0; k++) {
          for (let o = head[hash(i, j, k)]; o >= 0; o = next[o]) {
            const dx = positions[o * 3] - x, dy = positions[o * 3 + 1] - y, dz = positions[o * 3 + 2] - z
            if (dx * dx + dy * dy + dz * dz <= limit) { found = o; break }
          }
        }
      }
    }
    if (found >= 0) target[v] = found
    else {
      const h = hash(Math.floor(gx), Math.floor(gy), Math.floor(gz))
      next[v] = head[h]; head[h] = v
    }
  }
  return target
}

/** Drops triangles with a repeated vertex, and every triangle that uses the same three vertices as an earlier one. */
function dropCollapsed({ indices, origin }: Faces): Faces {
  const n = indices.length / 3
  let bits = 4
  while (1 << bits < n * 2) bits++
  const mask = (1 << bits) - 1
  const table = new Int32Array(mask + 1).fill(-1)
  const sorted = new Uint32Array(n * 3)
  let kept = 0
  const out = new Uint32Array(n * 3), from = new Uint32Array(n)
  for (let t = 0; t < n; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2]
    if (a === b || b === c || c === a) continue
    const lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi
    let h = Math.imul(lo, 73856093) ^ Math.imul(mid, 19349663) ^ Math.imul(hi, 83492791)
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
    h = (h ^ (h >>> 13)) & mask
    let seen = false
    while (table[h] >= 0) {
      const o = table[h] * 3
      if (sorted[o] === lo && sorted[o + 1] === mid && sorted[o + 2] === hi) { seen = true; break }
      h = (h + 1) & mask
    }
    if (seen) continue
    table[h] = kept
    sorted[kept * 3] = lo; sorted[kept * 3 + 1] = mid; sorted[kept * 3 + 2] = hi
    out[kept * 3] = a; out[kept * 3 + 1] = b; out[kept * 3 + 2] = c
    from[kept] = origin[t]
    kept++
  }
  return { indices: out.slice(0, kept * 3), origin: from.slice(0, kept) }
}

/** A flap this small, in triangles of one of its sides, is taken away whole. */
const FLAP = 4

/** Takes away the small flaps that are folded flat: two triangles back to back on the same three vertices, as quads
 *  that share two of their sides leave them. Keeping one of the two would open a hole there. Where a whole part of the
 *  model is doubled so, or a large piece of one, nothing is done: dropCollapsed keeps one side of it. */
function dropFlaps(faces: Faces, vertexCount: number): Faces {
  const { indices, origin } = faces
  const n = indices.length / 3, first = new Map<string, number>(), twin = new Int32Array(n).fill(-1)
  let any = false
  for (let t = 0; t < n; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2]
    if (a === b || b === c || c === a) continue
    // The same three vertices, from the smallest on: round one way for a triangle, and the other for its back.
    const low = Math.min(a, b, c), [x, y] = a === low ? [b, c] : b === low ? [c, a] : [a, b]
    const back = first.get(`${low},${y},${x}`)
    if (back !== undefined && twin[back] < 0) { twin[t] = back; twin[back] = t; any = true } else first.set(`${low},${x},${y}`, t)
  }
  if (!any) return faces
  const edges = buildEdges(indices, vertexCount), at = new Map<number, number[]>()
  for (let t = 0; t < n; t++) if (twin[t] >= 0) for (let k = 0; k < 3; k++) {
    const e = edges.ofTriangle[t * 3 + k], l = at.get(e)
    if (l) l.push(t); else at.set(e, [t])
  }
  const seen = new Uint8Array(n), drop = new Uint8Array(n)
  for (let t = 0; t < n; t++) {
    if (twin[t] < 0 || seen[t]) continue
    const flap = [t]
    let held = false, sound = true
    seen[t] = 1
    for (let i = 0; i < flap.length; i++) for (const o of [twin[flap[i]], ...[0, 1, 2].flatMap(k => {
      const e = edges.ofTriangle[flap[i] * 3 + k], l = at.get(e)!
      // Something else than flaps is at this edge. If that is one triangle, a hole would be left there.
      if (edges.uses[e] > l.length) held = true
      if (edges.uses[e] === l.length + 1) sound = false
      return l
    })]) if (!seen[o]) { seen[o] = 1; flap.push(o) }
    if (held && sound && flap.length <= 2 * FLAP) for (const o of flap) drop[o] = 1
  }
  const out: number[] = []
  for (let t = 0; t < n; t++) if (!drop[t]) out.push(indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2])
  return { indices: Uint32Array.from(out), origin: origin.filter((_, t) => !drop[t]) }
}

/** Takes apart the edges that four or more triangles share, where as many run along them one way as the other: two
 *  sheets that touch there. Each pair of triangles but the first gets a vertex of its own in the middle of the edge, so
 *  that the sheets no longer have it in common. The surface stays exactly where it is. */
function partSheets(positions: Float32Array, { indices, origin }: Faces): Faces & { positions: Float32Array } {
  for (let round = 0; round < 20; round++) {
    const edges = buildEdges(indices, positions.length / 3), n = indices.length / 3, at = new Map<number, number[]>()
    for (let h = 0; h < indices.length; h++) {
      const e = edges.ofTriangle[h]
      if (edges.uses[e] < 4) continue
      const l = at.get(e)
      if (l) l.push(h); else at.set(e, [h])
    }
    const touched = new Uint8Array(n), added: number[] = [], more: number[] = [], from2: number[] = []
    let made = positions.length / 3
    const out = indices.slice()
    for (const [e, corners] of at) {
      const a = edges.vertices[e * 2], b = edges.vertices[e * 2 + 1]
      const up = corners.filter(h => indices[h] === a), down = corners.filter(h => indices[h] === b)
      if (up.length !== down.length || corners.some(h => touched[(h / 3) | 0])) continue
      // The angle around the edge at which a triangle leaves it.
      const p = (v: number, k: number): number => positions[v * 3 + k]
      const ax = p(b, 0) - p(a, 0), ay = p(b, 1) - p(a, 1), az = p(b, 2) - p(a, 2), l = Math.hypot(ax, ay, az) || 1
      const third = (h: number): number => indices[h - (h % 3) + ((h + 2) % 3)]
      const away = (h: number): [number, number, number] => {
        const v = third(h), x = p(v, 0) - p(a, 0), y = p(v, 1) - p(a, 1), z = p(v, 2) - p(a, 2), s = (x * ax + y * ay + z * az) / (l * l)
        return [x - s * ax, y - s * ay, z - s * az]
      }
      const [ux, uy, uz] = away(up[0]), wx = (ay * uz - az * uy) / l, wy = (az * ux - ax * uz) / l, wz = (ax * uy - ay * ux) / l
      const angle = (h: number): number => { const [x, y, z] = away(h); return Math.atan2(x * wx + y * wy + z * wz, x * ux + y * uy + z * uz) }
      // The two halves of one face of the file go together: they follow each other. Of the others, those with the
      // inside of the model between them.
      const pairs: [number, number][] = [], left = new Set(down), alone: number[] = []
      for (const h of up) {
        const half = [...left].find(o => Math.abs(((o / 3) | 0) - ((h / 3) | 0)) === 1)
        if (half === undefined) alone.push(h); else { pairs.push([h, half]); left.delete(half) }
      }
      for (const h of alone) {
        let best = -1, least = Infinity
        for (const o of left) { const d = (angle(h) - angle(o) + 4 * Math.PI) % (2 * Math.PI); if (d < least) { least = d; best = o } }
        pairs.push([h, best]); left.delete(best)
      }
      for (const h of corners) touched[(h / 3) | 0] = 1
      for (let i = 1; i < pairs.length; i++) {
        const s = i / pairs.length, v = made++
        added.push(p(a, 0) + s * ax, p(a, 1) + s * ay, p(a, 2) + s * az)
        for (const h of pairs[i]) {
          const from = indices[h], to = indices[h % 3 === 2 ? h - 2 : h + 1], c = third(h), o = h - (h % 3)
          out[o] = from; out[o + 1] = v; out[o + 2] = c
          more.push(v, to, c)
          from2.push(origin[(h / 3) | 0])
        }
      }
    }
    if (added.length === 0) break
    const p2 = new Float32Array(positions.length + added.length), i2 = new Uint32Array(out.length + more.length)
    p2.set(positions); p2.set(added, positions.length); i2.set(out); i2.set(more, out.length)
    const o2 = new Uint32Array(origin.length + from2.length)
    o2.set(origin); o2.set(from2, origin.length)
    positions = p2; indices = i2; origin = o2
  }
  return { positions, indices, origin }
}

/** For a triangle lower than `tolerance`: the corner that lies on the opposite side. -1 for a good triangle. */
function flatCorner(positions: Float32Array, a: number, b: number, c: number, tolerance: number): number {
  const abx = positions[b * 3] - positions[a * 3], aby = positions[b * 3 + 1] - positions[a * 3 + 1]
  const abz = positions[b * 3 + 2] - positions[a * 3 + 2]
  const acx = positions[c * 3] - positions[a * 3], acy = positions[c * 3 + 1] - positions[a * 3 + 1]
  const acz = positions[c * 3 + 2] - positions[a * 3 + 2]
  const bcx = acx - abx, bcy = acy - aby, bcz = acz - abz
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx
  const ab = abx * abx + aby * aby + abz * abz, ac = acx * acx + acy * acy + acz * acz
  const bc = bcx * bcx + bcy * bcy + bcz * bcz
  const longest = Math.max(ab, ac, bc)
  if (nx * nx + ny * ny + nz * nz > tolerance * tolerance * longest) return -1
  return longest === bc ? 0 : longest === ac ? 1 : 2
}

/** Removes flat triangles. Simply dropping one would tear the mesh open along it, so its long side is flipped into
 *  the neighbour there; only where that is not possible is it dropped. */
function removeFlat(positions: Float32Array, faces: Faces, tolerance: number): Faces {
  const vertexCount = positions.length / 3
  for (let round = 0; ; round++) {
    const { indices } = faces, flat: number[] = []
    for (let t = 0; t < indices.length; t += 3) {
      const k = flatCorner(positions, indices[t], indices[t + 1], indices[t + 2], tolerance)
      if (k >= 0) flat.push(t / 3, k)
    }
    if (flat.length === 0) return faces
    const drop = new Uint8Array(indices.length / 3), touched = new Uint8Array(indices.length / 3)
    const edges = round < 10 ? buildEdges(indices, vertexCount) : null
    const out = indices.slice(), origin = faces.origin.slice()
    let waiting = false
    for (let i = 0; i < flat.length; i += 2) {
      const t = flat[i], k = flat[i + 1]
      if (touched[t]) { waiting = true; continue }
      const e = edges ? edges.ofTriangle[t * 3 + ((k + 1) % 3)] : 0
      if (!edges || edges.uses[e] !== 2) { drop[t] = 1; touched[t] = 1; continue }
      const o = edges.triangles[e * 2] === t ? edges.triangles[e * 2 + 1] : edges.triangles[e * 2]
      if (touched[o]) { waiting = true; continue }
      const apex = indices[t * 3 + k], side = edges.ofTriangle.indexOf(e, o * 3) - o * 3
      const x = indices[o * 3 + side], y = indices[o * 3 + ((side + 1) % 3)], d = indices[o * 3 + ((side + 2) % 3)]
      touched[t] = touched[o] = 1
      if (d === apex) { drop[t] = 1; continue }
      out[o * 3] = x; out[o * 3 + 1] = apex; out[o * 3 + 2] = d
      out[t * 3] = apex; out[t * 3 + 1] = y; out[t * 3 + 2] = d
      origin[t] = origin[o]
    }
    let w = 0
    for (let t = 0; t < drop.length; t++) {
      if (drop[t]) continue
      out[w] = out[t * 3]; out[w + 1] = out[t * 3 + 1]; out[w + 2] = out[t * 3 + 2]
      origin[w / 3] = origin[t]
      w += 3
    }
    faces = dropCollapsed({ indices: out.slice(0, w), origin })
    if (!edges && !waiting) return faces
  }
}

/** Turns triangles over until neighbours agree (the smaller part of each patch is turned), then the whole mesh if it
 *  is inside out. Changes `indices`. */
function orient(positions: Float32Array, indices: Uint32Array, edges: EdgeTable): { flipped: number; insideOut: boolean } {
  const n = indices.length / 3
  const state = new Uint8Array(n)                       // 0 unseen, 1 as it is, 2 to be turned
  const queue = new Uint32Array(n)
  const along = (t: number, e: number): boolean => {    // does t run along e from its smaller vertex?
    const k = edges.ofTriangle[t * 3] === e ? 0 : edges.ofTriangle[t * 3 + 1] === e ? 1 : 2
    return indices[t * 3 + k] === edges.vertices[e * 2]
  }
  let flipped = 0
  for (let seed = 0; seed < n; seed++) {
    if (state[seed]) continue
    let head = 0, tail = 0, turned = 0
    queue[tail++] = seed
    state[seed] = 1
    while (head < tail) {
      const t = queue[head++]
      for (let k = 0; k < 3; k++) {
        const e = edges.ofTriangle[t * 3 + k]
        if (edges.uses[e] !== 2) continue
        const o = edges.triangles[e * 2] === t ? edges.triangles[e * 2 + 1] : edges.triangles[e * 2]
        if (state[o]) continue
        state[o] = along(t, e) !== along(o, e) ? state[t] : 3 - state[t]
        if (state[o] === 2) turned++
        queue[tail++] = o
      }
    }
    if (turned === 0) continue
    const turn = turned * 2 > tail ? 1 : 2
    for (let i = 0; i < tail; i++) {
      const t = queue[i]
      if (state[t] !== turn) continue
      const s = indices[t * 3 + 1]
      indices[t * 3 + 1] = indices[t * 3 + 2]; indices[t * 3 + 2] = s
      flipped++
    }
  }
  // Inside out: the volume is negative. That says something only when the surface (nearly) closes, which shows in
  // its area vectors adding up to about nothing.
  const ox = positions[0], oy = positions[1], oz = positions[2]
  let volume = 0, sx = 0, sy = 0, sz = 0, area = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ax = positions[a] - ox, ay = positions[a + 1] - oy, az = positions[a + 2] - oz
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    volume += ax * nx + ay * ny + az * nz
    sx += nx; sy += ny; sz += nz
    area += Math.sqrt(nx * nx + ny * ny + nz * nz)
  }
  const insideOut = volume < 0 && Math.sqrt(sx * sx + sy * sy + sz * sz) < 0.05 * area
  if (insideOut) {
    for (let i = 0; i < indices.length; i += 3) {
      const s = indices[i + 1]
      indices[i + 1] = indices[i + 2]; indices[i + 2] = s
    }
  }
  return { flipped, insideOut }
}

export function cleanMesh(positions: Float32Array, input: Uint32Array, weldTolerance: number): CleanMesh {
  const triangleCount = Math.floor(input.length / 3)
  let vertexCount = Math.floor(positions.length / 3)
  const good = new Uint8Array(vertexCount), used = new Uint8Array(vertexCount)
  for (let v = 0; v < vertexCount; v++) {
    good[v] = Number.isFinite(positions[v * 3] + positions[v * 3 + 1] + positions[v * 3 + 2]) ? 1 : 0
  }
  let indices: Uint32Array = new Uint32Array(triangleCount * 3), origin: Uint32Array = new Uint32Array(triangleCount), w = 0
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let t = 0; t < triangleCount; t++) {
    const a = input[t * 3], b = input[t * 3 + 1], c = input[t * 3 + 2]
    if (!good[a] || !good[b] || !good[c]) continue      // an index out of range gives undefined, which is dropped too
    origin[w / 3] = t
    indices[w++] = a; indices[w++] = b; indices[w++] = c
    used[a] = used[b] = used[c] = 1
  }
  indices = indices.slice(0, w)
  let largest = 0
  for (let v = 0; v < vertexCount; v++) {
    if (!used[v]) continue
    for (let k = 0; k < 3; k++) {
      const p = positions[v * 3 + k]
      if (p < min[k]) min[k] = p
      if (p > max[k]) max[k] = p
      largest = Math.max(largest, Math.abs(p))
    }
  }
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])
  if (w === 0 || !(diagonal > 0)) throw new Error('The model has no usable triangles')
  // Far from the origin the coordinates themselves are coarser than the tolerance.
  const tolerance = Math.max(weldTolerance * diagonal, largest * 2.4e-7)
  const target = weld(positions, used, min, tolerance)
  let welded = 0
  for (let v = 0; v < vertexCount; v++) if (target[v] !== v) welded++
  for (let i = 0; i < w; i++) indices[i] = target[indices[i]]
  ;({ indices, origin } = removeFlat(positions, dropCollapsed(dropFlaps({ indices, origin }, vertexCount)), tolerance))
  if (indices.length === 0) throw new Error('The model has no usable triangles')
  const dropped = triangleCount - indices.length / 3
  let nonManifoldEdges = 0
  for (const uses of buildEdges(indices, vertexCount).uses) if (uses > 2) nonManifoldEdges++
  if (nonManifoldEdges > 0) ({ positions, indices, origin } = partSheets(positions, { indices, origin }))
  vertexCount = positions.length / 3

  // Only the vertices still in use, in their old order.
  const id = new Int32Array(vertexCount).fill(-1)
  for (let i = 0; i < indices.length; i++) id[indices[i]] = 0
  let kept = 0
  for (let v = 0; v < vertexCount; v++) if (id[v] === 0) id[v] = kept++
  const out = new Float32Array(kept * 3)
  for (let v = 0; v < vertexCount; v++) {
    const o = id[v]
    if (o < 0) continue
    out[o * 3] = positions[v * 3]; out[o * 3 + 1] = positions[v * 3 + 1]; out[o * 3 + 2] = positions[v * 3 + 2]
  }
  for (let i = 0; i < indices.length; i++) indices[i] = id[indices[i]]

  let edges = buildEdges(indices, kept)
  const { flipped, insideOut } = orient(out, indices, edges)
  if (flipped > 0 || insideOut) edges = buildEdges(indices, kept)
  const report = { welded, dropped, flipped, insideOut, nonManifoldEdges }
  return { positions: out, indices, edges, origin, report }
}
