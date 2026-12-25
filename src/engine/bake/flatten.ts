// Lays one chart flat. It is projected along its axis first. Where that turns a triangle over, its border is laid on
// a circle instead, and every vertex inside in the middle of its neighbours, which never does (Tutte 1963). Then it is
// relaxed until its triangles are as near as they can be to the size and shape that they have on the model: "as rigid as possible" (Liu
// et al. 2008). Every triangle asks for the best turn of its true shape, and the vertices settle between what they
// are asked for.

export const FL = {
  ROUNDS: 24,
  /** A triangle stretched or squeezed more than this makes the chart too bent, when more than WORST of its area is. */
  STRETCH: 1.9,
  WORST: 0.03,
  /** And no triangle at all may be stretched or squeezed more than this. */
  MOST: 8,
}

export interface Flat {
  /** Two per vertex of the chart, in model units. */
  uv: Float64Array
  /** No triangle is turned over, the chart does not lie over itself, and it is not stretched too much. */
  sound: boolean
  /** The triangles that already the projection turned over: they face too far away from the axis. */
  turned: number[]
}

/** Lays the triangles flat: `corners` three vertices per triangle, `points` xyz per vertex. */
export function flatten(points: Float64Array, corners: Int32Array, axis: ArrayLike<number>): Flat {
  const n = points.length / 3, triangles = corners.length / 3
  // Two directions across the axis.
  const [ax, ay, az] = [axis[0], axis[1], axis[2]], s = az < 0 ? -1 : 1, t = -1 / (s + az), xy = ax * ay * t
  const e1 = [1 + s * ax * ax * t, s * xy, -s * ax], e2 = [xy, s + ay * ay * t, -ay]
  const uv = new Float64Array(n * 2)
  for (let v = 0; v < n; v++) {
    uv[v * 2] = points[v * 3] * e1[0] + points[v * 3 + 1] * e1[1] + points[v * 3 + 2] * e1[2]
    uv[v * 2 + 1] = points[v * 3] * e2[0] + points[v * 3 + 1] * e2[1] + points[v * 3 + 2] * e2[2]
  }
  // The true shape of every triangle, flat: its first corner at 0, the second on the x axis.
  const shape = new Float64Array(triangles * 3), weight = new Float64Array(corners.length)
  const turned: number[] = []
  for (let i = 0; i < triangles; i++) {
    const [a, b, c] = [corners[i * 3] * 3, corners[i * 3 + 1] * 3, corners[i * 3 + 2] * 3]
    const ux = points[b] - points[a], uy = points[b + 1] - points[a + 1], uz = points[b + 2] - points[a + 2]
    const vx = points[c] - points[a], vy = points[c + 1] - points[a + 1], vz = points[c + 2] - points[a + 2]
    const l = Math.hypot(ux, uy, uz) || 1e-12, x = (ux * vx + uy * vy + uz * vz) / l
    const y = Math.max(Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / l, l * 1e-4)
    shape[i * 3] = l; shape[i * 3 + 1] = x; shape[i * 3 + 2] = y
    // Half the cotangent of the angle across from every side; never so little that a side goes slack.
    const cot = (px: number, py: number, qx: number, qy: number): number =>
      Math.min(20, Math.max(0.05, (px * qx + py * qy) / Math.max(1e-12, Math.abs(px * qy - py * qx)))) / 2
    weight[i * 3] = cot(-x, -y, l - x, -y); weight[i * 3 + 1] = cot(l, 0, x, y); weight[i * 3 + 2] = cot(-l, 0, x - l, y)
    if (areaOf(uv, corners, i) <= 0) turned.push(i)
  }
  if (turned.length > 0 && !circle(uv, points, corners)) return { uv, sound: false, turned }

  // The rows of the matrix: the neighbours of every vertex.
  const start = new Int32Array(n + 1)
  for (let h = 0; h < corners.length; h++) { start[corners[h] + 1]++; start[corners[h % 3 === 2 ? h - 2 : h + 1] + 1]++ }
  for (let v = 0; v < n; v++) start[v + 1] += start[v]
  const at = start.slice(), column = new Int32Array(start[n]), value = new Float64Array(start[n]), diagonal = new Float64Array(n)
  for (let h = 0; h < corners.length; h++) {
    const a = corners[h], b = corners[h % 3 === 2 ? h - 2 : h + 1], w = weight[h]
    column[at[a]] = b; value[at[a]++] = w
    column[at[b]] = a; value[at[b]++] = w
    diagonal[a] += w; diagonal[b] += w
  }
  const wanted = new Float64Array(n * 2), rest = new Float64Array(n * 2), way = new Float64Array(n * 2), pull = new Float64Array(n * 2)
  const kept = uv.slice()
  const folded = (): boolean => {
    for (let i = 0; i < triangles; i++) if (!(areaOf(uv, corners, i) > 0)) return true
    return false
  }
  for (let round = 0; round < FL.ROUNDS; round++) {
    wanted.fill(0)
    for (let i = 0; i < triangles; i++) {
      const l = shape[i * 3], x = shape[i * 3 + 1], y = shape[i * 3 + 2]
      const sx = [l, x - l, -x], sy = [0, y, -y]
      let c = 0, d = 0
      for (let k = 0; k < 3; k++) {
        const a = corners[i * 3 + k] * 2, b = corners[i * 3 + ((k + 1) % 3)] * 2, w = weight[i * 3 + k]
        const px = uv[b] - uv[a], py = uv[b + 1] - uv[a + 1]
        c += w * (px * sx[k] + py * sy[k]); d += w * (py * sx[k] - px * sy[k])
      }
      const m = Math.hypot(c, d) || 1
      c /= m; d /= m
      for (let k = 0; k < 3; k++) {
        const a = corners[i * 3 + k] * 2, b = corners[i * 3 + ((k + 1) % 3)] * 2, w = weight[i * 3 + k]
        const px = w * (c * sx[k] - d * sy[k]), py = w * (d * sx[k] + c * sy[k])
        wanted[b] += px; wanted[b + 1] += py; wanted[a] -= px; wanted[a + 1] -= py
      }
    }
    kept.set(uv)
    solve(n, start, column, value, diagonal, wanted, uv, rest, way, pull, 60)
    // Should the whole way turn a triangle over, only a part of it is gone.
    let part = 1
    while (part > 0.02 && folded()) {
      part /= 2
      for (let k = 0; k < n * 2; k++) uv[k] = kept[k] + (uv[k] - kept[k]) / 2
    }
    if (part <= 0.02) { uv.set(kept); break }
  }
  // How much every triangle is stretched: the two singular values of the map from its true shape.
  let bad = 0, all = 0, crushed = false
  for (let i = 0; i < triangles; i++) {
    const l = shape[i * 3], x = shape[i * 3 + 1], y = shape[i * 3 + 2], a = corners[i * 3] * 2, b = corners[i * 3 + 1] * 2, c = corners[i * 3 + 2] * 2
    const m0 = (uv[b] - uv[a]) / l, m1 = (uv[b + 1] - uv[a + 1]) / l
    const m2 = (uv[c] - uv[a] - m0 * x) / y, m3 = (uv[c + 1] - uv[a + 1] - m1 * x) / y
    const e = Math.hypot((m0 + m3) / 2, (m1 - m2) / 2), g = Math.hypot((m0 - m3) / 2, (m1 + m2) / 2), area = l * y
    all += area
    if (e + g > FL.STRETCH || e - g < 1 / FL.STRETCH) bad += area
    if (e + g > FL.MOST || e - g < 1 / FL.MOST) crushed = true
  }
  return { uv, sound: !crushed && bad <= FL.WORST * all && !crossesItself(uv, corners), turned }
}

