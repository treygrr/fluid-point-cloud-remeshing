// The places of the plan (docs/DESIGN.md, section 2.9): where the rows of cubes are to stand. One growth lays them
// at the spacing c x h: first every held cube where it is, then the corners and the lines, and from those a front
// that steps one size along the two axes of every place it has, until the surface is full. A part that no front
// reached starts where its rows are most regular, and what is still open after that at samples of the surface.
//
// A place is laid only where a candidate is near, so the rows stop at the border of a gap that was not filled.
import { SurfaceHit } from '../source'
import { K, KIND, type Cloud, type RunContext } from './contract'
import { readCross, singularTriangles } from './cross'
import { PointGrid } from './grid'

/** The stage that the plan reports while it works. */
export const PLANNING = 'Planning Rows'

const FACING = { minDot: K.COMPATIBLE } as const
/** A growth gives way to other work after about this many questions to the surface. */
const BATCH = 100000
/** A growth that has laid this many times the places asked for has run away, and is stopped. */
const RUNAWAY = 4

/** The places of one growth: a table like the cloud's, a row per place. */
export class Places {
  count = 0
  readonly scale: number                // c of the growth: sizes hold c x h
  positions = new Float32Array(0)       // xyz, on the surface
  normals = new Float32Array(0)         // 9 per place: up to three unit normals
  sideCount = new Uint8Array(0)         // how many of them
  axes = new Float32Array(0)            // 9 per place: for each normal a unit tangent, one axis of the rows there
  kinds = new Uint8Array(0)             // KIND: FREE for a place on a face, LINE, CORNER, or HELD for a held cube
  sizes = new Float32Array(0)           // c x h at the place, model units
  edges = new Int32Array(0)             // the model edge of a LINE place, else -1
  at = new Float32Array(0)              // where on it, 0 at the vertex of lower id to 1
  vertices = new Int32Array(0)          // the model vertex of a CORNER place, else -1
  triangles = new Int32Array(0)         // the triangle of F under the place, -1 if not known
  cubes = new Int32Array(0)             // the cube that takes it, -1 while it has none
  private capacity = 0

  constructor(scale: number) {
    this.scale = scale
  }

  /** Appends a place of one normal that lies on no line and has no cube, and returns its row. The columns are
   *  replaced when the table grows: a reference taken before is stale afterwards. */
  add(kind: number, x: number, y: number, z: number, size: number): number {
    if (this.count === this.capacity) this.reserve(Math.max(256, this.capacity * 2))
    const row = this.count++, o = row * 3
    this.positions[o] = x; this.positions[o + 1] = y; this.positions[o + 2] = z
    this.normals.fill(0, row * 9, row * 9 + 9)
    this.axes.fill(0, row * 9, row * 9 + 9)
    this.sideCount[row] = 1
    this.kinds[row] = kind
    this.sizes[row] = size
    this.edges[row] = -1
    this.at[row] = 0
    this.vertices[row] = -1
    this.triangles[row] = -1
    this.cubes[row] = -1
    return row
  }

  /** Writes normal k of a place, and the axis that goes with it. */
  side(row: number, k: number, nx: number, ny: number, nz: number, ux: number, uy: number, uz: number): void {
    const o = row * 9 + k * 3
    this.normals[o] = nx; this.normals[o + 1] = ny; this.normals[o + 2] = nz
    this.axes[o] = ux; this.axes[o + 1] = uy; this.axes[o + 2] = uz
    if (k >= this.sideCount[row]) this.sideCount[row] = k + 1
  }

  /** Does a normal lie on the same side of the model as one of the normals of a place? */
  faces(row: number, nx: number, ny: number, nz: number): boolean {
    const n = this.normals
    for (let o = row * 9, end = o + this.sideCount[row] * 3; o < end; o += 3) {
      if (n[o] * nx + n[o + 1] * ny + n[o + 2] * nz > K.COMPATIBLE) return true
    }
    return false
  }

