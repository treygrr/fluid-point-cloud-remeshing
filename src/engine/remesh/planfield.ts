// The directions of the plan (docs/DESIGN.md, section 2.2): one direction per triangle of the plan mesh, meant up to
// quarter turns, and for every edge the number of quarter turns between the directions of its two triangles.
//
// The plan lays every row of squares over the whole model before a sphere is put (plan.ts). A row can only end where
// the directions cannot be combed: at a vertex around which the quarter turns do not add up to none. So the fewer of
// those there are, the fewer vertices of the rebuilt mesh are not regular, and nothing else decides it.
//
// The directions are read from the cross field of the model, and then made as smooth as they can be at the size of
// the squares: on normals that are evened over about a square, so that a bump smaller than a square turns nothing.
// What is left are pairs of vertices that turn the directions opposite ways. A pair that lies near together is
// taken away: the quarter turns on a path between the two are changed by one, and the directions are solved again
// for the quarter turns as they then are.
//
// The idea of a field with whole quarter turns on the edges, and of taking pairs away along a path, is that of the
// mixed-integer field of AutoRemesher (github.com/huxingyi/autoremesher, MIT) and the papers it follows.

export interface PlanMesh {
  V: number
  T: number
  tv: Int32Array                // 3 per triangle: the vertex at each corner
  op: Int32Array                // per corner: the corner across the edge that it faces; -1 = border
  pos: Float64Array             // xyz per vertex
  normal: Float64Array          // xyz per triangle, unit
  area: Float64Array            // per triangle
  edge: number                  // mean length of an edge
}

export interface PlanField {
  /** xyz per triangle: the direction, a unit vector in the plane of the triangle. */
  dir: Float64Array
  /** Per corner: the quarter turns across the edge that it faces. The direction of this triangle is that of the
   *  triangle beyond, turned by so many quarter turns about the normal. turn[op[c]] = -turn[c]. */
  turn: Int32Array
  /** Per corner: how far the direction turns across the edge that it faces, beyond the quarter turns, in radians. */
  bend: Float64Array
  /** Per vertex: the quarter turns around it, 0 to 3. Not 0: the directions cannot be combed there. */
  around: Uint8Array
  /** How many vertices have a turn around them: as read, as smoothed, and as left. */
  counts: { read: number; smooth: number; left: number }
}

export const PF = {
  /** Normals are evened over this many sides of a square. */
  EVEN: 1,
  /** How firmly a triangle keeps the direction that is read from the model, against being like its neighbours. */
  KEEP: 0.02,
  /** A pair of opposite turns is taken away if the two are within this many sides of a square. */
  PAIR: 8,
  /** How firmly the directions keep to the smoothed ones when the pairs are taken away. */
  HOLD: 0.02,
} as const

export const next3 = (c: number): number => (c % 3 === 2 ? c - 2 : c + 1)
export const prev3 = (c: number): number => (c % 3 === 0 ? c + 2 : c - 1)
const HALF = Math.PI / 2

/** The plan mesh from its triangles. */
export function planMesh(tv: Int32Array, pos: Float64Array): PlanMesh {
  const V = pos.length / 3, T = tv.length / 3, op = new Int32Array(T * 3).fill(-1), open = new Map<number, number>()
  for (let c = 0; c < T * 3; c++) {
    const a = tv[next3(c)], b = tv[prev3(c)], other = open.get(b * V + a)
    if (other !== undefined) { op[c] = other; op[other] = c; open.delete(b * V + a) } else open.set(a * V + b, c)
  }
  const normal = new Float64Array(T * 3), area = new Float64Array(T)
  let length = 0
  for (let t = 0; t < T; t++) {
    const a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz)
    area[t] = l / 2
    if (l > 0) { normal[t * 3] = nx / l; normal[t * 3 + 1] = ny / l; normal[t * 3 + 2] = nz / l } else normal[t * 3 + 2] = 1
    length += Math.hypot(ux, uy, uz) + Math.hypot(vx, vy, vz) + Math.hypot(vx - ux, vy - uy, vz - uz)
  }
  return { V, T, tv, op, pos, normal, area, edge: T > 0 ? length / (T * 3) : 0 }
}

