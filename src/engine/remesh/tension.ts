// The fluid (docs/DESIGN.md): every point of the cloud is a sphere that holds a square. The square lies in
// the surface under the sphere, and its four corners are the anchors of the sphere. Here is what the film is made
// of: the places where it is held on the hard edges of the model, as a wet film is held on a sharp rim; how a sphere
// is put on the surface; and what is kept for every sphere beside the cloud. How the film grows and how surface
// tension acts in it is in bonds.ts.
import { SurfaceHit } from '../source'
import { K, KIND, type Cloud, type RunContext } from './contract'
import { readCross } from './cross'
import { PointGrid } from './grid'
import { CLEAN, RAGGED, lineScale } from './linescale'

/** The constants of the fluid. Lengths "of h" are in sides of a square. */
export const T = {
  REACH: 1.6,            // of h: holds this near pull on a sphere
  HOLD_PULL: 2,          // a hold pulls this many times as hard as a sphere at the same distance
  OFF_PLANE: 0.35,       // of h: a hold further than this off the plane of a square is on another face
  MOVE_CAP: 0.5,         // of h: the furthest a sphere goes in a round
  ANCHOR_HOLD: 0.5,      // of h: an anchor this near to a hold is on it
  HOLD_APART: 1,         // of h: the holds along a ragged line are this far apart
  HOLD_NEAR: 0.35,       // of h: no hold stands this near to another
} as const


/** Fluid.link of a side that nothing is connected to, and of one where the model ends: a hard line, or a border. */
export const FREE = -1
export const EDGE = -2

/** A sphere comes back to the surface on the side that it is on: a thin wall does not let it through. */
const FACING = { minDot: K.COMPATIBLE }

/** The places where the film is held, on the hard lines of the model. They are found at the size of the squares:
 *  a hard line of a sculpted model is ragged at the size of its triangles, and turns at every other vertex. */
export interface Holds {
  count: number
  positions: Float32Array               // xyz
  normals: Float32Array                 // the unit mean of the normals of the faces that meet there
  sizes: Float32Array                   // the side of a square there, model units
  kinds: Uint8Array                     // KIND.LINE or KIND.CORNER
  edge: Int32Array                      // of a hold on a line: the model edge it lies on; -1 for a corner
  at: Float32Array                      // where on that edge, 0 at its vertex of lower id to 1
  vertex: Int32Array                    // of a corner: its model vertex; -1 for a hold on a line
  grid: PointGrid
}

/** The holds of a run.
 *
 *  The lines of the model are chains from corner to corner, and both are judged on the model's own triangles. Here
 *  they are read at the size of a square, h:
 *  - Lines that hang together and span less than LINE.SPECK sides are not held: squares of this size cannot keep
 *    them.
 *  - A chain of at least LINE.SHORT sides is a clean line: a hold on both of its ends, and holds between them at
 *    even steps of about a side.
 *  - Shorter chains are the pieces of a ragged line. Their vertices are gone through along the line, from the holds
 *    that are there already, and a vertex gets a hold when none stands within T.HOLD_APART sides of it. */
