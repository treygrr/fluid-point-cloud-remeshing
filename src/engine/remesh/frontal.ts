// A direct solver for the plan (docs/DESIGN.md, section 2.2): the smallest value of a sum of squares over a mesh, two
// numbers per vertex, and a few numbers more, the late ones, that are only decided after the others: those that have
// to be whole.
//
// The vertices are put in an order by cutting the mesh in half again and again; what lies on a cut comes after both
// halves. Every piece is then a small dense matrix that is worked off by itself and hands what is left to the cut
// above it. In the end only the late numbers are left, with a small dense matrix that says what every choice of them
// costs. When they are chosen, back() gives all the others.

/** Vertices of a piece that is not cut any further. */
const LEAF = 40

interface Piece {
  own: Int32Array               // vertices worked off here
  rest: Int32Array              // vertices above it that they touch, in the order that they are worked off
  late: Int32Array              // late numbers that they touch, rising
  parts: number[]               // the pieces below
  size: number
  panel: Float64Array | null    // the worked-off columns, size x 2 own.length by rows
}

export class Frontal {
  /** After factor(): what is left for the late numbers, by rows, late + 1 wide; the last row is the right side. */
  left: Float64Array = new Float64Array(0)
  readonly wide: number
  private readonly pieces: Piece[] = []
  private readonly order: Int32Array
  private readonly block: Float64Array          // 4 per directed edge: what vertex and neighbour have in common
  private readonly diagonal: Float64Array       // 3 per vertex: xx, xy, yy
  private readonly right: Float64Array          // 2 per vertex
  private readonly lateAt: Map<number, Float64Array>[]
  private readonly lateLate: Float64Array

  /** `start`, `to`: the neighbours of every vertex. `taken`: 1 for a vertex that takes no part. */
  constructor(
    readonly count: number, readonly late: number,
    private readonly start: Uint32Array, private readonly to: Int32Array,
    pos: Float64Array, taken: Uint8Array,
  ) {
    this.wide = late + 1
    this.block = new Float64Array(to.length * 4)
    this.diagonal = new Float64Array(count * 3)
    this.right = new Float64Array(count * 2)
    this.lateAt = new Array(count)
    this.lateLate = new Float64Array(this.wide * this.wide)
    this.order = new Int32Array(count).fill(-1)
    const all: number[] = []
    for (let v = 0; v < count; v++) if (!taken[v]) all.push(v)
    if (all.length > 0) this.cut(Int32Array.from(all), pos, new Int32Array(count).fill(-1))
    let at = 0
    for (const piece of this.pieces) for (const v of piece.own) this.order[v] = at++
  }

  /** Puts a set of vertices into pieces, those below before those above; the number of the last. */
  private cut(set: Int32Array, pos: Float64Array, side: Int32Array): number {
    const parts: number[] = []
    let own = set
    if (set.length > LEAF) {
      // Across each of the three axes, in the middle; the cut with the fewest vertices on it is taken.
      let fewest = Infinity, a: number[] = [], b: number[] = []
      for (let axis = 0; axis < 3; axis++) {
        const middle = Float64Array.from(set, v => pos[v * 3 + axis]).sort()[set.length >> 1]
        for (const v of set) side[v] = pos[v * 3 + axis] < middle ? 1 : 2
        const low: number[] = [], high: number[] = [], on: number[] = []
        for (const v of set) {
          if (side[v] === 2) { high.push(v); continue }
          let meets = false
          for (let e = this.start[v]; e < this.start[v + 1] && !meets; e++) meets = side[this.to[e]] === 2
          if (meets) on.push(v); else low.push(v)
        }
        for (const v of set) side[v] = -1
        if (high.length === set.length || Math.min(low.length + on.length, high.length) < set.length / 5) continue
        if (on.length < fewest) { fewest = on.length; a = low; b = high; own = Int32Array.from(on) }
      }
      if (fewest < Infinity) {
        if (a.length > 0) parts.push(this.cut(Int32Array.from(a), pos, side))
        if (b.length > 0) parts.push(this.cut(Int32Array.from(b), pos, side))
      }
    }
    this.pieces.push({ own, rest: new Int32Array(0), late: new Int32Array(0), parts, size: 0, panel: null })
    return this.pieces.length - 1
  }

  clear(): void {
    this.block.fill(0); this.diagonal.fill(0); this.right.fill(0); this.lateLate.fill(0); this.lateAt.fill(undefined as never)
  }

