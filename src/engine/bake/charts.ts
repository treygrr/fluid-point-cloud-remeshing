// Cuts a mesh of quads into charts: pieces that each lie flat on a texture without much stretch.
//
// Every chart faces one way: no quad in it turns away from the chart's axis by more than CONE. Charts grow from their
// seeds all at once, the quad nearest to its seed first, and never over a hard edge. Then every chart is seeded again
// in its middle, as in Lloyd's algorithm, so that they become round and their borders short. A place that no chart
// reaches gets a seed of its own: there are only as many charts as the shape asks for.

export const CH = {
  /** Two quads that turn away from each other by more than this, in degrees, meet in a hard edge: a seam. On a model
   *  of which more than MANY of the sides were hard so, as on strands of a few quads around, the next angle counts. */
  HARD: [45, 65, 85, 110], MANY: 0.08,
  /** Degrees between the axis of a chart and its quads. */
  CONE: 62,
  /** The same for a small chart that is given to a neighbour. */
  CONE_SMALL: 78,
  /** Rounds of growing. */
  ROUNDS: 14,
  /** A chart of fewer quads than this is given to a neighbour if one can take it. */
  SMALL: 12,
}

const RAD = Math.PI / 180

export interface QuadFacts {
  count: number
  /** Four per quad: the quad at the side from corner k to k + 1; -1 where there is none, or more than one. */
  beside: Int32Array
  /** Four per quad: that side is a hard edge. */
  hard: Uint8Array
  normals: Float32Array; centres: Float32Array; areas: Float32Array
}

export function quadFacts(points: Float32Array, quads: Uint32Array): QuadFacts {
  const count = quads.length >> 2
  const normals = new Float32Array(count * 3), centres = new Float32Array(count * 3), areas = new Float32Array(count)
  for (let q = 0; q < count; q++) {
    const a = quads[q * 4] * 3, b = quads[q * 4 + 1] * 3, c = quads[q * 4 + 2] * 3, d = quads[q * 4 + 3] * 3
    const ux = points[c] - points[a], uy = points[c + 1] - points[a + 1], uz = points[c + 2] - points[a + 2]
    const vx = points[d] - points[b], vy = points[d + 1] - points[b + 1], vz = points[d + 2] - points[b + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz)
    areas[q] = l / 2
    for (let k = 0; k < 3; k++) centres[q * 3 + k] = (points[a + k] + points[b + k] + points[c + k] + points[d + k]) / 4
    if (l > 0) { normals[q * 3] = nx / l; normals[q * 3 + 1] = ny / l; normals[q * 3 + 2] = nz / l } else normals[q * 3 + 2] = 1
  }
  const beside = new Int32Array(count * 4).fill(-1), twin = new Int32Array(count * 4).fill(-1), hard = new Uint8Array(count * 4)
  const sides = new Map<number, number>(), vertices = points.length / 3, bend = new Float32Array(count * 4).fill(1)
  for (let h = 0; h < count * 4; h++) {
    const a = quads[h], b = quads[(h & 3) === 3 ? h - 3 : h + 1], key = Math.min(a, b) * vertices + Math.max(a, b)
    const o = sides.get(key)
    if (o === undefined) { sides.set(key, h); continue }
    if (o === -1) continue
    if (twin[o] >= 0) {                                    // a third quad at this edge: a seam for all of them
      beside[twin[o]] = beside[o] = -1
      sides.set(key, -1)
      continue
    }
    twin[o] = h; twin[h] = o
    beside[o] = h >> 2; beside[h] = o >> 2
    const m = (o >> 2) * 3, n = (h >> 2) * 3
    // Two quads that run along the edge the same way do not belong to one side of the surface.
    const same = quads[o] === a
    bend[o] = bend[h] = same ? -2 : normals[m] * normals[n] + normals[m + 1] * normals[n + 1] + normals[m + 2] * normals[n + 2]
  }
  for (const angle of CH.HARD) {
    const limit = Math.cos(angle * RAD)
    let many = 0
    for (let h = 0; h < count * 4; h++) many += hard[h] = bend[h] < limit ? 1 : 0
    if (many <= CH.MANY * count * 4) break
  }
  return { count, beside, hard, normals, centres, areas }
}