export function buildHolds(ctx: RunContext, scale = 1): Holds {
  const { lines, source, sizing } = ctx, { edges, positions: P, faceNormals, vertexNormals, vertexCount } = source
  const spacing = sizing.spacing        // per vertex of F, whose first vertices are the model's own
  const pos: number[] = [], nor: number[] = [], size: number[] = [], kind: number[] = []
  const edge: number[] = [], at: number[] = [], vertex: number[] = []
  const sizeAt = (v: number): number => (spacing[v] > 0 ? spacing[v] * scale : 0)
  const chains = lines.chainClosed.length, { chainStart, chainVertices, chainEdges } = lines
  const scaled = lineScale(source, lines, spacing, scale)
  let typical = 0, weighed = 0
  for (let j = 0; j < chainVertices.length; j++) {
    const h = sizeAt(chainVertices[j])
    if (h > 0) { typical += h; weighed++ }
  }
  typical = weighed > 0 ? typical / weighed : 0

  // No hold stands nearer to another than `apart` sides.
  const near = new PointGrid()
  near.build(pos, 0, Math.max(typical, 1e-12))
  let nx = 0, ny = 0, nz = 0
  const place = (x: number, y: number, z: number, h: number, apart: number, k: number, e: number, t: number, v: number): boolean => {
    const reach = apart * h
    let free = true
    near.around(x, y, z, reach, r => {
      const o = r * 3, dx = pos[o] - x, dy = pos[o + 1] - y, dz = pos[o + 2] - z
      if (dx * dx + dy * dy + dz * dz < reach * reach) { free = false; return true }
      return false
    })
    if (!free) return false
    near.add(kind.length, x, y, z)
    pos.push(x, y, z); nor.push(nx, ny, nz); size.push(h); kind.push(k); edge.push(e); at.push(t); vertex.push(v)
    return true
  }
  const onVertex = new Uint8Array(vertexCount)
  const corner = (v: number, apart: number): void => {
    if (onVertex[v]) return
    nx = vertexNormals[v * 3]; ny = vertexNormals[v * 3 + 1]; nz = vertexNormals[v * 3 + 2]
    if (place(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], sizeAt(v), apart, KIND.CORNER, -1, 0, v)) onVertex[v] = 1
  }

  // The clean lines: first their ends, in the order of the corners of the model, then their steps.
  const clean = new Uint8Array(chains), ragged = new Uint8Array(chains), end = new Uint8Array(vertexCount)
  for (let c = 0; c < chains; c++) {
    if (scaled.kind[c] === RAGGED) ragged[c] = 1
    if (scaled.kind[c] !== CLEAN) continue
    clean[c] = 1
    if (!lines.chainClosed[c]) end[chainVertices[chainStart[c]]] = end[chainVertices[chainStart[c + 1] - 1]] = 1
  }
  for (const v of lines.corners) if (end[v]) corner(v, T.HOLD_NEAR)
  for (let c = 0; c < chains; c++) {
    if (!clean[c]) continue
    const from = chainStart[c], entries = chainStart[c + 1] - from, closed = lines.chainClosed[c] === 1
    const parts = closed ? entries : entries - 1
    if (parts < 1) continue
    // Along the chain in sides of a square: a hold stands at every whole step of the whole divided evenly.
    const sum = new Float64Array(parts + 1)
    for (let s = 0; s < parts; s++) {
      const a = chainVertices[from + s], b = chainVertices[from + ((s + 1) % entries)]
      const length = Math.hypot(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2])
      const h = (sizeAt(a) + sizeAt(b)) / 2
      sum[s + 1] = sum[s] + (h > 0 ? length / h : 0)
    }
    const total = sum[parts], steps = Math.max(closed ? 3 : 1, Math.round(total))
    if (!(total > 0)) continue
    for (let k = closed ? 0 : 1, s = 0; k < steps; k++) {
      const want = (k * total) / steps
      while (s < parts - 1 && sum[s + 1] < want) s++
      const t = sum[s + 1] > sum[s] ? Math.min(1, Math.max(0, (want - sum[s]) / (sum[s + 1] - sum[s]))) : 0
      const a = chainVertices[from + s], b = chainVertices[from + ((s + 1) % entries)], e = chainEdges[from + s]
      // The mean of the faces on the edge.
      nx = 0; ny = 0; nz = 0
      for (let side = 0; side < 2; side++) {
        const f = edges.triangles[e * 2 + side]
        if (f >= 0) { nx += faceNormals[f * 3]; ny += faceNormals[f * 3 + 1]; nz += faceNormals[f * 3 + 2] }
      }
      const l = Math.hypot(nx, ny, nz) || 1
      nx /= l; ny /= l; nz /= l
      place(P[a * 3] + t * (P[b * 3] - P[a * 3]), P[a * 3 + 1] + t * (P[b * 3 + 1] - P[a * 3 + 1]),
        P[a * 3 + 2] + t * (P[b * 3 + 2] - P[a * 3 + 2]), sizeAt(a) + t * (sizeAt(b) - sizeAt(a)), T.HOLD_NEAR,
        KIND.LINE, e, a === edges.vertices[e * 2] ? t : 1 - t, -1)
    }
  }

  // The ragged lines: which vertices follow which along them.
  const degree = new Uint32Array(vertexCount + 1)
  let links = 0
  for (let c = 0; c < chains; c++) {
    if (!ragged[c]) continue
    for (let j = chainStart[c], last = chainStart[c + 1] - (lines.chainClosed[c] ? 0 : 1); j < last; j++) {
      const b = j + 1 < chainStart[c + 1] ? chainVertices[j + 1] : chainVertices[chainStart[c]]
      degree[chainVertices[j]]++; degree[b]++; links += 2
    }
  }
  if (links > 0) {
    const start = new Uint32Array(vertexCount + 1), list = new Uint32Array(links)
    for (let v = 0; v < vertexCount; v++) start[v + 1] = start[v] + degree[v]
    const fill = start.slice(0, vertexCount)
    for (let c = 0; c < chains; c++) {
      if (!ragged[c]) continue
      for (let j = chainStart[c], last = chainStart[c + 1] - (lines.chainClosed[c] ? 0 : 1); j < last; j++) {
        const a = chainVertices[j], b = j + 1 < chainStart[c + 1] ? chainVertices[j + 1] : chainVertices[chainStart[c]]
        list[fill[a]++] = b; list[fill[b]++] = a
      }
    }
    // Along each ragged line, from the holds that stand on it; a line without one, from its vertex of lowest id.
    const queue = new Uint32Array(links), seen = new Uint8Array(vertexCount)
    let head = 0, tail = 0
    const walk = (): void => {
      while (head < tail) {
        const v = queue[head++]
        corner(v, T.HOLD_APART)
        for (let k = start[v]; k < start[v + 1]; k++) {
          const w = list[k]
          if (!seen[w]) { seen[w] = 1; queue[tail++] = w }
        }
      }
    }
    for (let v = 0; v < vertexCount; v++) if (degree[v] > 0 && onVertex[v]) { seen[v] = 1; queue[tail++] = v }
    walk()
    for (let v = 0; v < vertexCount; v++) {
      if (degree[v] === 0 || seen[v]) continue
      seen[v] = 1; queue[tail++] = v
      walk()
    }
  }

  const count = kind.length, positions = Float32Array.from(pos), sizes = Float32Array.from(size), grid = new PointGrid()
  let widest = 0
  for (let i = 0; i < count; i++) if (sizes[i] > widest) widest = sizes[i]
  grid.build(positions, count, widest > 0 ? T.REACH * widest : 1)
  return {
    count, positions, normals: Float32Array.from(nor), sizes, kinds: Uint8Array.from(kind),
    edge: Int32Array.from(edge), at: Float32Array.from(at), vertex: Int32Array.from(vertex), grid,
  }
}