  /** Adds w (c · x - g)² / 2. A variable is 2 v + axis for a vertex, 2 count + i for a late number. */
  square(vars: Int32Array, coefs: Float64Array, n: number, w: number, g: number): void {
    const { count, start, to, block, diagonal, right, lateLate, lateAt, wide } = this, far = 2 * count
    for (let i = 0; i < n; i++) {
      const a = vars[i], wa = w * coefs[i]
      if (a >= far) lateLate[(wide - 1) * wide + a - far] += wa * g
      else right[a] += wa * g
      for (let j = 0; j < n; j++) {
        const b = vars[j], value = wa * coefs[j]
        if (a >= far) { if (b >= far && b <= a) lateLate[(a - far) * wide + b - far] += value; continue }
        const v = a >> 1, p = a & 1
        if (b >= far) {
          let row = lateAt[v]
          if (!row) row = lateAt[v] = new Map()
          let pair = row.get(b - far)
          if (!pair) { pair = new Float64Array(2); row.set(b - far, pair) }
          pair[p] += value
          continue
        }
        const x = b >> 1, q = b & 1
        if (x === v) { if (q <= p) diagonal[v * 3 + p + q] += value; continue }
        for (let e = start[v]; e < start[v + 1]; e++) if (to[e] === x) { block[e * 4 + p * 2 + q] += value; break }
      }
    }
  }

  /** Works the vertices off. `ground` is added to every one of them: what holds a part that nothing else holds. */
  factor(ground: number): void {
    const { pieces, order, start, to, block, diagonal, right, lateAt, late, wide } = this
    const local = new Int32Array(this.count).fill(-1), lateLocal = new Int32Array(late).fill(-1)
    const passed: (Float64Array | null)[] = new Array(pieces.length).fill(null)
    const seen = new Int32Array(this.count).fill(-1), lateSeen = new Int32Array(late).fill(-1)
    this.left = this.lateLate.slice()
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p], { own, parts } = piece
      // What it touches above.
      const rest: number[] = [], lates: number[] = []
      for (const v of own) seen[v] = p
      for (const v of own) {
        for (let e = start[v]; e < start[v + 1]; e++) {
          const x = to[e]
          if (order[x] > order[v] && seen[x] !== p) { seen[x] = p; rest.push(x) }
        }
        const row = lateAt[v]
        if (row) for (const l of row.keys()) if (lateSeen[l] !== p) { lateSeen[l] = p; lates.push(l) }
      }
      for (const c of parts) {
        for (const x of pieces[c].rest) if (seen[x] !== p) { seen[x] = p; rest.push(x) }
        for (const l of pieces[c].late) if (lateSeen[l] !== p) { lateSeen[l] = p; lates.push(l) }
      }
      rest.sort((a, b) => order[a] - order[b]); lates.sort((a, b) => a - b)
      piece.rest = Int32Array.from(rest); piece.late = Int32Array.from(lates)
      const k = own.length * 2, above = k + rest.length * 2, m = above + lates.length + 1
      piece.size = m
      const F = new Float64Array(m * m)
      own.forEach((v, i) => { local[v] = i * 2 })
      rest.forEach((v, i) => { local[v] = k + i * 2 })
      lates.forEach((l, i) => { lateLocal[l] = above + i })
      for (const v of own) {
        const a = local[v]
        F[a * m + a] += diagonal[v * 3] + ground; F[(a + 1) * m + a] += diagonal[v * 3 + 1]; F[(a + 1) * m + a + 1] += diagonal[v * 3 + 2] + ground
        F[(m - 1) * m + a] += right[v * 2]; F[(m - 1) * m + a + 1] += right[v * 2 + 1]
        for (let e = start[v]; e < start[v + 1]; e++) {
          const x = to[e]
          if (order[x] <= order[v]) continue
          const b = local[x], o = e * 4
          F[b * m + a] += block[o]; F[b * m + a + 1] += block[o + 2]
          F[(b + 1) * m + a] += block[o + 1]; F[(b + 1) * m + a + 1] += block[o + 3]
        }
        const row = lateAt[v]
        if (row) for (const [l, pair] of row) { const b = lateLocal[l]; F[b * m + a] += pair[0]; F[b * m + a + 1] += pair[1] }
      }
      for (const c of parts) {
        const below = pieces[c], U = passed[c]
        // Nothing was above that piece: it has given what was left to the late numbers already.
        if (!U) continue
        const n = below.rest.length * 2 + below.late.length + 1, at = new Int32Array(n)
        for (let i = 0; i < below.rest.length; i++) { at[i * 2] = local[below.rest[i]]; at[i * 2 + 1] = at[i * 2] + 1 }
        for (let i = 0; i < below.late.length; i++) at[below.rest.length * 2 + i] = lateLocal[below.late[i]]
        at[n - 1] = m - 1
        for (let i = 0; i < n; i++) {
          const r = at[i] * m, from = i * n
          for (let j = 0; j <= i; j++) F[r + at[j]] += U[from + j]
        }
        passed[c] = null
      }
      eliminate(F, m, k)
      const panel = new Float64Array(m * k)
      for (let i = 0; i < m; i++) for (let j = 0, n = Math.min(k, i + 1); j < n; j++) panel[i * k + j] = F[i * m + j]
      piece.panel = panel
      const n = m - k
      if (rest.length > 0) {
        const U = new Float64Array(n * n)
        for (let i = 0; i < n; i++) U.set(F.subarray((i + k) * m + k, (i + k) * m + k + i + 1), i * n)
        passed[p] = U
      } else {
        // Nothing is above it: what is left is for the late numbers.
        for (let i = 0; i < n; i++) {
          const r = (i === n - 1 ? late : lates[i]) * wide
          for (let j = 0; j <= i; j++) this.left[r + (j === n - 1 ? late : lates[j])] += F[(i + k) * m + k + j]
        }
      }
    }
  }

  /** The numbers of the vertices, two each, when the late ones are `chosen`, and every g of square() is `times` what it
   *  was. */
  back(chosen: Float64Array, times = 1): Float64Array {
    const { pieces } = this, x = new Float64Array(this.count * 2)
    for (let p = pieces.length - 1; p >= 0; p--) {
      const { own, rest, late, size: m, panel: L } = pieces[p], k = own.length * 2
      if (!L || k === 0) continue
      const y = L.slice((m - 1) * k, m * k)
      if (times !== 1) for (let j = 0; j < k; j++) y[j] *= times
      const take = (row: number, value: number): void => { for (let j = 0, o = row * k; j < k; j++) y[j] -= L[o + j] * value }
      for (let i = 0; i < rest.length; i++) { take(k + i * 2, x[rest[i] * 2]); take(k + i * 2 + 1, x[rest[i] * 2 + 1]) }
      for (let i = 0; i < late.length; i++) take(k + rest.length * 2 + i, chosen[late[i]])
      for (let j = k - 1; j >= 0; j--) {
        y[j] /= L[j * k + j]
        for (let i = 0; i < j; i++) y[i] -= L[j * k + i] * y[j]
      }
      for (let i = 0; i < own.length; i++) { x[own[i] * 2] = y[i * 2]; x[own[i] * 2 + 1] = y[i * 2 + 1] }
    }
    return x
  }
}

