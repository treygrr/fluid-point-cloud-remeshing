// A flat bounding volume hierarchy over triangles, in typed arrays: closest point (optionally only among triangles
// that face a given way, or that carry a given tag) and ray cast. No query allocates.
//
// It replaces three-mesh-bvh, which answered about 75,000 closest point queries per second on the 80,000-triangle
// blob and cannot filter by normal. A triangle may be degenerate: segments are stored as (a, b, b) and points as
// (p, p, p), so the same tree serves the sharp edges and corners.

const LEAF_SIZE = 4
const BINS = 12
const SAH_DEPTH = 48          // below this depth nodes are halved, which bounds the traversal stack

/** What a tree is made of: enough to put it together again elsewhere, as in another worker. */
export interface BvhData {
  order: Uint32Array; bounds: Float32Array; link: Int32Array; size: Int32Array; corners: Float32Array
  normals: Float32Array | null; tags: Int32Array | null
}

const stack = new Int32Array(256)
const stackDistance = new Float64Array(256)

export class Bvh {
  /** Triangle ids in tree order: neighbours in this list are neighbours in space. */
  readonly order: Uint32Array
  readonly count: number

  // The answer of the last query. Read it before the next one.
  tri = -1
  x = 0; y = 0; z = 0
  /** Barycentric weights of the second and the third corner. */
  v = 0; w = 0
  distance = 0
  /** Where the triangle is in the order of the tree: `normals` is in that order. */
  slot = -1

  private readonly bounds: Float32Array      // six per node: min xyz, max xyz
  private readonly link: Int32Array          // inner node: its left child (the right one follows); leaf: first slot
  private readonly size: Int32Array          // 0 for an inner node, else the number of triangles
  private readonly corners: Float32Array     // nine per slot, in tree order
  readonly normals: Float32Array | null
  private readonly tags: Int32Array | null