export const areaOf = (uv: Float64Array, corners: Int32Array, i: number): number => {
  const a = corners[i * 3] * 2, b = corners[i * 3 + 1] * 2, c = corners[i * 3 + 2] * 2
  return (uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[b + 1] - uv[a + 1]) * (uv[c] - uv[a])
}

/** Conjugate gradients from where `u` is, for both coordinates at once. */
function solve(
  n: number, start: Int32Array, column: Int32Array, value: Float64Array, diagonal: Float64Array,
  b: Float64Array, u: Float64Array, r: Float64Array, p: Float64Array, q: Float64Array, most: number,
): void {
  const apply = (x: Float64Array, out: Float64Array): void => {
    for (let v = 0; v < n; v++) {
      let sx = diagonal[v] * x[v * 2], sy = diagonal[v] * x[v * 2 + 1]
      for (let i = start[v]; i < start[v + 1]; i++) { const o = column[i] * 2; sx -= value[i] * x[o]; sy -= value[i] * x[o + 1] }
      out[v * 2] = sx; out[v * 2 + 1] = sy
    }
  }
  apply(u, r)
  let before = 0, size = 0
  for (let v = 0; v < n; v++) for (let k = v * 2; k < v * 2 + 2; k++) {
    r[k] = b[k] - r[k]
    p[k] = r[k] / diagonal[v]
    before += r[k] * p[k]
    size += b[k] * b[k] / diagonal[v]
  }
  for (let step = 0; step < most && before > 1e-12 * size; step++) {
    apply(p, q)
    let pq = 0
    for (let k = 0; k < n * 2; k++) pq += p[k] * q[k]
    if (!(pq > 0)) break
    const a = before / pq
    let now = 0
    for (let v = 0; v < n; v++) for (let k = v * 2; k < v * 2 + 2; k++) {
      u[k] += a * p[k]; r[k] -= a * q[k]
      now += r[k] * r[k] / diagonal[v]
    }
    const beta = now / before
    before = now
    for (let v = 0; v < n; v++) for (let k = v * 2; k < v * 2 + 2; k++) p[k] = r[k] / diagonal[v] + beta * p[k]
  }
}

