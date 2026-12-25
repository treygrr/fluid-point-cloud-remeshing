// The places of the plan (docs/DESIGN.md, section 2.2): one for every unit square of the lattice, with what lies on
// each of its four sides.
//
// From the middle of a square the way to the middle of the next one is a straight line of the lattice, one long. It is
// followed over the triangles of the plan mesh, across the cut where it has to be, so what is on a side is known for
// certain, and is not looked for by how near it lies. Where the grid turns a triangle over, the line goes back and
// then on again, as it does on the surface.
import { next3, prev3, type PlanMesh } from './planfield'
import type { PlanGrid } from './plangrid'

export interface Places {
  count: number
  positions: Float64Array       // xyz of the middle, on the plan mesh
  normals: Float64Array         // xyz, of its triangle
  axes: Float64Array            // xyz, the way that u rises
  sizes: Float64Array           // the side that a square was asked to have there
  /** Four per place: the place on that side, -1 where there is none, -2 where the model ends. */
  link: Int32Array
  /** Four per place: which side of that place this one is on. */
  back: Uint8Array
  /** Four per place: 1 where a hard line of the model, or its end, lies between it and what is on that side. */
  hard: Uint8Array
  /** Four per place, the corners of its square: the corner between side k and side k + 1. Squares that meet in a
   *  corner of the lattice share a knot. */
  knot: Int32Array
  knots: number
  knotAt: Float64Array          // xyz per knot, on the plan mesh
  onLine: Uint8Array            // per knot: 1 = it lies on a hard line of the model or at its end
  /** Sides whose place did not have this one on its side in turn: the grid is turned over near there. */
  torn: number
}

const NEAR = 1e-7
const DU = [1, 0, -1, 0], DV = [0, 1, 0, -1]
const CU = [0.5, -0.5, -0.5, 0.5], CV = [0.5, 0.5, -0.5, -0.5]