/** Quads by what they cost, the cheapest first. */
class Heap {
  private cost: number[] = []
  private item: number[] = []
  get size(): number { return this.cost.length }
  push(cost: number, item: number): void {
    const c = this.cost, t = this.item
    let i = c.length
    c.push(cost); t.push(item)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (c[p] <= cost) break
      c[i] = c[p]; t[i] = t[p]
      i = p
    }
    c[i] = cost; t[i] = item
  }
  pop(): number {
    const c = this.cost, t = this.item, top = t[0], cost = c.pop()!, item = t.pop()!
    if (c.length) {
      let i = 0
      for (;;) {
        let k = 2 * i + 1
        if (k >= c.length) break
        if (k + 1 < c.length && c[k + 1] < c[k]) k++
        if (c[k] >= cost) break
        c[i] = c[k]; t[i] = t[k]
        i = k
      }
      c[i] = cost; t[i] = item
    }
    return top
  }
}

const dot = (a: Float32Array | Float64Array, i: number, b: Float32Array | Float64Array, j: number): number =>
  a[i * 3] * b[j * 3] + a[i * 3 + 1] * b[j * 3 + 1] + a[i * 3 + 2] * b[j * 3 + 2]

function gap(f: QuadFacts, a: number, b: number): number {
  const { centres: c } = f
  return Math.hypot(c[a * 3] - c[b * 3], c[a * 3 + 1] - c[b * 3 + 1], c[a * 3 + 2] - c[b * 3 + 2])
}

/** The mean direction of the quads of every chart. */
function axesOf(f: QuadFacts, chart: Int32Array, charts: number): Float64Array {
  const axes = new Float64Array(charts * 3)
  for (let q = 0; q < f.count; q++) if (chart[q] >= 0) for (let k = 0; k < 3; k++) axes[chart[q] * 3 + k] += f.areas[q] * f.normals[q * 3 + k]
  for (let c = 0; c < charts; c++) {
    const l = Math.hypot(axes[c * 3], axes[c * 3 + 1], axes[c * 3 + 2]) || 1
    for (let k = 0; k < 3; k++) axes[c * 3 + k] /= l
  }
  return axes
}

/** Grows a chart from every seed at once. Returns the chart of every quad; -1 where none came. */
function grow(f: QuadFacts, seeds: number[], axes: Float64Array, cone: number): Int32Array {
  const chart = new Int32Array(f.count).fill(-1), heap = new Heap(), limit = Math.cos(cone * RAD)
  const best = new Float64Array(f.count).fill(Infinity), by = new Int32Array(f.count).fill(-1)
  seeds.forEach((q, c) => { if (best[q] === Infinity) { best[q] = 0; by[q] = c; heap.push(0, q) } })
  while (heap.size > 0) {
    const q = heap.pop()
    if (chart[q] >= 0) continue
    const c = chart[q] = by[q]
    for (let k = 0; k < 4; k++) {
      const o = f.beside[q * 4 + k]
      if (o < 0 || f.hard[q * 4 + k] || chart[o] >= 0) continue
      const d = dot(f.normals, o, axes, c)
      if (d < limit) continue
      const cost = best[q] + gap(f, q, o) * (1 + 2 * (1 - d))
      if (cost < best[o]) { best[o] = cost; by[o] = c; heap.push(cost, o) }
    }
  }
  return chart
}

/** The quad of every chart that is furthest from its border: where it grows from next. */
function middles(f: QuadFacts, chart: Int32Array, charts: number): number[] {
  const heap = new Heap(), far = new Float64Array(f.count).fill(Infinity), middle = new Array<number>(charts).fill(-1)
  const depth = new Float64Array(charts).fill(-1)
  for (let q = 0; q < f.count; q++) {
    if (chart[q] < 0) continue
    for (let k = 0; k < 4; k++) if (f.beside[q * 4 + k] < 0 || f.hard[q * 4 + k] || chart[f.beside[q * 4 + k]] !== chart[q]) { far[q] = 0; heap.push(0, q); break }
  }
  while (heap.size > 0) {
    const q = heap.pop()
    for (let k = 0; k < 4; k++) {
      const o = f.beside[q * 4 + k]
      if (o < 0 || chart[o] !== chart[q]) continue
      const d = far[q] + gap(f, q, o)
      if (d < far[o]) { far[o] = d; heap.push(d, o) }
    }
  }
  for (let q = 0; q < f.count; q++) {
    const c = chart[q]
    if (c < 0) continue
    const d = far[q] === Infinity ? 0 : far[q]             // a chart that closes in itself has no border
    if (d > depth[c]) { depth[c] = d; middle[c] = q }
  }
  return middle
}