  private reserve(rows: number): void {
    const keep = this.count
    const grown = <T extends Float32Array | Int32Array | Uint8Array>(old: T, width: number): T => {
      const next = new (old.constructor as new (length: number) => T)(rows * width)
      next.set(old.subarray(0, keep * width))
      return next
    }
    this.positions = grown(this.positions, 3); this.normals = grown(this.normals, 9)
    this.sideCount = grown(this.sideCount, 1); this.axes = grown(this.axes, 9); this.kinds = grown(this.kinds, 1)
    this.sizes = grown(this.sizes, 1); this.edges = grown(this.edges, 1); this.at = grown(this.at, 1)
    this.vertices = grown(this.vertices, 1); this.triangles = grown(this.triangles, 1)
    this.cubes = grown(this.cubes, 1)
    this.capacity = rows
  }
}

/** The number in the middle of the first `count` of `values` when they are sorted. */
function median(values: Float32Array, count: number): number {
  return count > 0 ? values.slice(0, count).sort()[count >> 1] : 0
}

/** Lays the places of a run, one growth after another. What does not depend on the scale of a growth is made once:
 *  the grid over the candidates, the corners with their normals, and the lines cut into the parts over which the
 *  spacing changes evenly. */
export class PlaceLayer {
  private readonly ctx: RunContext
  private readonly cloud: Cloud
  private readonly target: number               // T: the places the spacing asks for
  private readonly cell: number                 // the side of a typical cube at scale 1
  private readonly near = new PointGrid()       // over the candidates
  private readonly grid = new PointGrid()       // over the places of the growth in hand
  private readonly heldOn: Uint8Array           // per model vertex: 1 = a held cube started on it
  private readonly calm: Uint32Array            // vertices of F where a front starts best, one per part at most

  // The corners: up to three face normals each, and for each normal the axis of the face beside the corner.
  private readonly cornerSides: Uint8Array
  private readonly cornerNormals: Float32Array  // 9 per corner
  private readonly cornerAxes: Float32Array     // 9 per corner

  // The lines, cut where F cuts their edges: chain c is parts partStart[c] .. partStart[c + 1] - 1, in its order.
  private readonly partStart: Uint32Array
  private readonly partEdge: Uint32Array        // the model edge a part lies on
  private readonly partFrom: Float64Array       // where on that edge it begins and ends, going along the chain
  private readonly partTo: Float64Array
  private readonly partSize: Float64Array       // 2 per part: h where it begins and where it ends
  private readonly partSum: Float64Array        // the integral of ds / h along the chain, up to the end of the part

  // The growth in hand.
  private places = new Places(1)
  private scale = 1
  private front = 0                             // the first place that has not laid its neighbours yet
  private limit = 0                             // the most places a growth may lay
  private work = 0                              // questions to the surface since the growth last gave way
  private hit = new SurfaceHit()
  private spare = new SurfaceHit()
  private readonly frame = new Float64Array(3)

  // What a question to one of the grids is about, and its answer.
  private qx = 0; private qy = 0; private qz = 0
  private nx = 0; private ny = 0; private nz = 0
  private ux = 0; private uy = 0; private uz = 0
  private vx = 0; private vy = 0; private vz = 0
  private reach = 0
  private found = false
  private sumA = 0; private sumB = 0; private sumW = 0

