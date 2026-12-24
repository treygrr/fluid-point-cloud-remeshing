// The way of a drawn line along the edges of the quads (docs/DESIGN.md, section 1, item 15): of all the ways over the
// edges near the line the one that stays closest to it and turns least. Where the line goes askew over the rows such a
// way is a stair; there the line itself is kept, so that a seam runs in a smooth line from one row to the next.
import type { Snapshot, Vec3 } from '../../engine/types'

/** A line drawn by hand: places on the model with the normals there. */
export interface Drawn { points: Vec3[]; normals: Vec3[] }

/** Vertices further from the line than this many sides are not looked at. */
const REACH = 1.6
/** What it costs to be a side away from the line, to begin or end a side away from its ends, and to turn by a right
 *  angle, in sides. */
const AWAY = 2.5, END = 5, TURN = 0.7
/** A way that turns by more than this has a step in it there. */
const STEP_COS = Math.cos((35 * Math.PI) / 180)
/** A line whose ends come this near to each other, in sides, is closed, when it is at least so many sides long. */
const CLOSES = 1.3, CLOSED_LEAST = 7
/** Both sides of a thin wall are near a line; only the one that it was drawn on counts. */
const SAME_SIDE = 0.2

const gap = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]

/** The quads as a net of edges, with a grid over their vertices. */
class Net {
  readonly start: Int32Array
  readonly to: Int32Array
  private readonly cell: number
  private readonly cells = new Map<string, number[]>()

  constructor(readonly mesh: Snapshot) {
    const { quads, points } = mesh, n = points.length / 3, seen = new Set<number>()
    const count = new Int32Array(n + 1), pairs: number[] = []
    let sum = 0
    for (let q = 0; q < quads.length; q += 4) {
      for (let k = 0; k < 4; k++) {
        const a = quads[q + k], b = quads[q + ((k + 1) % 4)], key = a < b ? a * n + b : b * n + a
        if (a === b || seen.has(key)) continue
        seen.add(key)
        pairs.push(a, b)
        count[a + 1]++
        count[b + 1]++
        sum += Math.hypot(points[a * 3] - points[b * 3], points[a * 3 + 1] - points[b * 3 + 1], points[a * 3 + 2] - points[b * 3 + 2])
      }
    }
    for (let v = 0; v < n; v++) count[v + 1] += count[v]
    this.start = count
    const at = count.slice(0, n)
    this.to = new Int32Array(pairs.length)
    for (let k = 0; k < pairs.length; k += 2) {
      this.to[at[pairs[k]]++] = pairs[k + 1]
      this.to[at[pairs[k + 1]]++] = pairs[k]
    }
    this.cell = pairs.length ? (sum / (pairs.length / 2)) * 1.5 : 1
    for (let v = 0; v < n; v++) {
      if (count[v] === count[v + 1]) continue                // no quad stands on it
      const key = this.key(this.place(v)), list = this.cells.get(key)
      if (list) list.push(v)
      else this.cells.set(key, [v])
    }
  }

  private key(p: Vec3): string {
    return `${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)},${Math.floor(p[2] / this.cell)}`
  }
  place(v: number): Vec3 {
    const p = this.mesh.points
    return [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]
  }
  faces(v: number, normal: Vec3): boolean {
    const n = this.mesh.normals
    return n[v * 3] * normal[0] + n[v * 3 + 1] * normal[1] + n[v * 3 + 2] * normal[2] > SAME_SIDE
  }
  /** Calls visit for every vertex within `reach` of a place. */
  near(p: Vec3, reach: number, visit: (v: number, d: number) => void): void {
    const r = Math.ceil(reach / this.cell), [x, y, z] = p.map(c => Math.floor(c / this.cell))
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
      for (const v of this.cells.get(`${x + i},${y + j},${z + k}`) ?? []) {
        const d = gap(this.place(v), p)
        if (d <= reach) visit(v, d)
      }
    }
  }
  /** The side of the quads at a place: the mean edge at the vertex nearest to it. */
  side(p: Vec3, normal: Vec3): number {
    for (let reach = this.cell; reach <= this.cell * 8; reach *= 2) {
      let best = -1, least = Infinity
      this.near(p, reach, (v, d) => { if (d < least && this.faces(v, normal)) { least = d; best = v } })
      if (best < 0) continue
      let sum = 0
      for (let k = this.start[best]; k < this.start[best + 1]; k++) sum += gap(this.place(best), this.place(this.to[k]))
      return sum / (this.start[best + 1] - this.start[best])
    }
    return this.cell / 1.5
  }
}
const nets = new WeakMap<Snapshot, Net>()
function netOf(mesh: Snapshot): Net {
  let net = nets.get(mesh)
  if (!net) nets.set(mesh, net = new Net(mesh))
  return net
}