/** `lines`: per corner of the plan mesh, 1 if the edge that it faces is a hard line of the model. */
export function placesOf(m: PlanMesh, grid: PlanGrid, lines: Uint8Array | null = null): Places {
  const { T, tv, op, pos, normal } = m, { uv, spin, step, side } = grid
  // ---- The middles that lie in each triangle. One that lies on an edge is found in both triangles, and is one place.
  const inside: { place: number; x: number; y: number; turn: number }[][] = new Array(T)
  const px: number[] = [], nx: number[] = [], ax: number[] = [], sz: number[] = [], at: number[] = [], lx: number[] = []
  const onLine: number[] = [], shared = new Map<string, number[]>(), cell = 1e-3 * m.edge
  const du = new Float64Array(3), dv = new Float64Array(3)
  /** The way u and v rise in triangle t. False if the triangle is turned over or has no size. */
  const axesOf = (t: number): boolean => {
    const o = t * 6, a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3
    const u1 = uv[o + 2] - uv[o], v1 = uv[o + 3] - uv[o + 1], u2 = uv[o + 4] - uv[o], v2 = uv[o + 5] - uv[o + 1], d = u1 * v2 - u2 * v1
    if (!(d > 1e-12)) return false
    for (let k = 0; k < 3; k++) {
      const e = pos[b + k] - pos[a + k], f = pos[c + k] - pos[a + k]
      du[k] = (v2 * e - v1 * f) / d; dv[k] = (u1 * f - u2 * e) / d
    }
    return true
  }
  for (let t = 0; t < T; t++) {
    if (!axesOf(t)) continue
    const o = t * 6, u0 = uv[o], v0 = uv[o + 1], u1 = uv[o + 2], v1 = uv[o + 3], u2 = uv[o + 4], v2 = uv[o + 5]
    const d = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)
    const lo = Math.ceil(Math.min(u0, u1, u2) - 0.5 - NEAR), hi = Math.floor(Math.max(u0, u1, u2) - 0.5 + NEAR)
    const from = Math.ceil(Math.min(v0, v1, v2) - 0.5 - NEAR), to = Math.floor(Math.max(v0, v1, v2) - 0.5 + NEAR)
    for (let i = lo; i <= hi; i++) for (let j = from; j <= to; j++) {
      const x = i + 0.5, y = j + 0.5
      const w1 = ((x - u0) * (v2 - v0) - (u2 - u0) * (y - v0)) / d, w2 = ((u1 - u0) * (y - v0) - (x - u0) * (v1 - v0)) / d, w0 = 1 - w1 - w2
      const least = Math.min(w0, w1, w2)
      if (least < -NEAR) continue
      const a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3
      const X = w0 * pos[a] + w1 * pos[b] + w2 * pos[c], Y = w0 * pos[a + 1] + w1 * pos[b + 1] + w2 * pos[c + 1], Z = w0 * pos[a + 2] + w1 * pos[b + 2] + w2 * pos[c + 2]
      let place = -1, turn = 0
      if (least < 1e-6) {
        const ix = Math.round(X / cell), iy = Math.round(Y / cell), iz = Math.round(Z / cell)
        for (let p = -1; p <= 1 && place < 0; p++) for (let q = -1; q <= 1 && place < 0; q++) for (let r = -1; r <= 1 && place < 0; r++) {
          for (const k of shared.get(`${ix + p},${iy + q},${iz + r}`) ?? []) {
            if (Math.hypot(px[k * 3] - X, px[k * 3 + 1] - Y, px[k * 3 + 2] - Z) > cell) continue
            place = k
            // How many quarter turns the numbers of this triangle are from those of the one it was found in first.
            const l = Math.hypot(du[0], du[1], du[2]), along = (ax[k * 3] * du[0] + ax[k * 3 + 1] * du[1] + ax[k * 3 + 2] * du[2]) / l
            const e = Math.hypot(dv[0], dv[1], dv[2]), over = (ax[k * 3] * dv[0] + ax[k * 3 + 1] * dv[1] + ax[k * 3 + 2] * dv[2]) / e
            // Its u rises along this one's u: 0; along v: 1 ...
            turn = Math.abs(along) >= Math.abs(over) ? (along >= 0 ? 0 : 2) : (over >= 0 ? 1 : 3)
            break
          }
        }
        if (place < 0) { const key = `${ix},${iy},${iz}`, l = shared.get(key); if (l) l.push(sz.length); else shared.set(key, [sz.length]) }
      }
      if (place < 0) {
        place = sz.length
        const l = Math.hypot(du[0], du[1], du[2]) || 1
        px.push(X, Y, Z); nx.push(normal[t * 3], normal[t * 3 + 1], normal[t * 3 + 2]); ax.push(du[0] / l, du[1] / l, du[2] / l)
        sz.push(side[t]); at.push(t); lx.push(x, y)
      }
      (inside[t] ??= []).push({ place, x, y, turn })
    }
  }

  // ---- What is on the sides.
  const count = sz.length, link = new Int32Array(count * 4).fill(-1), back = new Uint8Array(count * 4)
  const found = new Int32Array(count * 4).fill(-1), side0 = new Uint8Array(count * 4), hard = new Uint8Array(count * 4)
  // Where a walk ended: the triangle, the place on it, and how the numbers there are turned against those it began in.
  let endT = -1, endX = 0, endY = 0, endTurn = 0, crossed = false
  /** Follows the line from the middle of place i to (dx, dy) from it. 1: it got there; -2: the model ends before, and the
   *  end of the walk is there; -1: lost.
   *  With `middle` it ends at the middle of a place, and otherwise where the lattice point lies in a triangle. */
  const walk = (i: number, dx: number, dy: number, middle: boolean): number => {
    let t = at[i], x = lx[i * 2], y = lx[i * 2 + 1], qx = x + dx, qy = y + dy, turned = 0, from = -1
    crossed = false
    for (let guard = 0; guard < 4000; guard++) {
      const o = t * 6
      let there = false
      if (middle) there = inside[t] !== undefined && inside[t].some(p => Math.abs(p.x - qx) < 1e-5 && Math.abs(p.y - qy) < 1e-5)
      else {
        const u0 = uv[o], v0 = uv[o + 1], u1 = uv[o + 2] - u0, v1 = uv[o + 3] - v0, u2 = uv[o + 4] - u0, v2 = uv[o + 5] - v0, d = u1 * v2 - u2 * v1
        if (d > 1e-12) {
          const w1 = ((qx - u0) * v2 - u2 * (qy - v0)) / d, w2 = (u1 * (qy - v0) - (qx - u0) * v1) / d
          there = w1 > -1e-6 && w2 > -1e-6 && w1 + w2 < 1 + 1e-6
        }
      }
      if (there) { endT = t; endX = qx; endY = qy; endTurn = turned; return 1 }
      // Where the line leaves the triangle.
      let out = -1
      const h = (c: number): number => (qx - x) * (uv[c * 2 + 1] - y) - (qy - y) * (uv[c * 2] - x)
      if (from < 0) {
        for (let k = 0; k < 3 && out < 0; k++) if (h(t * 3 + ((k + 1) % 3)) <= 0 && h(t * 3 + ((k + 2) % 3)) > 0) out = t * 3 + k
      } else {
        const a = next3(from), b = prev3(from)
        out = (h(from) > 0) === (h(a) > 0) ? a : b
      }
      if (out < 0) return -1
      if (lines && lines[out]) crossed = true
      const beyond = op[out]
      if (beyond < 0) {
        // Where on that edge.
        const a = next3(out), b = prev3(out), ha = h(a), hb = h(b), f = ha === hb ? 0.5 : Math.min(1, Math.max(0, ha / (ha - hb)))
        endT = t; endX = uv[a * 2] + f * (uv[b * 2] - uv[a * 2]); endY = uv[a * 2 + 1] + f * (uv[b * 2 + 1] - uv[a * 2 + 1])
        return -2
      }
      // beyond = turned(here - step, -spin)
      const k = (4 - spin[out]) & 3, sx = step[out * 2], sy = step[out * 2 + 1]
      const turn = (a: number, b: number): [number, number] => k === 0 ? [a, b] : k === 1 ? [-b, a] : k === 2 ? [-a, -b] : [b, -a]
      ;[x, y] = turn(x - sx, y - sy); [qx, qy] = turn(qx - sx, qy - sy)
      turned = (turned + spin[out]) & 3
      from = beyond
      t = (beyond / 3) | 0
    }
    return -1
  }
  for (let i = 0; i < count; i++) for (let s = 0; s < 4; s++) {
    const end = walk(i, DU[s], DV[s], true)
    if (crossed || end === -2) hard[i * 4 + s] = 1
    if (end < 0) { found[i * 4 + s] = end; continue }
    const there = inside[endT].find(p => Math.abs(p.x - endX) < 1e-5 && Math.abs(p.y - endY) < 1e-5)!
    found[i * 4 + s] = there.place
    // In the numbers of that triangle the way goes to side s - turned; the side it comes in by is the one opposite.
    side0[i * 4 + s] = (((s - endTurn + 2 - there.turn) % 4) + 8) % 4
  }
  let torn = 0
  for (let a = 0; a < count * 4; a++) {
    const j = found[a]
    if (j === -2) { link[a] = -2; continue }
    if (j >= 0 && found[j * 4 + side0[a]] === a >> 2 && side0[j * 4 + side0[a]] === (a & 3)) { link[a] = j; back[a] = side0[a] } else torn++
  }

  // ---- The knots: the squares around a corner share one. Around it from square to square, across the side that the
  // corner begins, until the first one comes again or nothing is on a side; then the other way around.
  const knot = new Int32Array(count * 4).fill(-1), knotAt: number[] = []
  let knots = 0
  for (let first = 0; first < count * 4; first++) {
    if (knot[first] >= 0) continue
    let b = first >> 2, c = first & 3, closed = false, sum = [0, 0, 0], n = 0, rim = false
    const last = [0, 0, 0]           // a corner on the end of the model may lie a hair beyond it: then where the model ends
    let ends = 0
    const give = (): void => {
      knot[b * 4 + c] = knots
      if (hard[b * 4 + c] || hard[b * 4 + ((c + 1) & 3)]) rim = true
      const got = walk(b, CU[c], CV[c], false)
      if (got !== -1) {
        const o = endT * 6, u0 = uv[o], v0 = uv[o + 1], u1 = uv[o + 2] - u0, v1 = uv[o + 3] - v0, u2 = uv[o + 4] - u0, v2 = uv[o + 5] - v0, d = u1 * v2 - u2 * v1
        const w1 = ((endX - u0) * v2 - u2 * (endY - v0)) / d, w2 = (u1 * (endY - v0) - (endX - u0) * v1) / d, w0 = 1 - w1 - w2
        const to = got === 1 ? sum : last
        for (let k = 0; k < 3; k++) to[k] += w0 * pos[tv[endT * 3] * 3 + k] + w1 * pos[tv[endT * 3 + 1] * 3 + k] + w2 * pos[tv[endT * 3 + 2] * 3 + k]
        if (got === 1) n++
        else ends++
      }
    }
    for (;;) {
      give()
      const j = link[b * 4 + c]
      if (j < 0) break
      c = (back[b * 4 + c] + 3) & 3; b = j
      if (b * 4 + c === first) { closed = true; break }
      if (knot[b * 4 + c] >= 0) break
    }
    if (!closed) {
      b = first >> 2; c = first & 3
      for (;;) {
        const s = (c + 1) & 3, j = link[b * 4 + s]
        if (j < 0) break
        c = back[b * 4 + s]; b = j
        if (knot[b * 4 + c] >= 0) break
        give()
      }
    }
    if (n === 0 && ends > 0) { sum = last; n = ends }
    if (n === 0) { sum = [px[(first >> 2) * 3], px[(first >> 2) * 3 + 1], px[(first >> 2) * 3 + 2]]; n = 1 }
    knotAt.push(sum[0] / n, sum[1] / n, sum[2] / n)
    onLine.push(rim ? 1 : 0)
    knots++
  }
  return {
    count, positions: Float64Array.from(px), normals: Float64Array.from(nx), axes: Float64Array.from(ax),
    sizes: Float64Array.from(sz), link, back, hard, knot, knots, knotAt: Float64Array.from(knotAt), onLine: Uint8Array.from(onLine), torn,
  }
}