  constructor(ctx: RunContext, cloud: Cloud) {
    this.ctx = ctx
    this.cloud = cloud
    this.target = Math.max(1, ctx.sizing.fit)
    const { source, candidates, lines, field, sizing } = ctx
    const middle = median(cloud.sizes, cloud.count)
    this.cell = middle > 0 && Number.isFinite(middle) ? middle : K.FIELD_EDGE * source.diagonal
    this.near.build(candidates.positions, candidates.count, K.COUNTS * this.cell)

    this.heldOn = new Uint8Array(candidates.modelVertices)
    for (let i = 0; i < cloud.count; i++) {
      if (cloud.kinds[i] === KIND.HELD && cloud.origins[i] < candidates.modelVertices) this.heldOn[cloud.origins[i]] = 1
    }
    this.calm = this.calmStarts()

    // The triangles at every corner, corner after corner.
    const corners = lines.corners, indices = source.indices
    const cornerOf = new Int32Array(source.vertexCount).fill(-1)
    for (let c = 0; c < corners.length; c++) cornerOf[corners[c]] = c
    const start = new Uint32Array(corners.length + 2)
    for (let i = 0; i < indices.length; i++) if (cornerOf[indices[i]] >= 0) start[cornerOf[indices[i]] + 2]++
    for (let c = 0; c < corners.length; c++) start[c + 2] += start[c + 1]
    const around = new Uint32Array(start[corners.length + 1])
    for (let i = 0; i < indices.length; i++) {
      if (cornerOf[indices[i]] >= 0) around[start[cornerOf[indices[i]] + 1]++] = (i / 3) | 0
    }
    this.cornerSides = new Uint8Array(corners.length)
    this.cornerNormals = new Float32Array(corners.length * 9)
    this.cornerAxes = new Float32Array(corners.length * 9)
    for (let c = 0; c < corners.length; c++) this.readCorner(c, around, start[c], start[c + 1])

    // The lines. Along a part h changes evenly from one vertex of F to the next, and is taken at its middle.
    const { edges, positions: p } = source, spacing = sizing.spacing
    const chains = lines.chainStart.length - 1
    let parts = 0
    const edgesOf = (c: number): number => lines.chainStart[c + 1] - lines.chainStart[c] - (lines.chainClosed[c] ? 0 : 1)
    for (let c = 0; c < chains; c++) {
      for (let k = 0, i = lines.chainStart[c]; k < edgesOf(c); k++, i++) parts += field.edgeSegments[lines.chainEdges[i]]
    }
    this.partStart = new Uint32Array(chains + 1)
    this.partEdge = new Uint32Array(parts)
    this.partFrom = new Float64Array(parts); this.partTo = new Float64Array(parts)
    this.partSize = new Float64Array(parts * 2); this.partSum = new Float64Array(parts)
    let part = 0
    for (let c = 0; c < chains; c++) {
      let sum = 0
      for (let k = 0, i = lines.chainStart[c]; k < edgesOf(c); k++, i++) {
        const e = lines.chainEdges[i], lo = edges.vertices[e * 2], hi = edges.vertices[e * 2 + 1]
        const cuts = field.edgeSegments[e], forward = lines.chainVertices[i] === lo
        const length = Math.hypot(p[hi * 3] - p[lo * 3], p[hi * 3 + 1] - p[lo * 3 + 1], p[hi * 3 + 2] - p[lo * 3 + 2])
        // Point j of the edge, counted from its vertex of lower id, as a vertex of F.
        const vertex = (j: number): number => (j === 0 ? lo : j === cuts ? hi : field.edgeStart[e] + j - 1)
        for (let s = 0; s < cuts; s++, part++) {
          const from = forward ? s : cuts - s, to = forward ? s + 1 : cuts - s - 1
          const h0 = spacing[vertex(from)], h1 = spacing[vertex(to)]
          this.partEdge[part] = e
          this.partFrom[part] = from / cuts; this.partTo[part] = to / cuts
          this.partSize[part * 2] = h0; this.partSize[part * 2 + 1] = h1
          sum += length / cuts / ((h0 + h1) / 2)
          this.partSum[part] = sum
        }
      }
      this.partStart[c + 1] = part
    }
  }

  /** The held cubes as places and nothing else: the plan of a cloud in which no cube is free to move. */
  held(): Places {
    const places = this.places = new Places(1)
    this.scale = 1
    this.layHeld(false)
    return places
  }

  /** One growth at the scale c: every place of the surface at the spacing c x h. It yields while it works. */
  *grow(scale: number): Generator<string, Places> {
    const places = this.places = new Places(scale)
    this.scale = scale
    this.front = 0
    this.work = 0
    this.limit = RUNAWAY * this.target + 1024
    this.grid.build(places.positions, 0, K.REACH * scale * this.cell)
    this.layHeld(true)
    // The held cubes stand first in the table, and lay their neighbours last of all that the front starts from: the
    // rows come from the lines and from where they are most regular, and stop at the held cubes.
    const held = places.count
    this.front = held
    this.layCorners()
    this.layLines()
    yield* this.advance()

    // Starts: what no front has reached begins where its rows are most regular, and then at the samples of the
    // surface in their order. The front runs empty after every start.
    const { source, field } = this.ctx, calm = this.calm, p = field.positions, normals = field.vertexNormals
    for (let k = 0; k < calm.length && places.count < this.limit; k++) {
      const o = calm[k] * 3
      if (this.start(p[o], p[o + 1], p[o + 2], normals[o], normals[o + 1], normals[o + 2])) yield* this.advance()
    }
    for (let q = 0; q < held && places.count < this.limit; q++) {
      this.expand(q)
      if (this.work >= BATCH) { this.work = 0; yield PLANNING }
    }
    yield* this.advance()
    const samples = source.samples(K.START_SAMPLES * this.target), at = samples.positions, n = samples.normals
    for (let k = 0; k < samples.count && places.count < this.limit; k++) {
      const o = k * 3
      if (++this.work >= BATCH) { this.work = 0; yield PLANNING }
      if (this.start(at[o], at[o + 1], at[o + 2], n[o], n[o + 1], n[o + 2])) yield* this.advance()
    }
    return places
  }

