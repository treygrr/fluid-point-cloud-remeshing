// The grid of the plan (docs/DESIGN.md, section 2.2): two numbers for every corner of the plan mesh, u and v, that
// say where on a square lattice it lies. Every unit square of the lattice is a place for one sphere, and because the
// lattice goes on over the whole model, every row fits before the first sphere is put.
//
// The mesh is cut open so that the directions can be combed on what is left. Across a cut the lattice is turned by
// quarter turns and moved by a whole number of squares, so squares fit on squares there too; and a vertex that the
// directions turn around lies on a corner of the lattice, so that three or five squares meet there and not a triangle
// or a pentagon. The numbers that have to be whole are found last: the solver works everything else off and says
// what each choice of them costs, and they are rounded one by one, the surest first, and then bettered by steps of
// one.
//
// This is the quad cover of AutoRemesher (github.com/huxingyi/autoremesher, MIT), with the vertices that the
// directions turn around as whole numbers of their own, and the rounding done on the small matrix that is left.
import { Frontal } from './frontal'
import { fansOf, next3, prev3, type PlanField, type PlanMesh } from './planfield'

export interface PlanGrid {
  /** u and v per corner. */
  uv: Float64Array
  /** Quarter turns and whole steps across the edge that a corner faces: here = turned(beyond, spin) + step. */
  spin: Int8Array
  step: Int32Array              // 2 per corner
  /** 1 per corner that faces an edge of the cut. */
  seam: Uint8Array
  /** The side of a square per triangle, as it was asked for. */
  side: Float64Array
  /** Triangles that the grid turns over, and how many whole numbers were chosen. */
  over: number
  whole: number
  energy: number
}

export const PG = {
  /** The size of a square may follow the bend of the surface down to and up to this many times the mean. */
  SMALLEST: 0.6, LARGEST: 1.7,
  /** What holds the lattice where nothing else does. */
  GROUND: 1e-9,
  /** How firmly a hard line of the model is held on a line of the lattice. */
  LINE: 1e3,
  /** Rounds in which triangles that came out squeezed or turned over are made stiffer. */
  STIFFER: 0,
} as const

/** A quarter turn n times over, of a pair. */
const turnedX = (n: number, x: number, y: number): number => { const k = n & 3; return k === 0 ? x : k === 1 ? -y : k === 2 ? -x : y }
const turnedY = (n: number, x: number, y: number): number => { const k = n & 3; return k === 0 ? y : k === 1 ? x : k === 2 ? -y : -x }

/** The cotangent of every corner, from the lengths of the sides. A triangle as thin as a needle is taken as a little
 *  thicker than it is, so that the three of a triangle always make a sum of squares. */
function cotangents(m: PlanMesh, least = -Infinity): Float64Array {
  const { T, tv, pos } = m, cot = new Float64Array(T * 3), slack = 0.02 * m.edge
  const length = (a: number, b: number): number => Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2])
  for (let t = 0; t < T; t++) {
    const i = tv[t * 3], j = tv[t * 3 + 1], k = tv[t * 3 + 2]
    let a = length(j, k), b = length(k, i), c = length(i, j)
    const more = Math.max(0, slack + 2 * Math.max(a, b, c) - (a + b + c))
    a += more; b += more; c += more
    const s = (a + b + c) / 2, four = 4 * Math.sqrt(s * (s - a) * (s - b) * (s - c))
    cot[t * 3] = Math.max(least, (b * b + c * c - a * a) / four)
    cot[t * 3 + 1] = Math.max(least, (c * c + a * a - b * b) / four)
    cot[t * 3 + 2] = Math.max(least, (a * a + b * b - c * c) / four)
  }
  return cot
}

/** How large a square should be at each triangle, for squares that run together where the surface closes and apart
 *  where it opens: the size whose lattice is flat but at the vertices that the directions turn around. */