/** The pieces of quads that hang together and that `take` accepts, each as its list of quads. */
export function pieces(f: QuadFacts, take: (q: number) => boolean, together: (q: number, k: number, o: number) => boolean): number[][] {
  const seen = new Uint8Array(f.count), out: number[][] = []
  for (let s = 0; s < f.count; s++) {
    if (seen[s] || !take(s)) continue
    const piece = [s]
    seen[s] = 1
    for (let i = 0; i < piece.length; i++) for (let k = 0; k < 4; k++) {
      const q = piece[i], o = f.beside[q * 4 + k]
      if (o < 0 || seen[o] || !take(o) || !together(q, k, o)) continue
      seen[o] = 1
      piece.push(o)
    }
    out.push(piece)
  }
  return out
}

/** The quad of a piece nearest to its middle. */
function centreOf(f: QuadFacts, piece: number[]): number {
  let x = 0, y = 0, z = 0, w = 0
  for (const q of piece) { const a = f.areas[q]; x += a * f.centres[q * 3]; y += a * f.centres[q * 3 + 1]; z += a * f.centres[q * 3 + 2]; w += a }
  let best = piece[0], least = Infinity
  for (const q of piece) {
    const d = Math.hypot(f.centres[q * 3] - x / w, f.centres[q * 3 + 1] - y / w, f.centres[q * 3 + 2] - z / w)
    if (d < least) { least = d; best = q }
  }
  return best
}

/** Joins charts that can be one: the pair with the longest border first. */
function merge(f: QuadFacts, points: Float32Array, quads: Uint32Array, chart: Int32Array, charts: number): number {
  const parent = Array.from({ length: charts }, (_, c) => c)
  const find = (c: number): number => { while (parent[c] !== c) c = parent[c] = parent[parent[c]]; return c }
  const members: number[][] = Array.from({ length: charts }, () => [])
  for (let q = 0; q < f.count; q++) members[chart[q]].push(q)
  const side = (q: number, k: number): number => {
    const a = quads[q * 4 + k] * 3, b = quads[q * 4 + ((k + 1) & 3)] * 3
    return Math.hypot(points[a] - points[b], points[a + 1] - points[b + 1], points[a + 2] - points[b + 2])
  }
  const fits = (list: number[], cone: number): boolean => {
    let x = 0, y = 0, z = 0
    for (const q of list) { const a = f.areas[q]; x += a * f.normals[q * 3]; y += a * f.normals[q * 3 + 1]; z += a * f.normals[q * 3 + 2] }
    const l = Math.hypot(x, y, z), limit = Math.cos(cone * RAD) * l
    return l > 0 && list.every(q => f.normals[q * 3] * x + f.normals[q * 3 + 1] * y + f.normals[q * 3 + 2] * z >= limit)
  }
  for (;;) {
    // How long the border between every two charts is, and around each chart: also what is hard, which keeps them apart.
    const soft = new Map<number, number>(), around = new Float64Array(charts), touching = new Set<number>()
    for (let q = 0; q < f.count; q++) for (let k = 0; k < 4; k++) {
      const o = f.beside[q * 4 + k], a = find(chart[q]), b = o < 0 ? -1 : find(chart[o])
      if (a === b) continue
      const l = side(q, k), key = Math.min(a, b) * charts + Math.max(a, b)
      around[a] += l
      if (b < 0 || a > b) continue
      if (f.hard[q * 4 + k]) touching.add(key); else soft.set(key, (soft.get(key) ?? 0) + l)
    }
    let joined = 0
    const busy = new Uint8Array(charts)
    const pairs = [...soft].map(([key, l]) => {
      const a = Math.floor(key / charts), b = key % charts, small = Math.min(members[a].length, members[b].length) < CH.SMALL
      return { a, b, small, l, share: l / Math.min(around[a], around[b]), hard: touching.has(key) }
    }).filter(p => p.small || (p.share > 0.22 && !p.hard)).sort((p, q) => Number(q.small) - Number(p.small) || q.share - p.share)
    for (const { a, b, small } of pairs) {
      if (busy[a] || busy[b]) continue
      const list = members[a].length > members[b].length ? members[a].concat(members[b]) : members[b].concat(members[a])
      if (!fits(list, small ? CH.CONE_SMALL : CH.CONE)) continue
      busy[a] = busy[b] = 1
      parent[b] = a
      members[a] = list; members[b] = []
      joined++
    }
    if (joined === 0) break
  }
  const id = new Map<number, number>()
  for (let q = 0; q < f.count; q++) {
    const c = find(chart[q])
    if (!id.has(c)) id.set(c, id.size)
    chart[q] = id.get(c)!
  }
  return id.size
}