  /** A start: the point of the surface nearest to (x, y, z) that faces the normal becomes a place on a face, if no
   *  place is in its square yet and a candidate is near. Says whether it did. */
  private start(x: number, y: number, z: number, nx: number, ny: number, nz: number): boolean {
    const { field, cross } = this.ctx, hit = this.hit
    if (!field.closestFacing(x, y, z, nx, ny, nz, hit, FACING)) return false
    const size = this.scale * this.spacingAt(hit)
    if (!(size > 0)) return false
    readCross(field, cross, hit, hit.nx, hit.ny, hit.nz, this.frame, 0)
    if (this.taken(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, K.START_TAKEN * size)) return false
    if (!this.counts(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, size)) return false
    this.addFace(size)
    return true
  }

  /** Where a front starts best on a part that has no line to start from: per connected part of F, the vertex that
   *  lies furthest from the singular triangles of the cross field, counted in sides of a cube along the edges of F
   *  (of equals the lower vertex). Around a singular triangle the rows spread. A front that starts beside one lays
   *  rows that drift up to 1.7 sides apart before one more fits between them, and the part gets too few places; a
   *  front that starts far from all of them lays whole rows, which meet where rows end, and of two that come too
   *  close there one is left out. A part without a singular triangle has no such vertex. */
  private calmStarts(): Uint32Array {
    const { field, cross, sizing } = this.ctx, { indices, adjStart, adj, adjLength } = field
    const vertices = field.vertexCount, spacing = sizing.spacing
    const singular = singularTriangles(field, cross)
    if (singular.length === 0) return new Uint32Array(0)
    const far = new Float64Array(vertices).fill(Infinity)
    for (let i = 0; i < singular.length; i++) {
      for (let k = 0; k < 3; k++) far[indices[singular[i] * 3 + k]] = 0
    }

    // A heap of the vertices that are reached and not done, the nearest on top; `where` is the place of each in it.
    const heap = new Int32Array(vertices), where = new Int32Array(vertices).fill(-1)
    let size = 0
    const before = (a: number, b: number): boolean => far[a] < far[b] || (far[a] === far[b] && a < b)
    const up = (at: number): void => {
      const v = heap[at]
      while (at > 0) {
        const above = (at - 1) >> 1
        if (!before(v, heap[above])) break
        heap[at] = heap[above]; where[heap[at]] = at
        at = above
      }
      heap[at] = v; where[v] = at
    }
    const down = (at: number): void => {
      const v = heap[at]
      for (;;) {
        let child = 2 * at + 1
        if (child >= size) break
        if (child + 1 < size && before(heap[child + 1], heap[child])) child++
        if (!before(heap[child], v)) break
        heap[at] = heap[child]; where[heap[at]] = at
        at = child
      }
      heap[at] = v; where[v] = at
    }
    for (let x = 0; x < vertices; x++) if (far[x] === 0) { heap[size] = x; up(size++) }
    const done = new Uint8Array(vertices)
    while (size > 0) {
      const v = heap[0], last = heap[--size]
      done[v] = 1
      if (size > 0) { heap[0] = last; down(0) }
      for (let i = adjStart[v]; i < adjStart[v + 1]; i++) {
        const u = adj[i], side = (spacing[v] + spacing[u]) / 2
        if (done[u] === 1 || !(side > 0)) continue
        const d = far[v] + adjLength[i] / side
        if (!(d < far[u])) continue
        const fresh = far[u] === Infinity
        far[u] = d
        if (fresh) { heap[size] = u; up(size++) } else up(where[u])
      }
    }

    // The parts of F, each gone through from its lowest vertex, and in each the vertex that lies furthest.
    const seen = new Uint8Array(vertices), queue = new Uint32Array(vertices), found: number[] = []
    for (let first = 0; first < vertices; first++) {
      if (seen[first]) continue
      let head = 0, tail = 0, best = -1
      seen[first] = 1
      queue[tail++] = first
      while (head < tail) {
        const v = queue[head++]
        if (far[v] < Infinity && (best < 0 || far[v] > far[best] || (far[v] === far[best] && v < best))) best = v
        for (let i = adjStart[v]; i < adjStart[v + 1]; i++) {
          const u = adj[i]
          if (!seen[u]) { seen[u] = 1; queue[tail++] = u }
        }
      }
      if (best >= 0 && far[best] > 0) found.push(best)
    }
    return Uint32Array.from(found)
  }