const hit = new SurfaceHit()

/** Puts sphere i where the last query ended, and reads there how its square is turned and how large it is. */
function land(ctx: RunContext, cloud: Cloud, i: number): void {
  const o = i * 3, p = cloud.positions, n = cloud.normals, { field } = ctx, spacing = ctx.sizing.spacing
  p[o] = hit.x; p[o + 1] = hit.y; p[o + 2] = hit.z
  n[o] = hit.nx; n[o + 1] = hit.ny; n[o + 2] = hit.nz
  const t = hit.triangle * 3, a = field.indices[t], b = field.indices[t + 1], c = field.indices[t + 2]
  cloud.triangles[i] = hit.triangle
  const axes = cloud.axes, wx = axes[o], wy = axes[o + 1], wz = axes[o + 2]
  readCross(field, ctx.cross, hit, hit.nx, hit.ny, hit.nz, axes, o)
  // A cross has four arms, and any of them may be read. The square keeps the one that it had: its sides are
  // numbered from it, and what a side is connected to must not go to another side when the sphere moves.
  const ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
  const vx = hit.ny * uz - hit.nz * uy, vy = hit.nz * ux - hit.nx * uz, vz = hit.nx * uy - hit.ny * ux
  const along = wx * ux + wy * uy + wz * uz, across = wx * vx + wy * vy + wz * vz
  if (Math.abs(along) >= Math.abs(across)) {
    if (along < 0) { axes[o] = -ux; axes[o + 1] = -uy; axes[o + 2] = -uz }
  } else {
    const f = across < 0 ? -1 : 1
    axes[o] = f * vx; axes[o + 1] = f * vy; axes[o + 2] = f * vz
  }
  const size = cloud.scale * (hit.u * spacing[a] + hit.v * spacing[b] + hit.w * spacing[c])
  if (size > 0) cloud.sizes[i] = size
}