export function planSizes(m: PlanMesh, field: PlanField, mean: number): Float64Array {
  const { V, T, tv, op } = m, cot = cotangents(m, 0.02)
  // What turns around a vertex: how far the direction turns from triangle to triangle all the way round, beyond the
  // quarter turns.
  const rhs = new Float64Array(V), diag = new Float64Array(V)
  for (let c = 0; c < T * 3; c++) {
    const a = tv[next3(c)], b = tv[prev3(c)], w = cot[c] / 2
    diag[a] += w; diag[b] += w
    if (op[c] < 0) continue
    rhs[b] += field.bend[c]
  }
  const x = new Float64Array(V), r = rhs.slice(), z = new Float64Array(V), p = new Float64Array(V), q = new Float64Array(V)
  let rz = 0, r0 = 0
  for (let v = 0; v < V; v++) { diag[v] = Math.max(diag[v] * (1 + 1e-6), 1e-12); z[v] = r[v] / diag[v]; p[v] = z[v]; rz += r[v] * z[v] }
  r0 = rz
  for (let it = 0; it < 1500 && rz > 1e-10 * r0 && r0 > 0; it++) {
    for (let v = 0; v < V; v++) q[v] = diag[v] * p[v]
    for (let c = 0; c < T * 3; c++) { const a = tv[next3(c)], b = tv[prev3(c)], w = cot[c] / 2; q[a] -= w * p[b]; q[b] -= w * p[a] }
    let pq = 0
    for (let v = 0; v < V; v++) pq += p[v] * q[v]
    if (!(pq > 0)) break
    const alpha = rz / pq
    let rn = 0
    for (let v = 0; v < V; v++) { x[v] += alpha * p[v]; r[v] -= alpha * q[v]; z[v] = r[v] / diag[v]; rn += r[v] * z[v] }
    const beta = rn / rz
    rz = rn
    for (let v = 0; v < V; v++) p[v] = z[v] + beta * p[v]
  }
  const side = new Float64Array(T)
  let total = 0, weight = 0
  for (let t = 0; t < T; t++) { side[t] = (x[tv[t * 3]] + x[tv[t * 3 + 1]] + x[tv[t * 3 + 2]]) / 3; total += side[t] * m.area[t]; weight += m.area[t] }
  const middle = total / Math.max(weight, 1e-300), lo = Math.log(PG.SMALLEST), hi = Math.log(PG.LARGEST)
  let squares = 0
  for (let t = 0; t < T; t++) { side[t] = Math.exp(Math.max(lo, Math.min(hi, side[t] - middle))); squares += m.area[t] / (side[t] * side[t]) }
  const scale = mean * Math.sqrt(squares / Math.max(weight, 1e-300))
  for (let t = 0; t < T; t++) side[t] *= scale
  return side
}