  /** The front: every place that has not done so yet lays its neighbours, in the order the places were made. */
  private *advance(): Generator<string, void> {
    const places = this.places
    while (this.front < places.count && places.count < this.limit) {
      this.expand(this.front++)
      if (this.work >= BATCH) { this.work = 0; yield PLANNING }
    }
  }

  /** h at a hit on F: read from the three vertices of its triangle with their weights. */
  private spacingAt(hit: SurfaceHit): number {
    const { indices } = this.ctx.field, spacing = this.ctx.sizing.spacing, o = hit.triangle * 3
    return hit.u * spacing[indices[o]] + hit.v * spacing[indices[o + 1]] + hit.w * spacing[indices[o + 2]]
  }

  /** Is a place that faces the normal n inside the square of half side r around the point? The square lies along
   *  the axis in `frame` and the axis at right angles to it. */
  private taken(x: number, y: number, z: number, nx: number, ny: number, nz: number, r: number): boolean {
    const [ux, uy, uz] = this.frame
    this.qx = x; this.qy = y; this.qz = z
    this.nx = nx; this.ny = ny; this.nz = nz
    this.ux = ux; this.uy = uy; this.uz = uz
    this.vx = ny * uz - nz * uy; this.vy = nz * ux - nx * uz; this.vz = nx * uy - ny * ux
    this.reach = r
    this.found = false
    this.grid.around(x, y, z, 1.5 * r, this.inSquare)
    return this.found
  }

  private readonly inSquare = (row: number): boolean => {
    const p = this.places.positions, o = row * 3, r = this.reach
    const dx = p[o] - this.qx, dy = p[o + 1] - this.qy, dz = p[o + 2] - this.qz
    if (dx * dx + dy * dy + dz * dz >= 2.25 * r * r) return false
    if (!this.places.faces(row, this.nx, this.ny, this.nz)) return false
    if (Math.abs(dx * this.ux + dy * this.uy + dz * this.uz) >= r) return false
    if (Math.abs(dx * this.vx + dy * this.vy + dz * this.vz) >= r) return false
    return this.found = true
  }

  /** Is a candidate that faces the normal n near enough to a point where the cubes have the side `size`? */
  private counts(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number): boolean {
    this.qx = x; this.qy = y; this.qz = z
    this.nx = nx; this.ny = ny; this.nz = nz
    this.reach = K.COUNTS * size
    this.found = false
    this.near.around(x, y, z, this.reach, this.isNear)
    return this.found
  }

  private readonly isNear = (candidate: number): boolean => {
    const { positions: p, normals: n } = this.ctx.candidates, o = candidate * 3
    const dx = p[o] - this.qx, dy = p[o + 1] - this.qy, dz = p[o + 2] - this.qz
    if (dx * dx + dy * dy + dz * dz > this.reach * this.reach) return false
    if (n[o] * this.nx + n[o + 1] * this.ny + n[o + 2] * this.nz <= K.COMPATIBLE) return false
    return this.found = true
  }