/** Moves sphere i to the place on the surface nearest to (x, y, z), on the side that it is on, and reads there how
 *  its square is turned and how large it is. False, and nothing moved, if there is no such place. */
export function moveSphere(ctx: RunContext, cloud: Cloud, i: number, x: number, y: number, z: number): boolean {
  const o = i * 3, n = cloud.normals
  if (!ctx.field.closestFacing(x, y, z, n[o], n[o + 1], n[o + 2], hit, FACING)) return false
  land(ctx, cloud, i)
  return true
}

/** What the simulation keeps beside the cloud. */
export class Fluid {
  /** Per sphere: 0 or more once it is in the film; -1 for a sphere that is still loose, where its vertex is. */
  age: Int32Array
  loose: number
  /** The round in which the film had set; 0 before. */
  whole = 0
  /** Four per sphere, one per side of its square (along its axis, along normal x axis, and against the two): the
   *  sphere that the side is connected to, FREE, or EDGE where the model ends there. */
  link: Int32Array
  /** Four per sphere: which side of that sphere it is connected to. */
  back: Uint8Array
  /** Four per sphere: how long the connection on that side wants to be, as a part of the size of the two squares. It
   *  is 1 unless the film made room for a whole number of squares there. On a side at an end of the model: how far
   *  the square reaches on that side, in the same measure. */
  rest: Float32Array
  /** Per sphere: the ring of the film that it joined in. */
  joined: Int32Array
  /** Spheres that were made for a place that no loose sphere was near, and spheres that no place was left for. */
  added = 0
  dropped = 0
  constructor(count: number) {
    this.age = new Int32Array(count).fill(-1)
    this.link = new Int32Array(count * 4).fill(FREE)
    this.back = new Uint8Array(count * 4)
    this.rest = new Float32Array(count * 4).fill(1)
    this.joined = new Int32Array(count)
    this.loose = count
  }
  /** Room for `count` spheres: those that are there keep what they have, new ones are loose and connected to nothing. */
  resize(count: number): void {
    const before = this.age.length
    if (count <= before) return
    const room = Math.max(count, Math.ceil(before * 1.25) + 256)
    const age = new Int32Array(room).fill(-1)
    const link = new Int32Array(room * 4).fill(FREE), back = new Uint8Array(room * 4), joined = new Int32Array(room)
    const rest = new Float32Array(room * 4).fill(1)
    age.set(this.age); link.set(this.link); back.set(this.back); joined.set(this.joined); rest.set(this.rest)
    this.age = age; this.link = link; this.back = back; this.joined = joined; this.rest = rest
  }
}

/** The film as it is: the four anchors of every sphere, the corners of its square, each on the surface of the model
 *  or on the hold that it is near. Counter-clockwise seen from outside, from the corner along both axes. */
export interface Film {
  anchors: Float32Array                 // 12 per sphere: xyz of four anchors
  held: Int32Array                      // 4 per sphere: the hold that the anchor is on, or -1
  knot: Int32Array                      // 4 per sphere: which anchor it is; spheres connected around a corner share one
  knots: number                         // how many there are
}