/** `lines`: per corner, 1 if the edge that it faces is a hard line of the model or a border. */
export function planGrid(m: PlanMesh, field: PlanField, side: Float64Array, lines: Uint8Array | null = null, log: ((text: string) => void) | null = null): PlanGrid {
  const { V, T, tv, op, pos } = m, C = T * 3, around = field.around

  // ---- Comb: every triangle takes the quarter turn that makes it look the way of the one it is reached from.
  const comb = new Int32Array(T), reached = new Uint8Array(T), queue = new Int32Array(T), tree = new Uint8Array(C)
  for (let s = 0; s < T; s++) {
    if (reached[s]) continue
    let head = 0, tail = 0
    queue[tail++] = s; reached[s] = 1
    while (head < tail) {
      const f = queue[head++]
      for (let k = 0; k < 3; k++) {
        const c = f * 3 + k, o = op[c]
        if (o < 0) continue
        const g = (o / 3) | 0
        if (reached[g]) continue
        reached[g] = 1
        comb[g] = field.turn[c] + comb[f]
        tree[c] = tree[o] = 1
        queue[tail++] = g
      }
    }
  }
  const spin = new Int8Array(C)          // here = turned(beyond, spin) + step
  for (let c = 0; c < C; c++) if (op[c] >= 0) spin[c] = (((-(field.turn[c] + comb[(c / 3) | 0] - comb[(op[c] / 3) | 0])) % 4) + 4) % 4
  const ux = new Float64Array(T * 3), vx = new Float64Array(T * 3)
  for (let t = 0; t < T; t++) {
    const o = t * 3, n = m.normal, d = field.dir, x = d[o], y = d[o + 1], z = d[o + 2]
    const px = n[o + 1] * z - n[o + 2] * y, py = n[o + 2] * x - n[o] * z, pz = n[o] * y - n[o + 1] * x
    const k = ((comb[t] % 4) + 4) % 4, cos = k === 0 ? 1 : k === 2 ? -1 : 0, sin = k === 1 ? 1 : k === 3 ? -1 : 0
    ux[o] = cos * x + sin * px; ux[o + 1] = cos * y + sin * py; ux[o + 2] = cos * z + sin * pz
    vx[o] = cos * px - sin * x; vx[o + 1] = cos * py - sin * y; vx[o + 2] = cos * pz - sin * z
  }

  // ---- The cut: every edge that the comb did not cross, without the ends that lead nowhere.
  const seam = new Uint8Array(C), degree = new Int32Array(V), fans = fansOf(m), border = new Uint8Array(V)
  for (let c = 0; c < C; c++) {
    if (op[c] < 0) { border[tv[next3(c)]] = 1; border[tv[prev3(c)]] = 1; continue }
    if (!tree[c]) { seam[c] = 1; if (c < op[c]) { degree[tv[next3(c)]]++; degree[tv[prev3(c)]]++ } }
  }
  {
    const loose: number[] = []
    for (let v = 0; v < V; v++) if (degree[v] === 1 && !around[v] && !border[v]) loose.push(v)
    while (loose.length > 0) {
      const v = loose.pop()!
      if (degree[v] !== 1) continue
      for (let e = fans.start[v]; e < fans.start[v + 1]; e++) {
        const c = fans.corner[e]
        if (op[c] < 0 || !seam[c]) continue
        const x = fans.to[e]
        seam[c] = seam[op[c]] = 0
        degree[v]--; degree[x]--
        if (degree[x] === 1 && !around[x] && !border[x]) loose.push(x)
        break
      }
    }
  }

  // ---- Its branches: the runs of edges between the places where it ends, forks or is turned around. The lattice
  // moves by one and the same step all along a branch.
  const branch = new Int32Array(C).fill(-1), along = new Int8Array(C)     // along: 1 = the corner is on its left side
  const branchFrom: number[] = [], branchTo: number[] = [], branchSpin: number[] = []
  const node = new Uint8Array(V)
  for (let v = 0; v < V; v++) if (degree[v] > 0 && (degree[v] !== 2 || around[v] || border[v])) node[v] = 1
  const walk = (v: number, first: number): void => {
    // first: the corner on the left of the edge that runs out of v
    const b = branchFrom.length
    let x = v, c = first
    branchFrom.push(v); branchSpin.push(spin[first])
    for (;;) {
      branch[c] = branch[op[c]] = b; along[c] = 1; along[op[c]] = 0
      x = tv[prev3(c)]
      if (node[x]) break
      let on = -1
      for (let e = fans.start[x]; e < fans.start[x + 1]; e++) { const d = fans.corner[e]; if (op[d] >= 0 && seam[d] && branch[d] < 0) { on = d; break } }
      if (on < 0) break
      c = on
    }
    branchTo.push(x)
  }
  for (let v = 0; v < V; v++) {
    if (!node[v]) continue
    for (let e = fans.start[v]; e < fans.start[v + 1]; e++) { const c = fans.corner[e]; if (op[c] >= 0 && seam[c] && branch[c] < 0) walk(v, c) }
  }
  for (let c = 0; c < C; c++) if (op[c] >= 0 && seam[c] && branch[c] < 0) { node[tv[next3(c)]] = 1; walk(tv[next3(c)], c) }
  const B = branchFrom.length

  // ---- Every corner in numbers: turned(vertex, rot) plus steps of branches, each turned.
  const rot = new Int8Array(C).fill(-1), termStart = new Int32Array(C + 1), termB: number[] = [], termR: number[] = []
  const lists: (number[] | null)[] = new Array(C).fill(null)      // branch, turn, branch, turn ... (a turn of 2 more is a minus)
  interface Closing { v: number; spin: number; terms: number[] }
  const closing: Closing[] = []
  {
    const cornerOf = new Int32Array(V).fill(-1)
    // On a border the walk has to start at the end of the fan: at the corner whose edge on the near side has nothing
    // beyond.
    for (let c = 0; c < C; c++) { const v = tv[c]; if (cornerOf[v] < 0 || op[prev3(c)] < 0) cornerOf[v] = c }
    for (let v = 0; v < V; v++) {
      const first = cornerOf[v]
      if (first < 0) continue
      let c = first, r = 0, terms: number[] = []
      for (;;) {
        rot[c] = r
        if (terms.length > 0) lists[c] = terms
        const e = next3(c), o = op[e]        // across the edge from v to the last corner of this triangle
        if (o < 0) break
        const k = spin[e]
        if (branch[e] >= 0) {
          terms = terms.slice()
          if (along[e]) {
            // here = turned(there, k) + step, so there = turned(here - step, -k)
            for (let i = 1; i < terms.length; i += 2) terms[i] = (terms[i] + 4 - k) & 3
            terms.push(branch[e], (2 + 4 - k) & 3)
          } else {
            // there is on the left: there = turned(here, spin of the left side) + step
            const left = spin[o]
            for (let i = 1; i < terms.length; i += 2) terms[i] = (terms[i] + left) & 3
            terms.push(branch[e], 0)
          }
          r = (r + (along[e] ? 4 - k : spin[o])) & 3
        }
        c = next3(o)
        if (c === first) { if (node[v] || around[v]) closing.push({ v, spin: r, terms }); break }
        if (rot[c] >= 0) break
      }
    }
  }
  for (let c = 0; c < C; c++) {
    termStart[c] = termB.length
    const l = lists[c]
    if (l) for (let i = 0; i < l.length; i += 2) { termB.push(l[i]); termR.push(l[i + 1]) }
  }
  termStart[C] = termB.length

  // ---- The late numbers: the places of the vertices that are turned around, the steps of the branches, and one
  // number for every run of a hard line.
  const lateOf = new Int32Array(V).fill(-1), turnedAt: number[] = []
  for (const { v, spin: r } of closing) if (r !== 0 && lateOf[v] < 0) { lateOf[v] = turnedAt.length; turnedAt.push(v) }
  const S = turnedAt.length, taken = new Uint8Array(V)
  for (const v of turnedAt) taken[v] = 1
  const held = lines ? linesOf(m, lines, ux, vx) : null, H = held ? held.count : 0
  const late = 2 * (S + B) + H, solver = new Frontal(V, late, fans2(m, fans).start, fans2(m, fans).to, pos, taken)
  log?.(`turned around ${S}, branches ${B}, closings ${closing.length}, lines ${H}, late ${late}`)

  const vars = new Int32Array(64), coefs = new Float64Array(64)
  let n = 0
  const put = (index: number, coef: number): void => {
    for (let i = 0; i < n; i++) if (vars[i] === index) { coefs[i] += coef; return }
    vars[n] = index; coefs[n++] = coef
  }
  /** Adds the number q (0 = u, 1 = v) of a corner, times f. A pair turned r times has its number q from its number
   *  q ^ (r & 1), with a sign. */
  const sign = [[1, 1], [-1, 1], [-1, -1], [1, -1]]
  const pair = (base: number, r: number, q: number, f: number): void => put(base + (q ^ (r & 1)), f * sign[r & 3][q])
  const corner = (c: number, q: number, f: number): void => {
    const v = tv[c]
    pair(lateOf[v] >= 0 ? 2 * V + 2 * lateOf[v] : 2 * v, rot[c], q, f)
    for (let i = termStart[c]; i < termStart[c + 1]; i++) pair(2 * V + 2 * (S + termB[i]), termR[i], q, f)
  }
  const cot = cotangents(m)
  const stiff = new Float64Array(T).fill(1)
  const build = (): void => {
    solver.clear()
    for (let c = 0; c < C; c++) {
      const t = (c / 3) | 0, a = next3(c), b = prev3(c), h = side[t], pa = tv[a] * 3, pb = tv[b] * 3
      const ex = pos[pb] - pos[pa], ey = pos[pb + 1] - pos[pa + 1], ez = pos[pb + 2] - pos[pa + 2], w = cot[c] / 2 * stiff[t]
      for (let q = 0; q < 2; q++) {
        const d = q === 0 ? ux : vx, want = (ex * d[t * 3] + ey * d[t * 3 + 1] + ez * d[t * 3 + 2]) / h
        n = 0
        corner(b, q, 1); corner(a, q, -1)
        solver.square(vars, coefs, n, w, want)
      }
      if (held && held.across[c] >= 0) {
        n = 0
        corner(b, held.across[c], 1); corner(a, held.across[c], -1)
        solver.square(vars, coefs, n, PG.LINE, 0)
        if (held.first[c] >= 0) {
          n = 0
          corner(a, held.across[c], 1); put(2 * V + 2 * (S + B) + held.first[c], -1)
          solver.square(vars, coefs, n, PG.LINE, 0)
        }
      }
    }
    solver.factor(PG.GROUND)
  }

  // ---- Which of the late numbers are free: around every vertex of the cut the steps have to add up.
  const free = freeNumbers(closing, S, B, H, lateOf, branchFrom, branchTo, log)

  let chosen: Float64Array = new Float64Array(late), energy = 0, over = 0
  const uv = new Float64Array(C * 2)
  for (let round = 0; ; round++) {
    let t0 = performance.now()
    build()
    log?.(`factor ${Math.round(performance.now() - t0)} ms`)
    t0 = performance.now()
    const best = chooseWhole(solver.left, solver.wide, free, round === 0 ? null : chosen)
    chosen = best.y; energy = best.energy
    log?.(`whole numbers: ${free.count} free, energy relaxed ${best.relaxed.toFixed(2)} rounded ${best.rounded.toFixed(2)} bettered ${best.energy.toFixed(2)} in ${best.steps} steps, ${Math.round(performance.now() - t0)} ms`)
    const x = solver.back(chosen)
    for (let c = 0; c < C; c++) {
      const v = tv[c], l = lateOf[v]
      const a = l >= 0 ? chosen[2 * l] : x[2 * v], b = l >= 0 ? chosen[2 * l + 1] : x[2 * v + 1], r = rot[c]
      let s = turnedX(r, a, b), t = turnedY(r, a, b)
      for (let i = termStart[c]; i < termStart[c + 1]; i++) {
        const p = chosen[2 * (S + termB[i])], q = chosen[2 * (S + termB[i]) + 1]
        s += turnedX(termR[i], p, q); t += turnedY(termR[i], p, q)
      }
      uv[c * 2] = s; uv[c * 2 + 1] = t
    }
    over = 0
    for (let t = 0; t < T; t++) {
      const o = t * 6, d = (uv[o + 2] - uv[o]) * (uv[o + 5] - uv[o + 1]) - (uv[o + 3] - uv[o + 1]) * (uv[o + 4] - uv[o])
      if (d <= 0) over++
    }
    log?.(`turned over ${over} of ${T}`)
    if (round >= PG.STIFFER || over === 0) break
    for (let t = 0; t < T; t++) {
      const o = t * 6, d = (uv[o + 2] - uv[o]) * (uv[o + 5] - uv[o + 1]) - (uv[o + 3] - uv[o + 1]) * (uv[o + 4] - uv[o])
      const asked = 2 * m.area[t] / (side[t] * side[t]), ratio = d / Math.max(asked, 1e-300)
      if (ratio < 0.25) stiff[t] = Math.min(64, stiff[t] * (ratio <= 0 ? 3 : 1.7))
    }
  }

  const step = new Int32Array(C * 2)
  for (let c = 0; c < C; c++) {
    const b = branch[c]
    if (b < 0) continue
    const p = chosen[2 * (S + b)], q = chosen[2 * (S + b) + 1]
    if (along[c]) { step[c * 2] = p; step[c * 2 + 1] = q } else {
      // beyond = turned(here, k) + step, so here = turned(beyond - step, -k)
      const k = 4 - spin[op[c]]
      step[c * 2] = Math.round(turnedX(k, -p, -q)); step[c * 2 + 1] = Math.round(turnedY(k, -p, -q))
    }
  }
  return { uv, spin, step, seam, side, over, whole: free.count, energy }
}