  /** One vote of the lattice (section 2.10) at full step for the point in `hit`, whose axis is in `frame`: the
   *  places around it say where their rows would have it, and it goes there and back onto the surface. s is the
   *  side of the lattice there. */
  private fit(s: number): void {
    const hit = this.hit, [ux, uy, uz] = this.frame, { nx, ny, nz } = hit
    this.qx = hit.x; this.qy = hit.y; this.qz = hit.z
    this.nx = nx; this.ny = ny; this.nz = nz
    this.ux = ux; this.uy = uy; this.uz = uz
    const vx = this.vx = ny * uz - nz * uy, vy = this.vy = nz * ux - nx * uz, vz = this.vz = nx * uy - ny * ux
    this.reach = s
    this.sumA = this.sumB = this.sumW = 0
    this.grid.around(hit.x, hit.y, hit.z, K.REACH * s, this.vote)
    if (!(this.sumW > 0)) return
    let a = this.sumA / this.sumW, b = this.sumB / this.sumW
    const length = Math.hypot(a, b), most = K.MOVE_CAP * s
    if (length > most) { a *= most / length; b *= most / length }
    this.work++
    const moved = this.ctx.field.closestFacing(
      hit.x + a * ux + b * vx, hit.y + a * uy + b * vy, hit.z + a * uz + b * vz, nx, ny, nz, this.spare, FACING)
    if (moved) { this.hit = this.spare; this.spare = hit }
  }

  private readonly vote = (row: number): void => {
    const p = this.places.positions, o = row * 3, s = this.reach, R = K.REACH * s
    const dx = p[o] - this.qx, dy = p[o + 1] - this.qy, dz = p[o + 2] - this.qz, r2 = dx * dx + dy * dy + dz * dz
    if (r2 >= R * R || !this.places.faces(row, this.nx, this.ny, this.nz)) return
    const a = (dx * this.ux + dy * this.uy + dz * this.uz) / s, b = (dx * this.vx + dy * this.vy + dz * this.vz) / s
    let ta = Math.round(a), tb = Math.round(b)
    if (ta === 0 && tb === 0) {
      if (Math.abs(a) >= Math.abs(b)) ta = a >= 0 ? 1 : -1
      else tb = b >= 0 ? 1 : -1
    }
    const w = (1 - r2 / (R * R)) ** 2
    this.sumA += w * (a - ta) * s; this.sumB += w * (b - tb) * s; this.sumW += w
  }

  /** Appends the point in `hit` as a place on a face, with the axis that the cross field has there. */
  private addFace(size: number): void {
    const hit = this.hit, places = this.places
    readCross(this.ctx.field, this.ctx.cross, hit, hit.nx, hit.ny, hit.nz, this.frame, 0)
    const row = places.add(KIND.FREE, hit.x, hit.y, hit.z, size)
    places.side(row, 0, hit.nx, hit.ny, hit.nz, this.frame[0], this.frame[1], this.frame[2])
    places.triangles[row] = hit.triangle
    this.enter(row)
  }

  private enter(row: number): void {
    const p = this.places.positions, o = row * 3
    this.grid.add(row, p[o], p[o + 1], p[o + 2])
  }

  /** A place lays its neighbours: one step of its size along each of its two axes, both ways, on every face it
   *  belongs to. A step is kept where it lands on the surface facing the same way, in no square that is taken, with
   *  a candidate near. */
  private expand(q: number): void {
    const { field, cross } = this.ctx, scale = this.scale
    const places = this.places, o = q * 3, size = places.sizes[q], sides = places.sideCount[q]
    const px = places.positions[o], py = places.positions[o + 1], pz = places.positions[o + 2]
    for (let k = 0; k < sides; k++) {
      const s = q * 9 + k * 3
      const nx = places.normals[s], ny = places.normals[s + 1], nz = places.normals[s + 2]
      const ux = places.axes[s], uy = places.axes[s + 1], uz = places.axes[s + 2]
      const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
      for (let way = 0; way < 4; way++) {
        const dx = way === 0 ? ux : way === 1 ? vx : way === 2 ? -ux : -vx
        const dy = way === 0 ? uy : way === 1 ? vy : way === 2 ? -uy : -vy
        const dz = way === 0 ? uz : way === 1 ? vz : way === 2 ? -uz : -vz
        this.work++
        if (!field.closestFacing(px + size * dx, py + size * dy, pz + size * dz, nx, ny, nz, this.hit, FACING)) continue
        // The step is the mean of the two sizes; the size at its far end is known only after landing there.
        const step = (size + scale * this.spacingAt(this.hit)) / 2
        if (!(step > 0)) continue
        if (Math.abs(step - size) > 0.001 * size) {
          this.work++
          if (!field.closestFacing(px + step * dx, py + step * dy, pz + step * dz, nx, ny, nz, this.hit, FACING)) continue
        }
        const hit = this.hit
        readCross(field, cross, hit, hit.nx, hit.ny, hit.nz, this.frame, 0)
        if (this.taken(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, K.TAKEN * step)) continue
        if (!this.counts(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, scale * this.spacingAt(hit))) continue
        this.fit(step)
        const landed = scale * this.spacingAt(this.hit)
        if (landed > 0) this.addFace(landed)
      }
    }
  }