/** For every vertex the corners that face an edge running away from it: corner e of out[start[x] ..] faces the edge
 *  from x to to[..], with its triangle on the left. */
export interface Fans { start: Uint32Array; to: Int32Array; corner: Int32Array }
export function fansOf(m: PlanMesh): Fans {
  const { V, T, tv } = m, start = new Uint32Array(V + 1)
  for (let c = 0; c < T * 3; c++) start[tv[next3(c)] + 1]++
  for (let v = 0; v < V; v++) start[v + 1] += start[v]
  const fill = start.slice(0, V), to = new Int32Array(T * 3), corner = new Int32Array(T * 3)
  for (let c = 0; c < T * 3; c++) { const a = tv[next3(c)], at = fill[a]++; to[at] = tv[prev3(c)]; corner[at] = c }
  return { start, to, corner }
}

/** The quarter turns around every vertex that has no border, 0 to 3: the sum of the turns of the corners that face
 *  an edge running into it. */
export function turnsAround(m: PlanMesh, turn: Int32Array): Uint8Array {
  const { V, T, tv, op } = m, sum = new Int32Array(V), open = new Uint8Array(V)
  for (let c = 0; c < T * 3; c++) {
    if (op[c] < 0) { open[tv[next3(c)]] = 1; open[tv[prev3(c)]] = 1; continue }
    sum[tv[prev3(c)]] += turn[c]
  }
  const around = new Uint8Array(V)
  for (let v = 0; v < V; v++) if (!open[v]) around[v] = ((sum[v] % 4) + 4) % 4
  return around
}

/** `guide`: xyz per triangle, the direction that is read from the model there. `side`: the side of a square. `firm`: per
 *  triangle, how firmly it keeps to that. `wall`: per vertex, 1 on a loop: what turns the directions inside of one does
 *  not cancel out with what is outside, or there would be no rings around it. `pair`: how many sides apart two opposite
 *  turns may be to be taken away. */