/** The line at places `step` apart, evened out a little: a hand shakes. Its ends stay. */
export function evened({ points, normals }: Drawn, step: number, onModel: (p: Vec3) => Vec3): Drawn {
  if (points.length < 2) return { points, normals }
  const sums = [0]
  for (let k = 1; k < points.length; k++) sums.push(sums[k - 1] + gap(points[k - 1], points[k]))
  const length = sums[sums.length - 1], n = Math.min(4000, Math.max(1, Math.round(length / step)))
  let out: Vec3[] = []
  const ways: Vec3[] = []
  for (let i = 0, k = 0; i <= n; i++) {
    const want = (i / n) * length
    while (k < points.length - 2 && sums[k + 1] < want) k++
    const t = sums[k + 1] > sums[k] ? Math.min(1, (want - sums[k]) / (sums[k + 1] - sums[k])) : 0
    out.push(mix(points[k], points[k + 1], t))
    ways.push(t < 0.5 ? normals[k] : normals[k + 1])
  }
  for (let round = 0; round < 3; round++) {
    out = out.map((p, i) => (i === 0 || i === n ? p : mix(p, mix(out[i - 1], out[i + 1], 0.5), 0.5)))
  }
  return { points: out.map((p, i) => (i === 0 || i === n ? p : onModel(p))), normals: ways }
}

/** The cheapest way over the edges along `line`, as vertices; null when there is none. The line is gone along place by
 *  place, so that it may cross itself or end where it began: a state is a vertex, the one before it, and the place of
 *  the line that it is at. */
function way(net: Net, line: Drawn, sides: number[], from: number, until: number): number[] | null {
  const n = line.points.length
  // The place of the line that a vertex is nearest to, looked for from the place of the vertex before on.
  const placeOn = (p: Vec3, at: number, side: number): { at: number; d: number } => {
    let best = at, d = Infinity
    for (let k = Math.max(0, at - 4); k < Math.min(n, at + 8); k++) {
      const e = gap(line.points[k], p) / side
      if (e < d) { d = e; best = k }
    }
    return { at: best, d }
  }
  interface State { v: number; before: number; at: number; cost: number; parent: State | null }
  const heap: State[] = [], done = new Set<string>()
  const push = (s: State): void => {
    let i = heap.push(s) - 1
    for (; i > 0;) {
      const up = (i - 1) >> 1
      if (heap[up].cost <= s.cost) break
      heap[i] = heap[up]
      i = up
    }
    heap[i] = s
  }
  const pop = (): State => {
    const top = heap[0], s = heap.pop()!
    if (heap.length === 0) return top
    let i = 0
    for (;;) {
      let j = 2 * i + 1
      if (j >= heap.length) break
      if (j + 1 < heap.length && heap[j + 1].cost < heap[j].cost) j++
      if (s.cost <= heap[j].cost) break
      heap[i] = heap[j]
      i = j
    }
    heap[i] = s
    return top
  }
  if (from >= 0) push({ v: from, before: -1, at: 0, cost: 0, parent: null })
  else {
    net.near(line.points[0], sides[0], (v, d) => {
      if (net.faces(v, line.normals[0])) push({ v, before: -1, at: 0, cost: END * (d / sides[0]) ** 2, parent: null })
    })
  }
  const last = line.points[n - 1]
  let end: State | null = null
  while (heap.length) {
    const s = pop()
    if (s.before === -2) { end = s; break }
    const key = `${s.v},${s.before},${s.at >> 2}`
    if (done.has(key)) continue
    done.add(key)
    const p = net.place(s.v), side = sides[s.at], left = gap(p, last) / side
    // The way may end at every vertex near the end of the line, at the cost of what is left of it.
    if (s.at >= n - 3 && (until < 0 ? left <= 1 : s.v === until && s.parent !== null)) {
      push({ ...s, before: -2, cost: s.cost + (until < 0 ? END * left * left : 0) })
    }
    for (let k = net.start[s.v]; k < net.start[s.v + 1]; k++) {
      const to = net.to[k]
      if (to === s.before) continue
      const q = net.place(to), next = placeOn(q, s.at, side)
      if (next.d > REACH || !net.faces(to, line.normals[next.at])) continue
      const length = gap(p, q), middle = placeOn(mix(p, q, 0.5), s.at, side)
      let turn = 0
      if (s.before >= 0) {
        const b = net.place(s.before), one = gap(b, p)
        const cos = ((p[0] - b[0]) * (q[0] - p[0]) + (p[1] - b[1]) * (q[1] - p[1]) + (p[2] - b[2]) * (q[2] - p[2])) / (one * length || 1)
        turn = TURN * (1 - cos)
      }
      const cost = s.cost + (length / side) * (1 + AWAY * (middle.d ** 2 + next.d ** 2) / 2) + turn
      push({ v: to, before: s.v, at: next.at, cost, parent: s })
    }
  }
  if (!end) return null
  const out: number[] = []
  for (let s: State | null = end.before === -2 ? end : null; s; s = s.parent) out.push(s.v)
  return out.reverse()
}

