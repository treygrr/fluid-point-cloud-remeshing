// The way the surface bends at every vertex of the model (docs/DESIGN.md, section 2.6): the direction in which it bends
// most, and how much more it bends that way than across.
//
// It is kept as one symmetric tensor per vertex, in world space, fitted from how the normals turn over each triangle
// (after Rusinkiewicz 2004) and smoothed over about 1% of the diagonal. A tensor can be carried to a place between
// vertices by its weights; a direction cannot, because it has no forward. readCurvature() turns a tensor into the
// direction and the anisotropy on the tangent plane of a normal.
import type { PreparedSource } from './index'

export interface Curvature {
  tensors: Float32Array      // six per model vertex: xx, xy, xz, yy, yz, zz, in 1 / model units
  directions: Float32Array   // xyz per model vertex: a unit tangent, the direction of greater curvature
  anisotropy: Float32Array   // per model vertex, 0 to 1: 0 where the surface bends alike in every direction
  flat: number               // the curvature that counts as next to none, 1 / model units
}

/** Times 1 / D: a bend with a radius of two diagonals counts as hardly a bend. */
const FLAT = 0.5
/** The tensors are smoothed over this share of the diagonal, whatever the size of the triangles. */
const SMOOTH = 0.01

/** Reads a tensor on the tangent plane of the unit normal n: the unit direction of the curvature that is larger in
 *  size to out[0..2], and how much larger it is than the other to out[3], 0 to 1. The direction means something only
 *  where out[3] is well above 0. */
export function readCurvature(
  xx: number, xy: number, xz: number, yy: number, yz: number, zz: number,
  nx: number, ny: number, nz: number, flat: number, out: Float64Array,
): void {
  // Two axes across n, without a branch that is badly conditioned (Duff et al. 2017).
  const sign = nz >= 0 ? 1 : -1, a = -1 / (sign + nz), b = nx * ny * a
  const ux = 1 + sign * nx * nx * a, uy = sign * b, uz = -sign * nx
  const vx = b, vy = sign + ny * ny * a, vz = -ny
  // The tensor as a 2 by 2 matrix [p q; q r] on those axes.
  const tux = xx * ux + xy * uy + xz * uz, tuy = xy * ux + yy * uy + yz * uz, tuz = xz * ux + yz * uy + zz * uz
  const tvx = xx * vx + xy * vy + xz * vz, tvy = xy * vx + yy * vy + yz * vz, tvz = xz * vx + yz * vy + zz * vz
  const p = ux * tux + uy * tuy + uz * tuz, q = vx * tux + vy * tuy + vz * tuz, r = vx * tvx + vy * tvy + vz * tvz
  const mean = (p + r) / 2, half = Math.sqrt(((p - r) / 2) ** 2 + q * q)
  let angle = 0.5 * Math.atan2(2 * q, p - r)
  let big = Math.abs(mean + half), small = Math.abs(mean - half)
  if (small > big) {
    const k = big
    big = small; small = k
    angle += Math.PI / 2
  }
  const c = Math.cos(angle), s = Math.sin(angle)
  out[0] = c * ux + s * vx; out[1] = c * uy + s * vy; out[2] = c * uz + s * vz
  out[3] = (big - small) / (big + small + flat)
}