/** The neighbours of every vertex, each once, both ways, also along a border. */
let lastFans: { of: PlanMesh; start: Uint32Array; to: Int32Array } | null = null
function fans2(m: PlanMesh, fans: { start: Uint32Array; to: Int32Array }): { start: Uint32Array; to: Int32Array } {
  if (lastFans && lastFans.of === m) return lastFans
  const { V, T, tv, op } = m, extra: number[][] = []
  let more = 0
  for (let c = 0; c < T * 3; c++) if (op[c] < 0) { const a = tv[next3(c)], b = tv[prev3(c)]; (extra[b] ??= []).push(a); more++ }
  const start = new Uint32Array(V + 1), to = new Int32Array(fans.to.length + more)
  let at = 0
  for (let v = 0; v < V; v++) {
    start[v] = at
    for (let e = fans.start[v]; e < fans.start[v + 1]; e++) to[at++] = fans.to[e]
    if (extra[v]) for (const x of extra[v]) to[at++] = x
  }
  start[V] = at
  lastFans = { of: m, start, to }
  return lastFans
}

interface Held { count: number; across: Int8Array; first: Int32Array }
/** The runs of the hard lines: `across` per corner is the number (0 = u, 1 = v) that stays the same along the edge that
 *  it faces, or -1; `first` is set at one corner of every run, to the number of the run. */