  /** corners: nine numbers per triangle. faceNormals (three per triangle) are needed for facing queries, tags (one
   *  per triangle, 0 or above) for tagged ones. */
  constructor(corners: Float32Array, faceNormals: Float32Array | null = null, tags: ArrayLike<number> | null = null) {
    const n = (this.count = corners.length / 9)
    const order = (this.order = new Uint32Array(n))
    const box = new Float32Array(n * 6), centre = new Float32Array(n * 3)
    for (let t = 0; t < n; t++) {
      order[t] = t
      for (let k = 0; k < 3; k++) {
        const a = corners[t * 9 + k], b = corners[t * 9 + 3 + k], c = corners[t * 9 + 6 + k]
        const lo = Math.min(a, b, c), hi = Math.max(a, b, c)
        box[t * 6 + k] = lo; box[t * 6 + 3 + k] = hi; centre[t * 3 + k] = (lo + hi) / 2
      }
    }
    const most = Math.max(1, 2 * n)
    const bounds = new Float32Array(most * 6), link = new Int32Array(most), size = new Int32Array(most)
    let used = 1
    const binCount = new Int32Array(BINS), binBox = new Float64Array(BINS * 6), rightCost = new Float64Array(BINS)
    const area = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number => {
      const x = x1 - x0, y = y1 - y0, z = z1 - z0
      return x * y + y * z + z * x
    }
    const todo: number[] = n > 0 ? [0, 0, n, 0] : []       // node, start, end, depth
    while (todo.length > 0) {
      const depth = todo.pop()!, end = todo.pop()!, start = todo.pop()!, node = todo.pop()!
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
      let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity
      for (let i = start; i < end; i++) {
        const b = order[i] * 6, c = order[i] * 3
        if (box[b] < x0) x0 = box[b]
        if (box[b + 1] < y0) y0 = box[b + 1]
        if (box[b + 2] < z0) z0 = box[b + 2]
        if (box[b + 3] > x1) x1 = box[b + 3]
        if (box[b + 4] > y1) y1 = box[b + 4]
        if (box[b + 5] > z1) z1 = box[b + 5]
        const cx = centre[c], cy = centre[c + 1], cz = centre[c + 2]
        if (cx < cx0) cx0 = cx
        if (cx > cx1) cx1 = cx
        if (cy < cy0) cy0 = cy
        if (cy > cy1) cy1 = cy
        if (cz < cz0) cz0 = cz
        if (cz > cz1) cz1 = cz
      }
      const o = node * 6
      bounds[o] = x0; bounds[o + 1] = y0; bounds[o + 2] = z0
      bounds[o + 3] = x1; bounds[o + 4] = y1; bounds[o + 5] = z1
      if (end - start <= LEAF_SIZE) {
        link[node] = start; size[node] = end - start
        continue
      }
      const ex = cx1 - cx0, ey = cy1 - cy0, ez = cz1 - cz0
      const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2
      const low = axis === 0 ? cx0 : axis === 1 ? cy0 : cz0
      const extent = axis === 0 ? ex : axis === 1 ? ey : ez
      let mid = (start + end) >> 1
      if (extent > 0 && depth < SAH_DEPTH) {
        const scale = BINS / extent
        binCount.fill(0)
        for (let b = 0; b < BINS; b++) {
          binBox[b * 6] = binBox[b * 6 + 1] = binBox[b * 6 + 2] = Infinity
          binBox[b * 6 + 3] = binBox[b * 6 + 4] = binBox[b * 6 + 5] = -Infinity
        }
        for (let i = start; i < end; i++) {
          const t = order[i], b = Math.min(BINS - 1, ((centre[t * 3 + axis] - low) * scale) | 0)
          binCount[b]++
          const p = b * 6, q = t * 6
          if (box[q] < binBox[p]) binBox[p] = box[q]
          if (box[q + 1] < binBox[p + 1]) binBox[p + 1] = box[q + 1]
          if (box[q + 2] < binBox[p + 2]) binBox[p + 2] = box[q + 2]
          if (box[q + 3] > binBox[p + 3]) binBox[p + 3] = box[q + 3]
          if (box[q + 4] > binBox[p + 4]) binBox[p + 4] = box[q + 4]
          if (box[q + 5] > binBox[p + 5]) binBox[p + 5] = box[q + 5]
        }
        const sweep = (from: number, step: number, visit: (bin: number, cost: number) => void): void => {
          let c = 0, a0 = Infinity, a1 = Infinity, a2 = Infinity, a3 = -Infinity, a4 = -Infinity, a5 = -Infinity
          for (let b = from; b >= 0 && b < BINS; b += step) {
            const p = b * 6
            c += binCount[b]
            a0 = Math.min(a0, binBox[p]); a1 = Math.min(a1, binBox[p + 1]); a2 = Math.min(a2, binBox[p + 2])
            a3 = Math.max(a3, binBox[p + 3]); a4 = Math.max(a4, binBox[p + 4]); a5 = Math.max(a5, binBox[p + 5])
            visit(b, c === 0 ? Infinity : c * area(a0, a1, a2, a3, a4, a5))
          }
        }
        sweep(BINS - 1, -1, (b, cost) => { rightCost[b] = cost })
        let best = Infinity, cut = -1
        sweep(0, 1, (b, cost) => {
          if (b + 1 < BINS && cost + rightCost[b + 1] < best) { best = cost + rightCost[b + 1]; cut = b }
        })
        if (cut >= 0) {
          let i = start, j = end - 1
          while (i <= j) {
            const t = order[i]
            if (Math.min(BINS - 1, ((centre[t * 3 + axis] - low) * scale) | 0) <= cut) i++
            else { order[i] = order[j]; order[j] = t; j-- }
          }
          if (i > start && i < end) mid = i
        }
      }
      link[node] = used
      todo.push(used, start, mid, depth + 1, used + 1, mid, end, depth + 1)
      used += 2
    }
    this.bounds = bounds.slice(0, used * 6)
    this.link = link.slice(0, used)
    this.size = size.slice(0, used)
    this.corners = new Float32Array(n * 9)
    this.normals = faceNormals ? new Float32Array(n * 3) : null
    this.tags = tags ? new Int32Array(n) : null
    for (let i = 0; i < n; i++) {
      const t = order[i]
      for (let k = 0; k < 9; k++) this.corners[i * 9 + k] = corners[t * 9 + k]
      if (this.normals) for (let k = 0; k < 3; k++) this.normals[i * 3 + k] = faceNormals![t * 3 + k]
      if (this.tags) this.tags[i] = tags![t]
    }
  }