export function planField(m: PlanMesh, guide: Float64Array, side: number, firm: Float32Array | null = null, wall: Uint8Array | null = null, pair: number = PF.PAIR): PlanField {
  const { T, tv, op, pos } = m
  // ---- Normals at the size of a square, and a frame on each.
  const perSide = Math.max(1, side / Math.max(m.edge, 1e-300))
  const sweeps = Math.ceil((2 * PF.EVEN * perSide) ** 2)
  let s = new Float64Array(T * 3), s2 = new Float64Array(T * 3)
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) s[t * 3 + k] = m.area[t] * m.normal[t * 3 + k]
  for (let it = 0; it < sweeps; it++) {
    for (let t = 0; t < T; t++) {
      let x = s[t * 3], y = s[t * 3 + 1], z = s[t * 3 + 2]
      for (let k = 0; k < 3; k++) {
        const o = op[t * 3 + k]
        if (o < 0) continue
        const g = ((o / 3) | 0) * 3
        x += s[g]; y += s[g + 1]; z += s[g + 2]
      }
      s2[t * 3] = x / 4; s2[t * 3 + 1] = y / 4; s2[t * 3 + 2] = z / 4
    }
    const swap = s; s = s2; s2 = swap
  }
  const N = s, ex = new Float64Array(T * 3), ey = s2
  for (let t = 0; t < T; t++) {
    const o = t * 3
    let l = Math.hypot(N[o], N[o + 1], N[o + 2])
    if (l > 1e-300) { N[o] /= l; N[o + 1] /= l; N[o + 2] /= l } else { N[o] = m.normal[o]; N[o + 1] = m.normal[o + 1]; N[o + 2] = m.normal[o + 2] }
    // The first side of the triangle, put into the plane of the evened normal; any tangent if it stands on it.
    const a = tv[o] * 3, b = tv[o + 1] * 3
    let x = pos[b] - pos[a], y = pos[b + 1] - pos[a + 1], z = pos[b + 2] - pos[a + 2]
    let along = x * N[o] + y * N[o + 1] + z * N[o + 2]
    x -= along * N[o]; y -= along * N[o + 1]; z -= along * N[o + 2]
    l = Math.hypot(x, y, z)
    if (!(l > 1e-12)) {
      const k = Math.abs(N[o]) <= Math.abs(N[o + 1]) && Math.abs(N[o]) <= Math.abs(N[o + 2]) ? 0 : Math.abs(N[o + 1]) <= Math.abs(N[o + 2]) ? 1 : 2
      x = k === 0 ? 1 : 0; y = k === 1 ? 1 : 0; z = k === 2 ? 1 : 0
      along = x * N[o] + y * N[o + 1] + z * N[o + 2]
      x -= along * N[o]; y -= along * N[o + 1]; z -= along * N[o + 2]
      l = Math.hypot(x, y, z)
    }
    ex[o] = x / l; ex[o + 1] = y / l; ex[o + 2] = z / l
    ey[o] = N[o + 1] * ex[o + 2] - N[o + 2] * ex[o + 1]
    ey[o + 1] = N[o + 2] * ex[o] - N[o] * ex[o + 2]
    ey[o + 2] = N[o] * ex[o + 1] - N[o + 1] * ex[o]
  }

  // ---- The angle between the frames of two triangles that share an edge: a direction at angle a in the frame of the
  // triangle beyond is at angle a + across[c] in this one, carried over by the least turn between the two normals.
  const across = new Float64Array(T * 3)
  for (let c = 0; c < T * 3; c++) {
    const o = op[c]
    if (o < c) continue
    const f = ((c / 3) | 0) * 3, g = ((o / 3) | 0) * 3
    const dot = N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2]
    const lean = (ex[g] * N[f] + ex[g + 1] * N[f + 1] + ex[g + 2] * N[f + 2]) / Math.max(1 + dot, 1e-9)
    const x = ex[g] - lean * (N[f] + N[g]), y = ex[g + 1] - lean * (N[f + 1] + N[g + 1]), z = ex[g + 2] - lean * (N[f + 2] + N[g + 2])
    across[c] = Math.atan2(x * ey[f] + y * ey[f + 1] + z * ey[f + 2], x * ex[f] + y * ex[f + 1] + z * ex[f + 2])
    across[o] = -across[c]
  }

  // ---- What is read from the model, as an angle in the frame.
  const read = new Float64Array(T)
  for (let t = 0; t < T; t++) {
    const o = t * 3
    read[t] = Math.atan2(guide[o] * ey[o] + guide[o + 1] * ey[o + 1] + guide[o + 2] * ey[o + 2],
      guide[o] * ex[o] + guide[o + 1] * ex[o + 1] + guide[o + 2] * ex[o + 2])
  }
  const turnsOf = (theta: Float64Array): Int32Array => {
    const turn = new Int32Array(T * 3)
    for (let c = 0; c < T * 3; c++) {
      const o = op[c]
      if (o < c) continue
      turn[c] = Math.round((theta[(c / 3) | 0] - theta[(o / 3) | 0] - across[c]) / HALF)
      turn[o] = -turn[c]
    }
    return turn
  }
  const count = (around: Uint8Array): number => { let n = 0; for (let v = 0; v < around.length; v++) if (around[v]) n++; return n }
  const counts = { read: count(turnsAround(m, turnsOf(read))), smooth: 0, left: 0 }

  // ---- As smooth as it can be: every triangle like its neighbours, and a little like what is read. The direction
  // four times over is a number that a quarter turn does not change, and in those the best field solves a linear
  // system.
  const cr = new Float64Array(T * 3), ci = new Float64Array(T * 3), deg = new Float64Array(T), keep = new Float64Array(T)
  for (let c = 0; c < T * 3; c++) {
    if (op[c] < 0) continue
    cr[c] = Math.cos(4 * across[c]); ci[c] = Math.sin(4 * across[c]); deg[(c / 3) | 0]++
  }
  for (let t = 0; t < T; t++) keep[t] = PF.KEEP + (firm ? firm[t] : 0)
  const zr = new Float64Array(T), zi = new Float64Array(T)
  {
    const br = new Float64Array(T), bi = new Float64Array(T)
    for (let t = 0; t < T; t++) { zr[t] = Math.cos(4 * read[t]); zi[t] = Math.sin(4 * read[t]); br[t] = keep[t] * zr[t]; bi[t] = keep[t] * zi[t] }
    const apply = (pr: Float64Array, pi: Float64Array, qr: Float64Array, qi: Float64Array): void => {
      for (let f = 0; f < T; f++) {
        let sr = 0, si = 0
        for (let k = 0; k < 3; k++) {
          const c = f * 3 + k, o = op[c]
          if (o < 0) continue
          const g = (o / 3) | 0
          sr += cr[c] * pr[g] - ci[c] * pi[g]; si += cr[c] * pi[g] + ci[c] * pr[g]
        }
        qr[f] = (deg[f] + keep[f]) * pr[f] - sr; qi[f] = (deg[f] + keep[f]) * pi[f] - si
      }
    }
    const rr = new Float64Array(T), ri = new Float64Array(T), pr = new Float64Array(T), pi = new Float64Array(T)
    const qr = new Float64Array(T), qi = new Float64Array(T)
    apply(zr, zi, qr, qi)
    let rs = 0, b2 = 0
    for (let f = 0; f < T; f++) {
      rr[f] = br[f] - qr[f]; ri[f] = bi[f] - qi[f]; pr[f] = rr[f]; pi[f] = ri[f]
      rs += rr[f] * rr[f] + ri[f] * ri[f]; b2 += br[f] * br[f] + bi[f] * bi[f]
    }
    for (let it = 0; it < 2000 && rs > 1e-10 * b2; it++) {
      apply(pr, pi, qr, qi)
      let pq = 0
      for (let f = 0; f < T; f++) pq += pr[f] * qr[f] + pi[f] * qi[f]
      const alpha = rs / pq
      let rn = 0
      for (let f = 0; f < T; f++) {
        zr[f] += alpha * pr[f]; zi[f] += alpha * pi[f]; rr[f] -= alpha * qr[f]; ri[f] -= alpha * qi[f]
        rn += rr[f] * rr[f] + ri[f] * ri[f]
      }
      const beta = rn / rs
      rs = rn
      for (let f = 0; f < T; f++) { pr[f] = rr[f] + beta * pr[f]; pi[f] = ri[f] + beta * pi[f] }
    }
  }
  const theta = new Float64Array(T)
  for (let t = 0; t < T; t++) theta[t] = Math.atan2(zi[t], zr[t]) / 4
  const turn = turnsOf(theta)
  let around = turnsAround(m, turn)
  counts.smooth = count(around)

  // ---- Pairs of opposite turns that lie near together are taken away, nearest first.
  const fans = fansOf(m), reach = Math.max(1, Math.round(pair * perSide))
  const cornerTo = (a: number, b: number): number => {
    for (let k = fans.start[a]; k < fans.start[a + 1]; k++) if (fans.to[k] === b) return fans.corner[k]
    return -1
  }
  const dist = new Int32Array(m.V).fill(-1), from = new Int32Array(m.V).fill(-1), queue = new Int32Array(m.V)
  const pairs: { d: number; a: number; b: number }[] = []
  /** Breadth first from a, out to `reach` edges; calls found for every vertex with the turn `want`. Leaves dist and from
   *  set for what it reached: the caller clears them with `touched`. */
  let touched = 0
  const flood = (a: number, want: number, found: (b: number, d: number) => boolean): void => {
    let head = 0
    touched = 0
    queue[touched++] = a; dist[a] = 0
    while (head < touched) {
      const x = queue[head++]
      if (x !== a && around[x] === want && found(x, dist[x])) break
      if (dist[x] >= reach) continue
      for (let k = fans.start[x]; k < fans.start[x + 1]; k++) {
        const y = fans.to[k]
        if (dist[y] >= 0 || wall?.[y]) continue
        dist[y] = dist[x] + 1; from[y] = x
        queue[touched++] = y
      }
    }
  }
  const clear = (): void => { for (let k = 0; k < touched; k++) { dist[queue[k]] = -1; from[queue[k]] = -1 } }
  for (let a = 0; a < m.V; a++) {
    if (around[a] !== 1) continue
    flood(a, 3, (b, d) => { pairs.push({ d, a, b }); return false })
    clear()
  }
  pairs.sort((p, q) => p.d - q.d || p.a - q.a || p.b - q.b)
  let taken = 0
  for (const { a, b } of pairs) {
    if (around[a] !== 1 || around[b] !== 3) continue
    let reached = false
    flood(a, 3, x => { if (x === b) reached = true; return reached })
    if (reached) {
      // Along the path from b back to a: one quarter turn less into the vertex nearer a, one more into the other.
      for (let y = b; y !== a; y = from[y]) {
        const x = from[y], into = cornerTo(y, x), back = cornerTo(x, y)
        if (into < 0 || back < 0) continue
        turn[into] -= 1; turn[back] += 1
      }
      around[a] = 0; around[b] = 0
      taken++
    }
    clear()
  }
  around = turnsAround(m, turn)
  counts.left = count(around)

  // ---- The directions again, for the quarter turns as they now are: every triangle the direction of its neighbour
  // turned by what is on their edge, and a little the smoothed direction.
  if (taken > 0) {
    const rhs = new Float64Array(T), x = theta.slice(), r = new Float64Array(T), p = new Float64Array(T), q = new Float64Array(T)
    for (let c = 0; c < T * 3; c++) if (op[c] >= 0) rhs[(c / 3) | 0] += across[c] + turn[c] * HALF
    const hold = new Float64Array(T)
    for (let t = 0; t < T; t++) { hold[t] = PF.HOLD + (firm ? firm[t] : 0); rhs[t] += hold[t] * theta[t] }
    const apply = (v: Float64Array, out: Float64Array): void => {
      for (let f = 0; f < T; f++) {
        let sum = 0
        for (let k = 0; k < 3; k++) { const o = op[f * 3 + k]; if (o >= 0) sum += v[(o / 3) | 0] }
        out[f] = (deg[f] + hold[f]) * v[f] - sum
      }
    }
    apply(x, q)
    let rs = 0, b2 = 0
    for (let f = 0; f < T; f++) { r[f] = rhs[f] - q[f]; p[f] = r[f]; rs += r[f] * r[f]; b2 += rhs[f] * rhs[f] }
    for (let it = 0; it < 4000 && rs > 1e-12 * Math.max(b2, 1e-300); it++) {
      apply(p, q)
      let pq = 0
      for (let f = 0; f < T; f++) pq += p[f] * q[f]
      const alpha = rs / pq
      let rn = 0
      for (let f = 0; f < T; f++) { x[f] += alpha * p[f]; r[f] -= alpha * q[f]; rn += r[f] * r[f] }
      const beta = rn / rs
      rs = rn
      for (let f = 0; f < T; f++) p[f] = r[f] + beta * p[f]
    }
    theta.set(x)
  }

  // ---- The direction in the plane of each triangle.
  const dir = new Float64Array(T * 3)
  for (let t = 0; t < T; t++) {
    const o = t * 3, cos = Math.cos(theta[t]), sin = Math.sin(theta[t]), n = m.normal
    let x = cos * ex[o] + sin * ey[o], y = cos * ex[o + 1] + sin * ey[o + 1], z = cos * ex[o + 2] + sin * ey[o + 2]
    const along = x * n[o] + y * n[o + 1] + z * n[o + 2]
    x -= along * n[o]; y -= along * n[o + 1]; z -= along * n[o + 2]
    const l = Math.hypot(x, y, z) || 1
    dir[o] = x / l; dir[o + 1] = y / l; dir[o + 2] = z / l
  }
  const bend = new Float64Array(T * 3)
  for (let c = 0; c < T * 3; c++) if (op[c] >= 0) bend[c] = theta[(c / 3) | 0] - theta[(op[c] / 3) | 0] - across[c] - turn[c] * HALF
  return { dir, turn, bend, around, counts }
}