function linesOf(m: PlanMesh, lines: Uint8Array, ux: Float64Array, vx: Float64Array): Held {
  const { T, V, tv, op, pos } = m, C = T * 3, across = new Int8Array(C).fill(-1), first = new Int32Array(C).fill(-1)
  const at: number[][] = []
  for (let c = 0; c < C; c++) {
    if (!lines[c]) continue
    const t = ((c / 3) | 0) * 3, a = tv[next3(c)] * 3, b = tv[prev3(c)] * 3
    const x = pos[b] - pos[a], y = pos[b + 1] - pos[a + 1], z = pos[b + 2] - pos[a + 2]
    const u = Math.abs(x * ux[t] + y * ux[t + 1] + z * ux[t + 2]), v = Math.abs(x * vx[t] + y * vx[t + 1] + z * vx[t + 2])
    if (Math.max(u, v) < 0.9 * Math.hypot(x, y, z)) continue
    across[c] = u > v ? 1 : 0
    if (op[c] < 0 || c < op[c]) { (at[a / 3] ??= []).push(c); (at[b / 3] ??= []).push(c) }
  }
  // Runs: edges that go on straight through a vertex with two of them.
  const run = new Int32Array(C).fill(-1)
  let count = 0
  const straight = (c: number, d: number, v: number): boolean => {
    const from = (e: number): number[] => {
      const a = tv[next3(e)], b = tv[prev3(e)], o = (a === v ? b : a) * 3, x = pos[o] - pos[v * 3], y = pos[o + 1] - pos[v * 3 + 1], z = pos[o + 2] - pos[v * 3 + 2]
      const l = Math.hypot(x, y, z) || 1
      return [x / l, y / l, z / l]
    }
    const p = from(c), q = from(d)
    return p[0] * q[0] + p[1] * q[1] + p[2] * q[2] < -0.6
  }
  for (let c = 0; c < C; c++) {
    if (across[c] < 0 || run[c] >= 0 || (op[c] >= 0 && op[c] < c)) continue
    first[c] = count
    const stack = [c]
    run[c] = count
    while (stack.length > 0) {
      const d = stack.pop()!
      for (const v of [tv[next3(d)], tv[prev3(d)]]) {
        const here = at[v]
        if (!here || here.length !== 2) continue
        const e = here[0] === d ? here[1] : here[0]
        if (run[e] < 0 && straight(d, e, v)) { run[e] = count; stack.push(e) }
      }
    }
    count++
  }
  void V
  return { count, across, first }
}