  /** Every held cube is a place where it is, and holds itself. */
  private layHeld(intoGrid: boolean): void {
    const { cloud, places, scale } = this, p = cloud.positions, n = cloud.normals, u = cloud.axes
    for (let i = 0; i < cloud.count; i++) {
      if (cloud.kinds[i] !== KIND.HELD) continue
      const o = i * 3, row = places.add(KIND.HELD, p[o], p[o + 1], p[o + 2], scale * cloud.sizes[i])
      places.side(row, 0, n[o], n[o + 1], n[o + 2], u[o], u[o + 1], u[o + 2])
      places.triangles[row] = cloud.triangles[i]
      places.cubes[row] = i
      if (intoGrid) this.enter(row)
    }
  }

  /** A place on every corner of the lines, unless a held cube stands on that vertex. */
  private layCorners(): void {
    const { places, scale } = this, { lines, source, sizing } = this.ctx, p = source.positions
    const normals = this.cornerNormals, axes = this.cornerAxes
    for (let c = 0; c < lines.corners.length; c++) {
      const v = lines.corners[c], o = v * 3, size = scale * sizing.spacing[v]
      if (this.heldOn[v] || this.cornerSides[c] === 0 || !(size > 0)) continue
      const row = places.add(KIND.CORNER, p[o], p[o + 1], p[o + 2], size)
      for (let k = 0, s = c * 9; k < this.cornerSides[c]; k++, s += 3) {
        places.side(row, k, normals[s], normals[s + 1], normals[s + 2], axes[s], axes[s + 1], axes[s + 2])
      }
      places.vertices[row] = v
      this.enter(row)
    }
  }

  /** The normals of a corner: of the faces around it up to three, each as far from the ones before as can be. And
   *  for each the axis of the cross field in the middle of the far edge of a triangle of F at the corner: the corner
   *  itself has no direction of its own. */
  private readCorner(c: number, around: Uint32Array, from: number, to: number): void {
    const { source, field, cross, lines } = this.ctx, faces = source.faceNormals, v = lines.corners[c]
    // The first triangle at the corner begins; then, twice, the face that is least like the ones chosen, if it lies
    // across a sharp edge from all of them.
    const chosen = [from < to ? around[from] : -1, -1, -1]
    let sides = from < to ? 1 : 0
    while (sides > 0 && sides < 3) {
      let best = -1, least: number = K.SHARP_COS
      for (let i = from; i < to; i++) {
        const t = around[i] * 3
        let like = -1
        for (let k = 0; k < sides; k++) {
          const s = chosen[k] * 3
          like = Math.max(like, faces[t] * faces[s] + faces[t + 1] * faces[s + 1] + faces[t + 2] * faces[s + 2])
        }
        if (like < least) { best = around[i]; least = like }
      }
      if (best < 0) break
      chosen[sides++] = best
    }
    this.cornerSides[c] = sides
    const hit = this.hit, positions = field.positions
    for (let k = 0; k < sides; k++) {
      const t = chosen[k], s = c * 9 + k * 3
      const nx = faces[t * 3], ny = faces[t * 3 + 1], nz = faces[t * 3 + 2]
      this.cornerNormals[s] = nx; this.cornerNormals[s + 1] = ny; this.cornerNormals[s + 2] = nz
      // The piece of the model triangle that has the corner, and in it the middle of the edge opposite the corner.
      let piece = -1, corner = 0
      for (let child = field.childStart[t]; child < field.childStart[t + 1] && piece < 0; child++) {
        for (let j = 0; j < 3; j++) if (field.indices[child * 3 + j] === v) { piece = child; corner = j }
      }
      if (piece < 0) {
        field.closest(source.positions[v * 3], source.positions[v * 3 + 1], source.positions[v * 3 + 2], hit)
      } else {
        const a = field.indices[piece * 3 + (corner + 1) % 3] * 3, b = field.indices[piece * 3 + (corner + 2) % 3] * 3
        hit.triangle = piece
        hit.u = corner === 0 ? 0 : 0.5; hit.v = corner === 1 ? 0 : 0.5; hit.w = corner === 2 ? 0 : 0.5
        hit.x = (positions[a] + positions[b]) / 2; hit.y = (positions[a + 1] + positions[b + 1]) / 2
        hit.z = (positions[a + 2] + positions[b + 2]) / 2
        hit.distance = 0
        hit.facing = true
      }
      hit.nx = nx; hit.ny = ny; hit.nz = nz
      readCross(field, cross, hit, nx, ny, nz, this.cornerAxes, s)
    }
  }

