// The new mesh made ready for baking: a vertex for every side of a seam, with its normal and its tangent.
import { Groups } from '../source/edges'
import type { BakedMesh } from './types'
import type { Layout } from './unwrap'

export interface LowMesh extends BakedMesh {
  /** Per vertex, the way in which the original is looked for. It is the same on both sides of a seam and of a hard
   *  edge, so that nothing is left out between them. */
  cage: Float32Array
  /** The chart of every triangle. */
  chart: Uint32Array
}

export function lowMesh(points: Float32Array, quads: Uint32Array, layout: Layout): LowMesh {
  const { chart, cut, facts, uv } = layout, count = facts.count, corners = count * 4
  // Corners that share a normal: those around a vertex, but for a hard edge that is also a seam between two charts.
  const same = new Groups(corners), rows = new Map<number, number>(), row = new Uint32Array(corners), first: number[] = []
  for (let h = 0; h < corners; h++) {
    const key = quads[h] * layout.charts + chart[h >> 2]
    let r = rows.get(key)
    if (r === undefined) { r = first.length; rows.set(key, r); first.push(h) } else same.join(first[r], h)
    row[h] = r
  }
  for (let h = 0; h < corners; h++) {
    const q = h >> 2, o = facts.beside[h]
    if (o < 0 || (facts.hard[h] && chart[q] !== chart[o])) continue
    for (const c of [h, (h & 3) === 3 ? h - 3 : h + 1]) for (let k = o * 4; k < o * 4 + 4; k++) if (quads[k] === quads[c]) same.join(c, k)
  }

  const triangles = new Uint32Array(count * 6), ofChart = new Uint32Array(count * 2)
  const normalOf = new Float64Array(corners * 3), cageOf = new Float64Array(points.length), tangentOf = new Float64Array(first.length * 3)
  const add = (to: Float64Array, i: number, w: number, x: number, y: number, z: number): void => { to[i * 3] += w * x; to[i * 3 + 1] += w * y; to[i * 3 + 2] += w * z }
  const sides: number[][] = []
  for (let t = 0; t < count * 2; t++) {
    const q = t >> 1, c = [0, 1, 2].map(k => q * 4 + cut[t * 3 + k])
    ofChart[t] = chart[q]
    const p = c.map(h => [points[quads[h] * 3], points[quads[h] * 3 + 1], points[quads[h] * 3 + 2]])
    const e = [0, 1, 2].map(k => [0, 1, 2].map(j => p[(k + 1) % 3][j] - p[k][j]))
    let nx = e[0][1] * -e[2][2] + e[0][2] * e[2][1], ny = e[0][2] * -e[2][0] + e[0][0] * e[2][2], nz = e[0][0] * -e[2][1] + e[0][1] * e[2][0]
    const l = Math.hypot(nx, ny, nz)
    if (l > 0) { nx /= l; ny /= l; nz /= l }
    // The way in which u grows on the triangle.
    const v = c.map(h => uv[h * 2 + 1])
    const v1 = v[1] - v[0], v2 = v[2] - v[0], side = [0, 1, 2].map(j => e[0][j] * v2 + e[2][j] * v1), sl = Math.hypot(side[0], side[1], side[2])
    sides.push(sl > 0 ? side.map(x => x / sl) : [0, 0, 0])
    for (let k = 0; k < 3; k++) {
      const a = e[k], b = e[(k + 2) % 3], la = Math.hypot(a[0], a[1], a[2]), lb = Math.hypot(b[0], b[1], b[2])
      const angle = la * lb > 0 ? Math.acos(Math.min(1, Math.max(-1, -(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb)))) : 0
      triangles[t * 3 + k] = row[c[k]]
      add(normalOf, same.find(c[k]), angle, nx, ny, nz)
      add(cageOf, quads[c[k]], angle, nx, ny, nz)
    }
  }
  const n = first.length, positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), cage = new Float32Array(n * 3)
  const uvs = new Float32Array(n * 2), vertices = new Uint32Array(n)
  const put = (to: Float32Array, i: number, from: Float64Array, j: number, or: Float32Array | null): void => {
    const x = from[j * 3], y = from[j * 3 + 1], z = from[j * 3 + 2], l = Math.hypot(x, y, z)
    if (l > 1e-3) { to[i * 3] = x / l; to[i * 3 + 1] = y / l; to[i * 3 + 2] = z / l } else if (or) for (let k = 0; k < 3; k++) to[i * 3 + k] = or[i * 3 + k]
    else for (let k = 0; k < 3; k++) to[i * 3 + k] = facts.normals[(first[i] >> 2) * 3 + k]
  }
  for (let r = 0; r < n; r++) {
    const h = first[r], v = quads[h]
    vertices[r] = v
    uvs[r * 2] = uv[h * 2]; uvs[r * 2 + 1] = uv[h * 2 + 1]
    for (let k = 0; k < 3; k++) positions[r * 3 + k] = points[v * 3 + k]
    put(normals, r, normalOf, same.find(h), null)
    put(cage, r, cageOf, v, normals)
  }
  // The tangents, as MikkTSpace has them: of every triangle around the vertex, laid into the plane of its normal, and
  // counted by the angle.
  for (let t = 0; t < count * 2; t++) for (let k = 0; k < 3; k++) {
    const r = triangles[t * 3 + k], a = triangles[t * 3 + ((k + 1) % 3)], b = triangles[t * 3 + ((k + 2) % 3)]
    const N = [normals[r * 3], normals[r * 3 + 1], normals[r * 3 + 2]], flat = (x: number[]): number[] => {
      const d = x[0] * N[0] + x[1] * N[1] + x[2] * N[2], y = [x[0] - d * N[0], x[1] - d * N[1], x[2] - d * N[2]], l = Math.hypot(y[0], y[1], y[2]) || 1
      return [y[0] / l, y[1] / l, y[2] / l]
    }
    const to = (o: number): number[] => flat([0, 1, 2].map(j => positions[o * 3 + j] - positions[r * 3 + j]))
    const p = to(a), q = to(b), angle = Math.acos(Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))), s = flat(sides[t])
    add(tangentOf, r, angle, s[0], s[1], s[2])
  }
  const tangents = new Float32Array(n * 4)
  for (let r = 0; r < n; r++) {
    let x = tangentOf[r * 3], y = tangentOf[r * 3 + 1], z = tangentOf[r * 3 + 2], l = Math.hypot(x, y, z)
    if (!(l > 1e-9)) {                                       // any way across the normal
      const [nx, ny, nz] = [normals[r * 3], normals[r * 3 + 1], normals[r * 3 + 2]]
      if (Math.abs(nx) < 0.8) { x = 1 - nx * nx; y = -nx * ny; z = -nx * nz } else { x = -ny * nx; y = 1 - ny * ny; z = -ny * nz }
      l = Math.hypot(x, y, z)
    }
    tangents[r * 4] = x / l; tangents[r * 4 + 1] = y / l; tangents[r * 4 + 2] = z / l; tangents[r * 4 + 3] = 1
  }
  return { positions, normals, tangents, uvs, vertices, quads: row, triangles, cage, chart: ofChart }
}