export interface Snapped { points: Vec3[]; closed: boolean }

/** The line along the edges of the quads. Without quads near it, or for a line shorter than one of them, the drawn line
 *  itself, evened out. `scale` is the size of the model. */
export function snapped(drawn: Drawn, mesh: Snapshot | null, scale: number, onModel: (p: Vec3) => Vec3): Snapped {
  if (drawn.points.length < 2) return { points: drawn.points, closed: false }
  const net = mesh && mesh.quads.length > 0 ? netOf(mesh) : null
  const side = net ? net.side(drawn.points[0], drawn.normals[0]) : scale * 0.01
  const line = evened(drawn, side / 2, onModel), n = line.points.length
  let length = 0
  for (let k = 1; k < n; k++) length += gap(line.points[k - 1], line.points[k])
  const closed = length > CLOSED_LEAST * side && gap(line.points[0], line.points[n - 1]) < CLOSES * side
  const plain = (): Snapped => ({ points: closed ? line.points.slice(0, -1) : line.points, closed })
  if (!net) return plain()
  const sides = line.points.map((p, k) => (k % 4 === 0 ? net.side(p, line.normals[k]) : 0))
  for (let k = 0; k < n; k++) if (sides[k] === 0) sides[k] = sides[k - (k % 4)]
  let found = way(net, line, sides, -1, -1)
  if (closed && found) {
    // Around, and back to the vertex that it starts at.
    const round: Drawn = { points: [...line.points, line.points[0]], normals: [...line.normals, line.normals[0]] }
    found = way(net, round, [...sides, sides[0]], found[0], found[0])
    if (found) found.pop()
  }
  if (!found || found.length < 2) return plain()
  const places = found.map(v => net.place(v)), m = places.length
  // The steps of a stair, and the vertices next to them, go back to the line that was drawn.
  const step = places.map((p, i) => {
    if (!closed && (i === 0 || i === m - 1)) return false
    const a = places[(i + m - 1) % m], b = places[(i + 1) % m], one = gap(a, p), two = gap(p, b)
    return (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]) + (p[2] - a[2]) * (b[2] - p[2]) < STEP_COS * one * two
  })
  let from = 0
  const points = places.map((p, i) => {
    let best = from, least = Infinity
    for (let k = Math.max(0, from - 4); k < Math.min(n, from + 12); k++) {
      const d = gap(line.points[k], p)
      if (d < least) { least = d; best = k }
    }
    from = best
    if (!closed && (i === 0 || i === m - 1)) return p
    return step[i] || step[(i + 1) % m] || step[(i + m - 1) % m] ? line.points[best] : p
  })
  // Two steps that went to the same place of the line are one.
  const out = points.filter((p, i) => i === 0 || gap(p, points[i - 1]) > 0.2 * side)
  return out.length < 2 ? plain() : { points: out, closed: closed && out.length > 2 }
}