  /** Its arrays themselves, not copies. */
  data(): BvhData {
    const { order, bounds, link, size, corners, normals, tags } = this
    return { order, bounds, link, size, corners, normals, tags }
  }

  /** The tree that `data` came from. It uses the arrays as they are. */
  static from(data: BvhData): Bvh {
    const tree = Object.create(Bvh.prototype) as Bvh
    return Object.assign(tree, { tri: -1, slot: -1, x: 0, y: 0, z: 0, v: 0, w: 0, distance: 0, count: data.corners.length / 9 }, data)
  }

  /** The closest point within maxDistance, over all triangles. */
  closest(x: number, y: number, z: number, maxDistance = Infinity): boolean {
    return this.search(x, y, z, maxDistance, 0, 0, 0, 0, -1)
  }

  /** The same, only among triangles whose face normal has a dot product above minDot with the given normal. */
  closestFacing(
    x: number, y: number, z: number, nx: number, ny: number, nz: number, minDot: number, maxDistance = Infinity,
  ): boolean {
    if (!this.normals) throw new Error('This tree was built without face normals')
    return this.search(x, y, z, maxDistance, nx, ny, nz, minDot, -1)
  }

  /** The same, only among triangles with this tag. */
  closestTagged(x: number, y: number, z: number, tag: number, maxDistance = Infinity): boolean {
    if (!this.tags) throw new Error('This tree was built without tags')
    return this.search(x, y, z, maxDistance, 0, 0, 0, 0, tag)
  }