interface Free { count: number; late: number; start: Int32Array; of: Int32Array; coef: Float64Array }
/** Says every late number as a whole combination of free ones: late i = sum of coef x free of, start[i] .. start[i + 1].
 *  Pairs are counted as whole complex numbers, so that a quarter turn is a factor. */
function freeNumbers(
  closing: { v: number; spin: number; terms: number[] }[], S: number, B: number, H: number, lateOf: Int32Array,
  branchFrom: number[], branchTo: number[], log: ((text: string) => void) | null,
): Free {
  type Sum = Map<number, [number, number]>
  const add = (into: Sum, key: number, re: number, im: number): void => {
    const x = into.get(key)
    if (x) { x[0] += re; x[1] += im; if (x[0] === 0 && x[1] === 0) into.delete(key) } else if (re !== 0 || im !== 0) into.set(key, [re, im])
  }
  const unit = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  // Around v: turned(p, spin) + the terms = p.
  const rows: Sum[] = [], rowAt = new Map<number, number>()
  for (const { v, spin, terms } of closing) {
    const row: Sum = new Map()
    if (lateOf[v] >= 0) add(row, lateOf[v], unit[spin][0] - 1, unit[spin][1])
    for (let i = 0; i < terms.length; i += 2) add(row, S + terms[i], unit[terms[i + 1]][0], unit[terms[i + 1]][1])
    rowAt.set(v, rows.length); rows.push(row)
  }
  // The branches as a tree over the vertices of the cut; worked off from its ends.
  const nodes = new Map<number, number[]>()
  for (let b = 0; b < B; b++) { for (const v of [branchFrom[b], branchTo[b]]) { const l = nodes.get(v); if (l) l.push(b); else nodes.set(v, [b]) } }
  const solved = new Map<number, Sum>()         // late pair -> what it is
  const parent = new Map<number, number>(), order: number[] = [], seen = new Set<number>()
  // A tree starts at a border if there is one: there nothing has to close.
  const starts = [...nodes.keys()].sort((a, b) => Number(rowAt.has(a)) - Number(rowAt.has(b)) || Number(lateOf[b] >= 0) - Number(lateOf[a] >= 0) || a - b)
  const roots: number[] = []
  for (const s of starts) {
    if (seen.has(s)) continue
    seen.add(s); roots.push(s)
    const queue = [s]
    for (let h = 0; h < queue.length; h++) {
      const v = queue[h]
      order.push(v)
      for (const b of nodes.get(v)!) {
        const x = branchFrom[b] === v ? branchTo[b] : branchFrom[b]
        if (seen.has(x)) continue
        seen.add(x); parent.set(x, b); queue.push(x)
      }
    }
  }
  const expand = (row: Sum): Sum => {
    const out: Sum = new Map()
    for (const [key, [a, b]] of row) {
      const known = solved.get(key)
      if (!known) { add(out, key, a, b); continue }
      for (const [k, [x, y]] of known) add(out, k, a * x - b * y, a * y + b * x)
    }
    return out
  }
  const take = (row: Sum, key: number): void => {
    // coefficient x key = -(the others), the coefficient a unit
    const [a, b] = row.get(key)!, out: Sum = new Map()
    for (const [k, [x, y]] of row) if (k !== key) add(out, k, -(x * a + y * b), -(y * a - x * b))
    solved.set(key, out)
  }
  let stuck = 0
  for (let i = order.length - 1; i >= 0; i--) {
    const v = order[i], b = parent.get(v), r = rowAt.get(v)
    if (b === undefined || r === undefined) continue
    const row = expand(rows[r]), c = row.get(S + b)
    if (!c || c[0] * c[0] + c[1] * c[1] !== 1) { if (row.size > 0) stuck++; continue }
    take(row, S + b)
  }
  for (const v of roots) {
    const r = rowAt.get(v)
    if (r === undefined) continue
    let row = expand(rows[r])
    if (row.size === 0) continue
    // Every coefficient holds the factor 1 + i.
    let even = true
    for (const [, [a, b]] of row) if ((a + b) % 2 !== 0) even = false
    if (even) { const half: Sum = new Map(); for (const [k, [a, b]] of row) add(half, k, (a + b) / 2, (b - a) / 2); row = half }
    let key = -1
    for (const [k, [a, b]] of row) if (a * a + b * b === 1 && (key < 0 || k < key)) key = k
    if (key < 0) { stuck++; continue }
    take(row, key)
  }
  if (stuck > 0) log?.(`closings that could not be worked off: ${stuck}`)
  // What was said early may use what was said later.
  const pairs = S + B, index = new Int32Array(pairs).fill(-1)
  let count = 0
  for (let k = 0; k < pairs; k++) if (!solved.has(k)) { index[k] = count; count++ }
  const start = new Int32Array(2 * pairs + H + 1), of: number[] = [], coef: number[] = []
  for (let k = 0; k < pairs; k++) {
    let sum: Sum = solved.get(k) ?? new Map([[k, [1, 0] as [number, number]]])
    for (let guard = 0; guard < 10000; guard++) {
      let more = false
      for (const key of sum.keys()) if (solved.has(key)) { more = true; break }
      if (!more) break
      sum = expand(sum)
    }
    start[2 * k] = of.length
    for (const [key, [a, b]] of sum) { if (a !== 0) { of.push(2 * index[key]); coef.push(a) } if (b !== 0) { of.push(2 * index[key] + 1); coef.push(-b) } }
    start[2 * k + 1] = of.length
    for (const [key, [a, b]] of sum) { if (b !== 0) { of.push(2 * index[key]); coef.push(b) } if (a !== 0) { of.push(2 * index[key] + 1); coef.push(a) } }
  }
  for (let i = 0; i < H; i++) { start[2 * pairs + i] = of.length; of.push(2 * count + i); coef.push(1) }
  start[2 * pairs + H] = of.length
  return { count: 2 * count + H, late: 2 * pairs + H, start, of: Int32Array.from(of), coef: Float64Array.from(coef) }
}