/** The sides of the border of the chart: from where to where, with the chart on the left. */
function borderOf(corners: Int32Array, n: number): [number, number][] {
  const open = new Map<number, [number, number]>()
  for (let h = 0; h < corners.length; h++) {
    const a = corners[h], b = corners[h % 3 === 2 ? h - 2 : h + 1], back = b * n + a
    if (open.has(back)) open.delete(back); else open.set(a * n + b, [a, b])
  }
  return [...open.values()]
}

/** Lays the border on a circle and the rest inside. Only for a chart in one piece with one border and no hole: false,
 *  and nothing is changed, for any other. */
function circle(uv: Float64Array, points: Float64Array, corners: Int32Array): boolean {
  const n = uv.length / 2, border = borderOf(corners, n), next = new Map(border)
  if (border.length < 3 || next.size !== border.length) return false
  const loop = [border[0][0]]
  for (let v = next.get(loop[0])!; v !== loop[0]; v = next.get(v)!) { if (v === undefined || loop.length > border.length) return false; loop.push(v) }
  // Vertices less edges and plus triangles is 1 for such a piece.
  if (loop.length !== border.length || n - (corners.length + border.length) / 2 + corners.length / 3 !== 1) return false
  const long = loop.map((v, i) => { const o = loop[(i + 1) % loop.length]; return Math.hypot(points[v * 3] - points[o * 3], points[v * 3 + 1] - points[o * 3 + 1], points[v * 3 + 2] - points[o * 3 + 2]) || 1e-9 })
  const around = long.reduce((a, b) => a + b, 0), radius = around / (2 * Math.PI), fixed = new Uint8Array(n)
  uv.fill(0)
  let at = 0
  loop.forEach((v, i) => {
    const angle = (2 * Math.PI * at) / around
    uv[v * 2] = radius * Math.cos(angle); uv[v * 2 + 1] = radius * Math.sin(angle)
    fixed[v] = 1
    at += long[i]
  })
  const sum = new Float64Array(n * 2), many = new Float64Array(n)
  for (let step = 0; step < 4000; step++) {
    sum.fill(0); many.fill(0)
    for (let h = 0; h < corners.length; h++) {
      const a = corners[h], b = corners[h % 3 === 2 ? h - 2 : h + 1]
      sum[a * 2] += uv[b * 2]; sum[a * 2 + 1] += uv[b * 2 + 1]; many[a]++
      sum[b * 2] += uv[a * 2]; sum[b * 2 + 1] += uv[a * 2 + 1]; many[b]++
    }
    let most = 0
    for (let v = 0; v < n; v++) {
      if (fixed[v]) continue
      const x = sum[v * 2] / many[v], y = sum[v * 2 + 1] / many[v]
      most = Math.max(most, Math.abs(x - uv[v * 2]), Math.abs(y - uv[v * 2 + 1]))
      uv[v * 2] = x; uv[v * 2 + 1] = y
    }
    if (most < 1e-6 * radius) break
  }
  for (let i = 0; i < corners.length / 3; i++) if (!(areaOf(uv, corners, i) > 0)) return false
  return true
}

/** Whether two sides of the border of the chart cross. With no triangle turned over, it lies over itself only then. */
function crossesItself(uv: Float64Array, corners: Int32Array): boolean {
  const sides = borderOf(corners, uv.length / 2)
  let length = 0, left = Infinity, low = Infinity
  for (const [a, b] of sides) {
    length += Math.hypot(uv[b * 2] - uv[a * 2], uv[b * 2 + 1] - uv[a * 2 + 1])
    left = Math.min(left, uv[a * 2]); low = Math.min(low, uv[a * 2 + 1])
  }
  const cell = Math.max(1e-30, (1.5 * length) / Math.max(1, sides.length)), cells = new Map<number, number[]>()
  for (let i = 0; i < sides.length; i++) {
    const [a, b] = sides[i], ax = uv[a * 2], ay = uv[a * 2 + 1], bx = uv[b * 2], by = uv[b * 2 + 1]
    const x0 = Math.floor((Math.min(ax, bx) - left) / cell), x1 = Math.floor((Math.max(ax, bx) - left) / cell)
    const y0 = Math.floor((Math.min(ay, by) - low) / cell), y1 = Math.floor((Math.max(ay, by) - low) / cell)
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const key = y * 1048576 + x, here = cells.get(key)
      if (!here) { cells.set(key, [i]); continue }
      for (const o of here) {
        const [c, d] = sides[o]
        if (c === a || c === b || d === a || d === b) continue
        const cx = uv[c * 2], cy = uv[c * 2 + 1], dx = uv[d * 2], dy = uv[d * 2 + 1]
        const s1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), s2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax)
        const s3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), s4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx)
        // Sides in one line, or that only touch, do not cross.
        if (s1 * s2 < 0 && s3 * s4 < 0) return true
      }
      here.push(i)
    }
  }
  return false
}