  private search(
    px: number, py: number, pz: number, maxDistance: number,
    nx: number, ny: number, nz: number, minDot: number, tag: number,
  ): boolean {
    if (this.count === 0 || !(maxDistance >= 0)) return false
    const { bounds, link, size, corners, normals, tags } = this
    const facing = nx !== 0 || ny !== 0 || nz !== 0
    let best = maxDistance * maxDistance, slot = -1, bestV = 0, bestW = 0
    let top = 0, node = 0
    for (;;) {
      const n = size[node]
      if (n === 0) {
        const l = link[node], r = l + 1
        let o = l * 6
        let dx = Math.max(bounds[o] - px, 0, px - bounds[o + 3])
        let dy = Math.max(bounds[o + 1] - py, 0, py - bounds[o + 4])
        let dz = Math.max(bounds[o + 2] - pz, 0, pz - bounds[o + 5])
        const dl = dx * dx + dy * dy + dz * dz
        o += 6
        dx = Math.max(bounds[o] - px, 0, px - bounds[o + 3])
        dy = Math.max(bounds[o + 1] - py, 0, py - bounds[o + 4])
        dz = Math.max(bounds[o + 2] - pz, 0, pz - bounds[o + 5])
        const dr = dx * dx + dy * dy + dz * dz
        const near = dl <= dr ? l : r, dNear = dl <= dr ? dl : dr
        const far = dl <= dr ? r : l, dFar = dl <= dr ? dr : dl
        if (dNear <= best) {
          if (dFar <= best) { stack[top] = far; stackDistance[top++] = dFar }
          node = near
          continue
        }
      } else {
        const first = link[node]
        for (let i = first; i < first + n; i++) {
          if (facing && !(normals![i * 3] * nx + normals![i * 3 + 1] * ny + normals![i * 3 + 2] * nz > minDot)) continue
          if (tag >= 0 && tags![i] !== tag) continue
          const c = i * 9
          const ax = corners[c], ay = corners[c + 1], az = corners[c + 2]
          const abx = corners[c + 3] - ax, aby = corners[c + 4] - ay, abz = corners[c + 5] - az
          const acx = corners[c + 6] - ax, acy = corners[c + 7] - ay, acz = corners[c + 8] - az
          const apx = px - ax, apy = py - ay, apz = pz - az
          // Ericson, Real-Time Collision Detection, 5.1.5
          const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz
          let v = 0, w = 0
          if (d1 > 0 || d2 > 0) {
            const bb = abx * abx + aby * aby + abz * abz, bc = abx * acx + aby * acy + abz * acz
            const cc = acx * acx + acy * acy + acz * acz
            const d3 = d1 - bb, d4 = d2 - bc
            const d5 = d1 - bc, d6 = d2 - cc
            if (d3 >= 0 && d4 <= d3) v = 1
            else if (d6 >= 0 && d5 <= d6) w = 1
            else {
              const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4
              if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3)
              else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6)
              else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                w = (d4 - d3) / (d4 - d3 + (d5 - d6))
                v = 1 - w
              } else {
                const s = 1 / (va + vb + vc)
                v = vb * s; w = vc * s
              }
            }
          }
          const qx = apx - v * abx - w * acx, qy = apy - v * aby - w * acy, qz = apz - v * abz - w * acz
          const d = qx * qx + qy * qy + qz * qz
          // The bound itself counts for the first hit only, so that maxDistance is included.
          if (d < best || (slot < 0 && d <= best)) { best = d; slot = i; bestV = v; bestW = w }
        }
      }
      do {
        if (top === 0) return this.finish(slot, bestV, bestW, Math.sqrt(best))
        node = stack[--top]
      } while (stackDistance[top] > best)
    }
  }

  /** The first triangle the ray meets, from either side. The direction need not have length 1; distance is a true
   *  distance. */
  raycast(
    ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDistance = Infinity,
  ): boolean {
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (this.count === 0 || !(length > 0)) return false
    dx /= length; dy /= length; dz /= length
    const { bounds, link, size, corners } = this
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz
    let best = maxDistance, slot = -1, bestV = 0, bestW = 0
    let top = 0
    stack[top++] = 0
    while (top > 0) {
      const node = stack[--top], o = node * 6
      let t0 = 0, t1 = best
      for (let k = 0; k < 3; k++) {
        const p = k === 0 ? ox : k === 1 ? oy : oz, inv = k === 0 ? ix : k === 1 ? iy : iz
        const lo = bounds[o + k], hi = bounds[o + 3 + k]
        if (inv === Infinity || inv === -Infinity) {
          if (p < lo || p > hi) t1 = -1
          continue
        }
        const a = (lo - p) * inv, b = (hi - p) * inv
        t0 = Math.max(t0, Math.min(a, b))
        t1 = Math.min(t1, Math.max(a, b))
      }
      if (t0 > t1 * (1 + 1e-12)) continue
      const n = size[node], first = link[node]
      if (n === 0) {
        // The child further along the ray goes on the stack first.
        const l = first * 6, r = l + 6
        const side = (bounds[r] + bounds[r + 3] - bounds[l] - bounds[l + 3]) * dx
          + (bounds[r + 1] + bounds[r + 4] - bounds[l + 1] - bounds[l + 4]) * dy
          + (bounds[r + 2] + bounds[r + 5] - bounds[l + 2] - bounds[l + 5]) * dz
        stack[top++] = side > 0 ? first + 1 : first
        stack[top++] = side > 0 ? first : first + 1
        continue
      }
      for (let i = first; i < first + n; i++) {
        const c = i * 9
        const ax = corners[c], ay = corners[c + 1], az = corners[c + 2]
        const e1x = corners[c + 3] - ax, e1y = corners[c + 4] - ay, e1z = corners[c + 5] - az
        const e2x = corners[c + 6] - ax, e2y = corners[c + 7] - ay, e2z = corners[c + 8] - az
        const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x
        const det = e1x * hx + e1y * hy + e1z * hz
        if (det === 0) continue
        const f = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az
        const v = f * (sx * hx + sy * hy + sz * hz)
        if (!(v >= -1e-9 && v <= 1 + 1e-9)) continue
        const gx = sy * e1z - sz * e1y, gy = sz * e1x - sx * e1z, gz = sx * e1y - sy * e1x
        const w = f * (dx * gx + dy * gy + dz * gz)
        if (!(w >= -1e-9 && v + w <= 1 + 1e-9)) continue
        const t = f * (e2x * gx + e2y * gy + e2z * gz)
        if (t >= 0 && (t < best || (slot < 0 && t <= best))) { best = t; slot = i; bestV = v; bestW = w }
      }
    }
    return this.finish(slot, bestV, bestW, best)
  }

  /** Whether anything is on the ray within maxDistance. The direction must have length 1. The quicker question than
   *  raycast: any triangle will do. */
  blocked(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDistance: number): boolean {
    if (this.count === 0) return false
    const { bounds, link, size, corners } = this
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz
    let top = 0
    stack[top++] = 0
    while (top > 0) {
      const node = stack[--top], o = node * 6
      // A direction along an axis gives infinities here, and NaN right on a wall: that lets the ray in, not out.
      let a = (bounds[o] - ox) * ix, b = (bounds[o + 3] - ox) * ix
      let t0 = a < b ? a : b, t1 = a < b ? b : a
      a = (bounds[o + 1] - oy) * iy; b = (bounds[o + 4] - oy) * iy
      if (a < b) { if (a > t0) t0 = a; if (b < t1) t1 = b } else { if (b > t0) t0 = b; if (a < t1) t1 = a }
      a = (bounds[o + 2] - oz) * iz; b = (bounds[o + 5] - oz) * iz
      if (a < b) { if (a > t0) t0 = a; if (b < t1) t1 = b } else { if (b > t0) t0 = b; if (a < t1) t1 = a }
      if (t0 > t1 * 1.0000001 || t1 < 0 || t0 > maxDistance) continue
      const n = size[node], first = link[node]
      if (n === 0) {
        const l = first * 6, r = l + 6
        const side = (bounds[r] + bounds[r + 3] - bounds[l] - bounds[l + 3]) * dx
          + (bounds[r + 1] + bounds[r + 4] - bounds[l + 1] - bounds[l + 4]) * dy
          + (bounds[r + 2] + bounds[r + 5] - bounds[l + 2] - bounds[l + 5]) * dz
        stack[top++] = side > 0 ? first + 1 : first
        stack[top++] = side > 0 ? first : first + 1
        continue
      }
      for (let i = first; i < first + n; i++) {
        const c = i * 9
        const ax = corners[c], ay = corners[c + 1], az = corners[c + 2]
        const e1x = corners[c + 3] - ax, e1y = corners[c + 4] - ay, e1z = corners[c + 5] - az
        const e2x = corners[c + 6] - ax, e2y = corners[c + 7] - ay, e2z = corners[c + 8] - az
        const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x
        const det = e1x * hx + e1y * hy + e1z * hz
        if (det === 0) continue
        const f = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az
        const v = f * (sx * hx + sy * hy + sz * hz)
        if (!(v >= 0 && v <= 1)) continue
        const gx = sy * e1z - sz * e1y, gy = sz * e1x - sx * e1z, gz = sx * e1y - sy * e1x
        const w = f * (dx * gx + dy * gy + dz * gz)
        if (!(w >= 0 && v + w <= 1)) continue
        const t = f * (e2x * gx + e2y * gy + e2z * gz)
        if (t > 0 && t <= maxDistance) return true
      }
    }
    return false
  }

  private finish(slot: number, v: number, w: number, distance: number): boolean {
    if (slot < 0) return false
    const { corners } = this, c = slot * 9, u = 1 - v - w
    this.tri = this.order[slot]
    this.slot = slot
    this.v = v; this.w = w
    this.x = u * corners[c] + v * corners[c + 3] + w * corners[c + 6]
    this.y = u * corners[c + 1] + v * corners[c + 4] + w * corners[c + 7]
    this.z = u * corners[c + 2] + v * corners[c + 5] + w * corners[c + 8]
    this.distance = distance
    return true
  }
}