/** Two flaws that a lattice can have where two turns lie close together, taken out on the spot. A square that closes on
 *  itself, two of its sides being one, goes, and the squares on its other two sides are put together. Two squares with
 *  two sides in common, around a corner that nothing else is at, become one square. */
export function tidy(places: Places): Places {
  const { count, link, back, hard, knot, onLine } = places, gone = new Uint8Array(count)
  const tie = (a: number, b: number): void => {
    link[a] = b >> 2; back[a] = b & 3; link[b] = a >> 2; back[b] = a & 3
    hard[a] = hard[b] = hard[a] | hard[b]
  }
  const other = (a: number): number => (link[a] >= 0 ? link[a] * 4 + back[a] : -1)
  let left = 0
  for (let again = true; again;) {
    again = false
    for (let q = 0; q < count; q++) for (let k = 0; k < 4 && !gone[q]; k++) {
      const a = q * 4 + k, b = q * 4 + ((k + 1) & 3), c = q * 4 + ((k + 2) & 3), d = q * 4 + ((k + 3) & 3)
      if (other(a) === b) {
        const x = other(c), y = other(d)
        if (x < 0 || y < 0 || x === d) continue
        tie(x, y)
        gone[q] = 1; again = true
        continue
      }
      const r = link[a]
      if (r < 0 || r === q || onLine[knot[a]]) continue
      const t = back[a]
      if (other(b) !== r * 4 + ((t + 3) & 3)) continue
      const e = r * 4 + ((t + 1) & 3), f = r * 4 + ((t + 2) & 3), x = other(e), y = other(f)
      if (x < 0 || y < 0 || x >> 2 === q || y >> 2 === q || x >> 2 === r) continue
      hard[a] = hard[e]; hard[b] = hard[f]
      tie(a, x); tie(b, y)
      knot[a] = knot[e]
      for (let i = 0; i < 3; i++) places.positions[q * 3 + i] = (places.positions[q * 3 + i] + places.positions[r * 3 + i]) / 2
      gone[r] = 1; again = true
    }
  }
  // Without what went.
  const to = new Int32Array(count).fill(-1), use = new Int32Array(places.knots).fill(-1)
  for (let q = 0; q < count; q++) if (!gone[q]) to[q] = left++
  if (left === count) return places
  let knots = 0
  const keep = <A extends Float64Array | Int32Array | Uint8Array>(from: A, wide: number): A => {
    const out = new (from.constructor as new (n: number) => A)(left * wide)
    for (let q = 0; q < count; q++) if (to[q] >= 0) for (let i = 0; i < wide; i++) out[to[q] * wide + i] = from[q * wide + i]
    return out
  }
  const links = keep(link, 4), ties = keep(knot, 4), knotAt: number[] = [], lined: number[] = []
  for (let a = 0; a < left * 4; a++) {
    if (links[a] >= 0) links[a] = to[links[a]]
    const k = ties[a]
    if (use[k] < 0) { use[k] = knots++; knotAt.push(places.knotAt[k * 3], places.knotAt[k * 3 + 1], places.knotAt[k * 3 + 2]); lined.push(onLine[k]) }
    ties[a] = use[k]
  }
  return {
    count: left, positions: keep(places.positions, 3), normals: keep(places.normals, 3), axes: keep(places.axes, 3), sizes: keep(places.sizes, 1),
    link: links, back: keep(back, 4), hard: keep(hard, 4), knot: ties, knots, knotAt: Float64Array.from(knotAt), onLine: Uint8Array.from(lined), torn: places.torn,
  }
}