/** The chart of every quad. */
export function cutCharts(points: Float32Array, quads: Uint32Array, f: QuadFacts): { chart: Int32Array; charts: number } {
  const soft = (q: number, k: number): boolean => f.hard[q * 4 + k] === 0
  let seeds = pieces(f, () => true, soft).map(piece => centreOf(f, piece))
  let axes: Float64Array<ArrayBufferLike> = new Float64Array(seeds.length * 3)
  seeds.forEach((q, c) => { for (let k = 0; k < 3; k++) axes[c * 3 + k] = f.normals[q * 3 + k] })
  let chart = grow(f, seeds, axes, CH.CONE)
  for (let round = 0; round < CH.ROUNDS; round++) {
    const left = round < CH.ROUNDS - 5 ? pieces(f, q => chart[q] < 0, soft) : []
    axes = axesOf(f, chart, seeds.length)
    seeds = middles(f, chart, seeds.length)
    // A seed that another one was faster at has no chart any more.
    const alive = seeds.map((q, c) => ({ q, c })).filter(s => s.q >= 0)
    const next = new Float64Array((alive.length + left.length) * 3)
    alive.forEach(({ c }, i) => { for (let k = 0; k < 3; k++) next[i * 3 + k] = axes[c * 3 + k] })
    seeds = alive.map(s => s.q)
    for (const piece of left) {
      if (piece.length < 3 && round < 4) continue          // such a scrap often closes by itself as the charts move
      const q = centreOf(f, piece)
      for (let k = 0; k < 3; k++) next[seeds.length * 3 + k] = f.normals[q * 3 + k]
      seeds.push(q)
    }
    axes = next.slice(0, seeds.length * 3)
    // The axis of a chart must not leave its own seed out.
    seeds.forEach((q, c) => { if (dot(f.normals, q, axes, c) < Math.cos(CH.CONE * RAD)) for (let k = 0; k < 3; k++) axes[c * 3 + k] = f.normals[q * 3 + k] })
    chart = grow(f, seeds, axes, CH.CONE)
  }
  let charts = seeds.length
  // What is still left: a chart for every piece that one can hold, the rest quad by quad.
  for (;;) {
    const left = pieces(f, q => chart[q] < 0, soft)
    if (left.length === 0) break
    const from = left.map(piece => centreOf(f, piece)), a = new Float64Array(from.length * 3)
    from.forEach((q, c) => { for (let k = 0; k < 3; k++) a[c * 3 + k] = f.normals[q * 3 + k] })
    const taken = chart.slice(), blocked: QuadFacts = { ...f, beside: f.beside.map((o, h) => o >= 0 && (taken[o] >= 0 || taken[h >> 2] >= 0) ? -1 : o) }
    const more = grow(blocked, from, a, CH.CONE)
    for (let q = 0; q < f.count; q++) if (chart[q] < 0 && more[q] >= 0) chart[q] = charts + more[q]
    charts += from.length
  }
  const id = new Map<number, number>()
  for (let q = 0; q < f.count; q++) { if (!id.has(chart[q])) id.set(chart[q], id.size); chart[q] = id.get(chart[q])! }
  return { chart, charts: merge(f, points, quads, chart, id.size) }
}

/** Cuts one chart in two, from two quads far apart. Each half hangs together. */
export function halve(f: QuadFacts, list: number[]): [number[], number[]] {
  const inside = new Set(list)
  const reach = (from: number[]): { far: Map<number, number>; side: Map<number, number>; last: number } => {
    const far = new Map<number, number>(), side = new Map<number, number>(), done = new Set<number>(), heap = new Heap()
    from.forEach((q, i) => { far.set(q, 0); side.set(q, i); heap.push(0, q) })
    let last = from[0]
    while (heap.size > 0) {
      const q = heap.pop()
      if (done.has(q)) continue
      done.add(q)
      last = q
      for (let k = 0; k < 4; k++) {
        const o = f.beside[q * 4 + k]
        if (o < 0 || !inside.has(o) || done.has(o)) continue
        // Around a bend is further: the cut comes to lie in it.
        const d = far.get(q)! + gap(f, q, o) * (1 + 4 * (1 - dot(f.normals, q, f.normals, o)))
        if (d < (far.get(o) ?? Infinity)) { far.set(o, d); side.set(o, side.get(q)!); heap.push(d, o) }
      }
    }
    return { far, side, last }
  }
  const a = reach([list[0]]).last, b = reach([a]).last
  const { side } = reach([a, b])
  return [list.filter(q => side.get(q) === 0), list.filter(q => side.get(q) !== 0)]
}
