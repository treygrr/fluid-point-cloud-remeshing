// The start of the cloud (docs/DESIGN.md, section 2.8): every point is exactly at a candidate, which is a vertex of
// the model or one filled into a long gap. A candidate is taken when its rank is below its share of the candidates, so
// the cloud is dense where the model is dense, and a higher density keeps every point of a lower one.
//
// Nothing but the rank, the share and the fields is looked at, and no point is moved off its vertex.
import { SurfaceHit } from '../source'
import { K, KIND, type Seed } from './contract'
import { readCross } from './cross'
import { valueAt } from './pins'

/** A one-to-one scrambling of the whole numbers below 2^32 (the last step of MurmurHash3). */
export function scramble(v: number): number {
  let h = v >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

export const seed: Seed = (ctx, cloud) => {
  const { candidates, rank, sizing, paint, field, cross, pins } = ctx
  const total = candidates.count

  // Where nothing is painted the candidates of rank below ctx.targetCount are taken: the rank is a permutation, so
  // their number is exact. Under density paint the limit is the candidate's own share of all candidates.
  // In a merged area the share is less than that without any density paint.
  const taken = new Uint8Array(total), plain = Math.fround(Math.min(1, Math.max(ctx.params.density / 100, 1 / Math.max(1, total))))
  let count = 0, first = 0
  for (let v = 0; v < total; v++) {
    const limit = valueAt(candidates, paint.density, pins?.density, v) === 0 && !(sizing.share[v] < plain)
      ? ctx.targetCount : Math.min(total, Math.max(0, Math.round(total * sizing.share[v])))
    if (rank[v] < limit) { taken[v] = 1; count++ }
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
  const { positions, starts, normals, sides, goals, axes } = cloud
  // The shares are stored as float32, so the limit is taken as one too: a density of exactly 95 holds.
  const holdShare = Math.fround(K.HOLD_SHARE)
  let i = 0
  for (let v = 0; v < total; v++) {
    if (!taken[v]) continue
    const o = v * 3, at = i * 3, side = i * 9, sticky = valueAt(candidates, paint.magnetism, pins?.magnetism, v)
    for (let k = 0; k < 3; k++) {
      positions[at + k] = starts[at + k] = p[o + k]
      normals[at + k] = sides[side + k] = n[o + k]
      goals[at + k] = NaN
    }
    sides.fill(0, side + 3, side + 9)
    cloud.sideCount[i] = 1
    cloud.origins[i] = v
    cloud.sizes[i] = sizing.base[v]
    cloud.magnets[i] = Math.pow(K.MAGNET_BASE, sticky)
    cloud.kinds[i] = sizing.share[v] >= holdShare || sticky >= K.STICK_HOLD ? KIND.HELD : KIND.FREE
    cloud.lineEdge[i] = -1
    cloud.lineAt[i] = 0
    cloud.lineVertex[i] = -1
    cloud.triangles[i] = -1
    place(v)
    readCross(field, cross, hit, n[o], n[o + 1], n[o + 2], axes, at)
    i++
  }
}