/** The whole numbers that cost least, as near as rounding one by one and then steps of one can find them. `left` is
 *  what the solver left: half y·A·y - r·y, r in the last row. */
function chooseWhole(left: Float64Array, wide: number, free: Free, from: Float64Array | null): { y: Float64Array; relaxed: number; rounded: number; energy: number; steps: number } {
  const { count: n, late, start, of, coef } = free
  const A = new Float64Array(n * n), r = new Float64Array(n)
  // Z' A Z, by way of A Z.
  const AZ = new Float64Array(late * n)
  for (let i = 0; i < late; i++) for (let j = 0; j < late; j++) {
    const a = i >= j ? left[i * wide + j] : left[j * wide + i]
    if (a === 0) continue
    for (let e = start[j]; e < start[j + 1]; e++) AZ[i * n + of[e]] += a * coef[e]
  }
  for (let i = 0; i < late; i++) for (let e = start[i]; e < start[i + 1]; e++) {
    const f = coef[e], to = of[e] * n
    for (let k = 0; k < n; k++) A[to + k] += f * AZ[i * n + k]
    r[of[e]] += f * left[late * wide + i]
  }
  for (let i = 0; i < n; i++) A[i * n + i] += 1e-9
  // The inverse, and with it where the numbers would lie if they did not have to be whole.
  const P = invert(A, n), z = new Float64Array(n)
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < n; k++) s += P[i * n + k] * r[k]; z[i] = s }
  const cost = (x: Float64Array): number => { let e = 0; for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < n; k++) s += A[i * n + k] * x[k]; e += x[i] * (0.5 * s - r[i]) } return e }
  const relaxed = cost(z), whole = new Float64Array(n), done = new Uint8Array(n)
  if (from) {
    // Later rounds start at the numbers there were.
    for (let i = 0; i < late; i++) if (start[i + 1] - start[i] === 1 && coef[start[i]] === 1) whole[of[start[i]]] = from[i]
  } else for (let k = 0; k < n; k++) {
    // The surest: where the other whole number would cost most more.
    let best = -1, most = -Infinity
    for (let i = 0; i < n; i++) {
      if (done[i]) continue
      const off = Math.abs(z[i] - Math.round(z[i])), sure = (1 - 2 * off) / Math.max(P[i * n + i], 1e-300)
      if (sure > most) { most = sure; best = i }
    }
    const value = Math.round(z[best]), d = (value - z[best]) / P[best * n + best]
    whole[best] = value; done[best] = 1
    const row = P.slice(best * n, best * n + n), p = row[best]
    for (let i = 0; i < n; i++) if (!done[i]) z[i] += row[i] * d
    z[best] = value
    for (let i = 0; i < n; i++) {
      if (done[i] || row[i] === 0) continue
      const f = row[i] / p, o = i * n
      for (let j = 0; j < n; j++) P[o + j] -= f * row[j]
    }
  }
  const rounded = cost(whole)
  // Steps of one, alone and two at a time, as long as they gain.
  const slope = new Float64Array(n)
  for (let i = 0; i < n; i++) { let s = -r[i]; for (let k = 0; k < n; k++) s += A[i * n + k] * whole[k]; slope[i] = s }
  let steps = 0
  for (; steps < 20 * n + 100; steps++) {
    let gain = -1e-7, a = -1, b = -1, sa = 0, sb = 0
    for (let i = 0; i < n; i++) {
      const si = slope[i] > 0 ? -1 : 1, one = 0.5 * A[i * n + i] + si * slope[i]
      if (one < gain) { gain = one; a = i; sa = si; b = -1 }
      for (let s = -1; s <= 1; s += 2) {
        const alone = 0.5 * A[i * n + i] + s * slope[i]
        for (let j = i + 1; j < n; j++) {
          const cross = A[i * n + j] * s + slope[j], sj = cross > 0 ? -1 : 1, two = alone + 0.5 * A[j * n + j] + sj * cross
          if (two < gain) { gain = two; a = i; sa = s; b = j; sb = sj }
        }
      }
    }
    if (a < 0) break
    whole[a] += sa
    for (let i = 0; i < n; i++) slope[i] += sa * A[i * n + a]
    if (b >= 0) { whole[b] += sb; for (let i = 0; i < n; i++) slope[i] += sb * A[i * n + b] }
  }
  const y = new Float64Array(late)
  for (let i = 0; i < late; i++) for (let e = start[i]; e < start[i + 1]; e++) y[i] += coef[e] * whole[of[e]]
  return { y, relaxed, rounded, energy: cost(whole), steps }
}

/** The inverse of a symmetric positive matrix. */
function invert(A: Float64Array, n: number): Float64Array {
  const L = A.slice()
  for (let j = 0; j < n; j++) {
    let d = L[j * n + j]
    for (let k = 0; k < j; k++) d -= L[j * n + k] * L[j * n + k]
    d = Math.sqrt(Math.max(d, 1e-12))
    L[j * n + j] = d
    for (let i = j + 1; i < n; i++) {
      let s = L[i * n + j]
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k]
      L[i * n + j] = s / d
    }
  }
  // The inverse of L by rows, then its square.
  const M = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    M[i * n + i] = 1
    for (let k = 0; k < i; k++) { const f = L[i * n + k]; if (f !== 0) for (let j = 0; j <= k; j++) M[i * n + j] -= f * M[k * n + j] }
    const d = L[i * n + i]
    for (let j = 0; j <= i; j++) M[i * n + j] /= d
  }
  const P = new Float64Array(n * n)
  for (let k = 0; k < n; k++) for (let i = 0; i <= k; i++) { const f = M[k * n + i]; if (f !== 0) for (let j = 0; j <= k; j++) P[i * n + j] += f * M[k * n + j] }
  return P
}