  /** Places along every chain at equal steps of the integral of ds / (c h): as many intervals as it has sizes, one
   *  at least, three on a closed chain. A place has the normals of the faces at its edge and the edge as its axis.
   *  It is kept where a candidate is near, unless on each of its faces a place is in its square already. */
  private layLines(): void {
    const { places, scale } = this, { lines, source } = this.ctx
    const { edges, positions: p, faceNormals: faces } = source
    const chains = this.partStart.length - 1
    for (let c = 0; c < chains; c++) {
      const first = this.partStart[c], last = this.partStart[c + 1]
      if (first === last) continue
      const total = this.partSum[last - 1], closed = lines.chainClosed[c] === 1
      if (!(total > 0) || !Number.isFinite(total)) continue
      const intervals = Math.max(closed ? 3 : 1, Math.round(total / scale))
      for (let j = closed ? 0 : 1, part = first; j < intervals; j++) {
        const want = (total * j) / intervals
        while (part < last - 1 && this.partSum[part] < want) part++
        const before = part === first ? 0 : this.partSum[part - 1], span = this.partSum[part] - before
        const t = span > 0 ? Math.min(1, Math.max(0, (want - before) / span)) : 0
        const e = this.partEdge[part], lo = edges.vertices[e * 2] * 3, hi = edges.vertices[e * 2 + 1] * 3
        const at = this.partFrom[part] + t * (this.partTo[part] - this.partFrom[part])
        const size = scale * (this.partSize[part * 2] + t * (this.partSize[part * 2 + 1] - this.partSize[part * 2]))
        if (!(size > 0)) continue
        const ex = p[hi] - p[lo], ey = p[hi + 1] - p[lo + 1], ez = p[hi + 2] - p[lo + 2], length = Math.hypot(ex, ey, ez)
        if (!(length > 0)) continue
        const x = Math.fround(p[lo] + ex * at), y = Math.fround(p[lo + 1] + ey * at), z = Math.fround(p[lo + 2] + ez * at)
        this.frame[0] = ex / length; this.frame[1] = ey / length; this.frame[2] = ez / length

        // The faces at the edge: one on a border, and one where the two lie in one plane.
        const a = edges.triangles[e * 2] * 3, b = edges.triangles[e * 2 + 1] * 3
        const two = b >= 0 && faces[a] * faces[b] + faces[a + 1] * faces[b + 1] + faces[a + 2] * faces[b + 2] < K.FLAT_DOT
        let near = this.counts(x, y, z, faces[a], faces[a + 1], faces[a + 2], size)
        let free = !this.taken(x, y, z, faces[a], faces[a + 1], faces[a + 2], K.TAKEN * size)
        if (two) {
          near ||= this.counts(x, y, z, faces[b], faces[b + 1], faces[b + 2], size)
          free ||= !this.taken(x, y, z, faces[b], faces[b + 1], faces[b + 2], K.TAKEN * size)
        }
        if (!near || !free) continue
        const [ux, uy, uz] = this.frame
        const row = places.add(KIND.LINE, x, y, z, size)
        places.side(row, 0, faces[a], faces[a + 1], faces[a + 2], ux, uy, uz)
        if (two) places.side(row, 1, faces[b], faces[b + 1], faces[b + 2], ux, uy, uz)
        places.edges[row] = e
        places.at[row] = at
        this.enter(row)
      }
    }
  }
}