/** Works off the first k of the m rows and columns of a symmetric matrix, of which only the lower half is there. */
function eliminate(F: Float64Array, m: number, k: number): void {
  const B = 48
  for (let from = 0; from < k; from += B) {
    const end = Math.min(k, from + B)
    for (let j = from; j < end; j++) {
      const row = j * m
      let d = F[row + j]
      for (let q = from; q < j; q++) d -= F[row + q] * F[row + q]
      d = d > 1e-300 ? Math.sqrt(d) : 1e150
      F[row + j] = d
      for (let i = j + 1; i < m; i++) {
        const o = i * m
        let s = F[o + j]
        for (let q = from; q < j; q++) s -= F[o + q] * F[row + q]
        F[o + j] = s / d
      }
    }
    // What is left, less what these columns take from it: two rows by three columns at a time, so that every number is
    // read once for several products.
    const n = end - from
    let i = end
    for (; i + 1 < m; i += 2) {
      const a = i * m + from, b = a + m
      let j = end
      for (; j + 2 <= i; j += 3) {
        const c = j * m + from, d = c + m, e = d + m
        let s0 = 0, s1 = 0, s2 = 0, t0 = 0, t1 = 0, t2 = 0
        for (let q = 0; q < n; q++) {
          const x = F[a + q], y = F[b + q], u = F[c + q], v = F[d + q], w = F[e + q]
          s0 += x * u; s1 += x * v; s2 += x * w
          t0 += y * u; t1 += y * v; t2 += y * w
        }
        const o = i * m + j, r = o + m
        F[o] -= s0; F[o + 1] -= s1; F[o + 2] -= s2
        F[r] -= t0; F[r + 1] -= t1; F[r + 2] -= t2
      }
      for (; j <= i + 1; j++) {
        const c = j * m + from
        let s0 = 0, t0 = 0
        for (let q = 0; q < n; q++) { const u = F[c + q]; s0 += F[a + q] * u; t0 += F[b + q] * u }
        if (j <= i) F[i * m + j] -= s0
        F[(i + 1) * m + j] -= t0
      }
    }
    for (; i < m; i++) for (let j = end; j <= i; j++) {
      const a = i * m + from, c = j * m + from
      let s0 = 0
      for (let q = 0; q < n; q++) s0 += F[a + q] * F[c + q]
      F[i * m + j] -= s0
    }
  }
}