export function buildCurvature(source: PreparedSource): Curvature {
  const { positions, indices, edges, faceNormals, faceAreas, cornerNormals, vertexNormals, vertexCount } = source
  // Per triangle: the 2 by 2 matrix [a b; b c] on two axes u, v of its plane that best says how the corner normals
  // differ along its three edges; given to its three vertices as a tensor in world space, weighted by its area.
  let sum = new Float64Array(vertexCount * 6)
  const weight = new Float64Array(vertexCount)
  for (let t = 0; t < source.triangleCount; t++) {
    const i = t * 3, nx = faceNormals[i], ny = faceNormals[i + 1], nz = faceNormals[i + 2]
    let ux = 0, uy = 0, uz = 0, vx = 0, vy = 0, vz = 0
    let uu = 0, uv = 0, vv = 0, r0 = 0, r1 = 0, r2 = 0
    for (let k = 0; k < 3; k++) {
      const k1 = k === 2 ? 0 : k + 1, from = indices[i + k] * 3, to = indices[i + k1] * 3
      const ex = positions[to] - positions[from], ey = positions[to + 1] - positions[from + 1]
      const ez = positions[to + 2] - positions[from + 2]
      if (k === 0) {
        const l = 1 / Math.sqrt(ex * ex + ey * ey + ez * ez)
        ux = ex * l; uy = ey * l; uz = ez * l
        vx = ny * uz - nz * uy; vy = nz * ux - nx * uz; vz = nx * uy - ny * ux
      }
      const p = t * 9 + k * 3, q = t * 9 + k1 * 3
      const dx = cornerNormals[q] - cornerNormals[p], dy = cornerNormals[q + 1] - cornerNormals[p + 1]
      const dz = cornerNormals[q + 2] - cornerNormals[p + 2]
      const eu = ex * ux + ey * uy + ez * uz, ev = ex * vx + ey * vy + ez * vz
      const du = dx * ux + dy * uy + dz * uz, dv = dx * vx + dy * vy + dz * vz
      uu += eu * eu; uv += eu * ev; vv += ev * ev
      r0 += du * eu; r1 += du * ev + dv * eu; r2 += dv * ev
    }
    // Least squares: [uu uv 0; uv uu+vv uv; 0 uv vv] (a b c) = (r0 r1 r2). A triangle without area has no answer.
    const m = uu + vv, det = uu * (m * vv - uv * uv) - uv * uv * vv
    if (!(det > 1e-14 * m * m * m)) continue
    const a = (r0 * (m * vv - uv * uv) - uv * (r1 * vv - uv * r2)) / det
    const b = (uu * (r1 * vv - uv * r2) - r0 * uv * vv) / det
    const c = (uu * (m * r2 - r1 * uv) - uv * uv * r2 + r0 * uv * uv) / det
    const xx = a * ux * ux + 2 * b * ux * vx + c * vx * vx
    const xy = a * ux * uy + b * (ux * vy + uy * vx) + c * vx * vy
    const xz = a * ux * uz + b * (ux * vz + uz * vx) + c * vx * vz
    const yy = a * uy * uy + 2 * b * uy * vy + c * vy * vy
    const yz = a * uy * uz + b * (uy * vz + uz * vy) + c * vy * vz
    const zz = a * uz * uz + 2 * b * uz * vz + c * vz * vz
    const w = faceAreas[t]
    for (let k = 0; k < 3; k++) {
      const v = indices[i + k], o = v * 6
      weight[v] += w
      sum[o] += w * xx; sum[o + 1] += w * xy; sum[o + 2] += w * xz
      sum[o + 3] += w * yy; sum[o + 4] += w * yz; sum[o + 5] += w * zz
    }
  }
  for (let v = 0; v < vertexCount; v++) {
    if (weight[v] > 0) for (let k = 0; k < 6; k++) sum[v * 6 + k] /= weight[v]
  }

  // Smoothing along the edges: as many rounds as it takes to reach over SMOOTH of the diagonal, and not across a sharp
  // edge, where the normals of the two ends differ.
  let length = 0
  const link = new Float64Array(edges.count), total = new Float64Array(vertexCount).fill(1)
  for (let e = 0; e < edges.count; e++) {
    const v = edges.vertices[e * 2], u = edges.vertices[e * 2 + 1], a = v * 3, b = u * 3
    length += Math.hypot(positions[a] - positions[b], positions[a + 1] - positions[b + 1], positions[a + 2] - positions[b + 2])
    const dot = vertexNormals[a] * vertexNormals[b] + vertexNormals[a + 1] * vertexNormals[b + 1]
      + vertexNormals[a + 2] * vertexNormals[b + 2]
    link[e] = dot > 0 ? dot ** 4 : 0
    total[v] += link[e]; total[u] += link[e]
  }
  const steps = (SMOOTH * source.diagonal * edges.count) / length
  const rounds = Math.min(10, Math.max(2, Math.ceil(steps * steps)))
  let next = new Float64Array(vertexCount * 6)
  for (let round = 0; round < rounds; round++) {
    next.set(sum)
    for (let e = 0; e < edges.count; e++) {
      const w = link[e]
      if (w === 0) continue
      const a = edges.vertices[e * 2] * 6, b = edges.vertices[e * 2 + 1] * 6
      for (let k = 0; k < 6; k++) { next[a + k] += w * sum[b + k]; next[b + k] += w * sum[a + k] }
    }
    for (let v = 0; v < vertexCount; v++) {
      const f = 1 / total[v]
      for (let k = 0; k < 6; k++) next[v * 6 + k] *= f
    }
    const swap = sum
    sum = next; next = swap
  }

  const tensors = Float32Array.from(sum), flat = FLAT / source.diagonal
  const directions = new Float32Array(vertexCount * 3), anisotropy = new Float32Array(vertexCount)
  const read = new Float64Array(4)
  for (let v = 0; v < vertexCount; v++) {
    const o = v * 6, i = v * 3
    readCurvature(tensors[o], tensors[o + 1], tensors[o + 2], tensors[o + 3], tensors[o + 4], tensors[o + 5],
      vertexNormals[i], vertexNormals[i + 1], vertexNormals[i + 2], flat, read)
    directions[i] = read[0]; directions[i + 1] = read[1]; directions[i + 2] = read[2]
    anisotropy[i / 3] = read[3]
  }
  return { tensors, directions, anisotropy, flat }
}
