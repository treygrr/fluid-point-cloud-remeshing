// The start of the cloud: every sphere is exactly at a candidate, which is a vertex of the model or one filled into a
// long gap. A candidate is taken when its rank is below the number of spheres, so the cloud is dense where the model
// is dense, and a higher density keeps every sphere of a lower one.
//
// Nothing but the rank and the fields is looked at, and no sphere is moved off its vertex.
import { SurfaceHit } from '../source'
import { type Seed } from './contract'
import { readCross } from './cross'

/** A one-to-one scrambling of the whole numbers below 2^32 (the last step of MurmurHash3). */
export function scramble(v: number): number {
  let h = v >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

export const seed: Seed = (ctx, cloud) => {
  const { candidates, rank, sizing, field, cross } = ctx
  const total = candidates.count

  // The rank is a permutation, so the number of the candidates below ctx.targetCount is exact.
  const taken = new Uint8Array(total)
  let count = 0, first = 0
  for (let v = 0; v < total; v++) {
    if (rank[v] < ctx.targetCount) { taken[v] = 1; count++ }
    if (rank[v] === 0) first = v
  }
  if (count === 0 && total > 0) { taken[first] = 1; count = 1 }

  // The corners of F's triangles, listed by the vertex they are at: the place of a candidate on F is a triangle that
  // has its three vertices of F.
  const { indices } = field, corners = indices.length
  const cornerStart = new Uint32Array(field.vertexCount + 1), cornersAt = new Uint32Array(corners)
  for (let c = 0; c < corners; c++) cornerStart[indices[c] + 1]++
  for (let x = 0; x < field.vertexCount; x++) cornerStart[x + 1] += cornerStart[x]
  const filling = cornerStart.slice(0, field.vertexCount)
  for (let c = 0; c < corners; c++) cornersAt[filling[indices[c]]++] = c

  const hit = new SurfaceHit(), p = candidates.positions, n = candidates.normals
  const tied = candidates.fieldCorner, weight = candidates.fieldWeight
  /** Puts `hit` where candidate v lies on F, with the weights that tie it to F. */
  const place = (v: number): void => {
    const o = v * 3, a = tied[o], b = tied[o + 1], c = tied[o + 2]
    hit.x = p[o]; hit.y = p[o + 1]; hit.z = p[o + 2]
    hit.nx = n[o]; hit.ny = n[o + 1]; hit.nz = n[o + 2]
    hit.distance = 0
    hit.facing = true
    if (a === b && a === c && cornerStart[a] < cornerStart[a + 1]) {
      // On a vertex of F: the first triangle around it, with all the weight on that vertex.
      const corner = cornersAt[cornerStart[a]], at = corner % 3
      hit.triangle = (corner - at) / 3
      hit.u = at === 0 ? 1 : 0; hit.v = at === 1 ? 1 : 0; hit.w = at === 2 ? 1 : 0
      return
    }
    for (let i = cornerStart[a]; i < cornerStart[a + 1]; i++) {
      const corner = cornersAt[i]
      if (corner % 3 !== 0 || indices[corner + 1] !== b || indices[corner + 2] !== c) continue
      hit.triangle = corner / 3
      hit.u = weight[o]; hit.v = weight[o + 1]; hit.w = weight[o + 2]
      return
    }
    // Not tied to a triangle of F: looked up.
    field.closest(p[o], p[o + 1], p[o + 2], hit)
  }

  cloud.resize(count)
  cloud.scale = 1
  cloud.round = 0
  const { positions, starts, normals, axes } = cloud
  let i = 0
  for (let v = 0; v < total; v++) {
    if (!taken[v]) continue
    const o = v * 3, at = i * 3
    for (let k = 0; k < 3; k++) {
      positions[at + k] = starts[at + k] = p[o + k]
      normals[at + k] = n[o + k]
    }
    cloud.origins[i] = v
    cloud.sizes[i] = sizing.base[v]
    cloud.kinds[i] = 0
    cloud.lineEdge[i] = -1
    cloud.lineAt[i] = 0
    cloud.lineVertex[i] = -1
    place(v)
    cloud.triangles[i] = hit.triangle
    readCross(field, cross, hit, n[o], n[o + 1], n[o + 2], axes, at)
    i++
  }
}