/** How many squares do not close with those around them: one with something missing on a side, one with a corner twice,
 *  and one with a side that another square has too, the same way round. Without any the squares are a sound surface. */
export function flawsOf(count: number, link: ArrayLike<number>, knot: ArrayLike<number>, knots: number): number {
  const sides = new Set<number>()
  let flaws = 0
  for (let i = 0; i < count; i++) {
    const o = i * 4
    let sound = true
    for (let s = 0; s < 4; s++) {
      const a = knot[o + ((s + 3) & 3)], b = knot[o + s], key = a * knots + b
      if (link[o + s] === -1 || a === b || a === knot[o + ((s + 1) & 3)] || sides.has(key)) sound = false
      sides.add(key)
    }
    if (!sound) flaws++
  }
  return flaws
}

/** How many corners have more than five squares around them, or on the end of the model more than three: there the squares
 *  are drawn out to spikes. */
export function pinchedOf({ count, knot, knots, link }: Places): number {
  const around = new Uint16Array(knots), rim = new Uint8Array(knots)
  for (let a = 0; a < count * 4; a++) {
    around[knot[a]]++
    if (link[a] === -2) rim[knot[a]] = rim[knot[(a & ~3) + ((a + 3) & 3)]] = 1
  }
  let pinched = 0
  for (let k = 0; k < knots; k++) if (around[k] > (rim[k] ? 3 : 5)) pinched++
  return pinched
}
