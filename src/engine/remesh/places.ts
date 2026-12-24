// The places of the plan (docs/DESIGN.md, section 2.9): where the rows of cubes are to stand. One growth lays them
// at the spacing c x h: first every held cube where it is, then the corners and the lines, and from those a front
// that steps one size along the two axes of every place it has, until the surface is full. A part that no front
// reached starts where its rows are most regular, and what is still open after that at samples of the surface.
//
// A place is laid only where a candidate is near, so the rows stop at the border of a gap that was not filled.
import { SurfaceHit } from '../source'
import { K, KIND, mirrorPlanes, type Cloud, type RunContext } from './contract'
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
  // Mirrored places: -1 for a place that has no image; else the place it is the image of, itself for that one.
  twinOf = new Int32Array(0)
  flips = new Uint8Array(0)             // of an image: the axes it is mirrored across, a bit each (1 x, 2 y, 4 z)
  onPlane = new Uint8Array(0)           // the mirror planes it was put on, a bit each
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
    this.twinOf[row] = -1
    this.flips[row] = 0
    this.onPlane[row] = 0
    return row
  }

  /** Appends a row of another table as it is, with no image, and returns its row here. */
  copy(from: Places, g: number): number {
    const o = g * 3, row = this.add(from.kinds[g], from.positions[o], from.positions[o + 1], from.positions[o + 2], from.sizes[g])
    this.normals.set(from.normals.subarray(g * 9, g * 9 + 9), row * 9)
    this.axes.set(from.axes.subarray(g * 9, g * 9 + 9), row * 9)
    this.sideCount[row] = from.sideCount[g]
    this.edges[row] = from.edges[g]
    this.at[row] = from.at[g]
    this.vertices[row] = from.vertices[g]
    this.triangles[row] = from.triangles[g]
    this.cubes[row] = from.cubes[g]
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
    this.cubes = grown(this.cubes, 1); this.twinOf = grown(this.twinOf, 1)
    this.flips = grown(this.flips, 1); this.onPlane = grown(this.onPlane, 1)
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
  private readonly planes: Float64Array | null  // the mirror planes of a symmetric cloud, NaN for an axis without
  /** A patch (an incremental run): where a new place may lie. null in a growth of the whole surface. */
  private inside: ((x: number, y: number, z: number) => boolean) | null = null

  // The corners: up to three face normals each, and for each normal the axis of the face beside the corner.
  private readonly cornerOf: Int32Array         // per model vertex: its corner, -1 for a vertex that is none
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

  /** `patching`: the layer is for patch() alone, and what only a growth of the whole surface needs is not made. */
  constructor(ctx: RunContext, cloud: Cloud, patching = false) {
    this.ctx = ctx
    this.cloud = cloud
    this.target = Math.max(1, ctx.sizing.fit)
    this.planes = mirrorPlanes(ctx.guides.mirror)
    const { source, candidates, lines, field, sizing } = ctx
    const middle = median(cloud.sizes, cloud.count)
    this.cell = middle > 0 && Number.isFinite(middle) ? middle : K.FIELD_EDGE * source.diagonal
    this.near.build(candidates.positions, candidates.count, K.COUNTS * this.cell)

    this.heldOn = new Uint8Array(candidates.modelVertices)
    for (let i = 0; i < cloud.count; i++) {
      if (cloud.kinds[i] === KIND.HELD && cloud.origins[i] < candidates.modelVertices) this.heldOn[cloud.origins[i]] = 1
    }
    this.calm = patching ? new Uint32Array(0) : this.calmStarts()

    // The triangles at every corner, corner after corner.
    const corners = lines.corners, indices = source.indices
    const cornerOf = new Int32Array(source.vertexCount).fill(-1)
    for (let c = 0; c < corners.length; c++) cornerOf[corners[c]] = c
    this.cornerOf = cornerOf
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
    this.laySeams()
    yield* this.advance()

    // Starts: what no front has reached begins where its rows are most regular, and then at the samples of the
    // surface in their order. The front runs empty after every start.
    const { field } = this.ctx, calm = this.calm, p = field.positions, normals = field.vertexNormals
    for (let k = 0; k < calm.length && places.count < this.limit; k++) {
      const o = calm[k] * 3
      if (this.start(p[o], p[o + 1], p[o + 2], normals[o], normals[o + 1], normals[o + 2])) yield* this.advance()
    }
    for (let q = 0; q < held && places.count < this.limit; q++) {
      this.expand(q)
      if (this.work >= BATCH) { this.work = 0; yield PLANNING }
    }
    yield* this.advance()
    yield* this.startAtSamples()
    return places
  }

  /** A growth of a part of the surface only, for an incremental run (section 2.13). The rows of the cloud from
   *  `fixedFrom` on stand where they are and are places that hold themselves: the rows at rest around the part, a
   *  row on a line or a corner with the normals of its faces. A new place is laid only where `inside` says so: where
   *  the rows were taken away. In that part the growth is the one of grow(): the held cubes, the corners, the lines,
   *  the front from those, then the front from the rows that stand around it, then the samples of the surface.
   *
   *  A line is laid between the rows that stand on it: between two of them that follow each other, or one of them
   *  and the end of the chain, as many intervals as there are sizes, at equal steps. A closed line without any row
   *  standing on it is laid as a whole.
   *
   *  The layer lays only patches from here on. */
  *patch(scale: number, fixedFrom: number, inside: (x: number, y: number, z: number) => boolean): Generator<string, Places> {
    const places = this.places = new Places(scale)
    const { cloud } = this, { lines, source, sizing } = this.ctx
    this.scale = scale
    this.front = 0
    this.work = 0
    this.inside = inside
    this.limit = RUNAWAY * this.target + 1024 + cloud.count
    this.grid.build(places.positions, 0, K.REACH * scale * this.cell)

    // The rows that stand: the held cubes of the part, as in any growth, and the rows around it as they are.
    const { edges, positions: model } = source
    const p = cloud.positions, n = cloud.normals, u = cloud.axes, sides = cloud.sides
    const cornerHas = new Uint8Array(lines.corners.length)
    for (let i = 0; i < cloud.count; i++) {
      const o = i * 3, kind = cloud.kinds[i], fixed = i >= fixedFrom
      if (!fixed && kind !== KIND.HELD) continue
      const e = cloud.lineEdge[i], corner = cloud.lineVertex[i] >= 0 ? this.cornerOf[cloud.lineVertex[i]] : -1
      let row: number
      if (fixed && kind === KIND.LINE && e >= 0 && e < edges.count && cloud.sideCount[i] > 0) {
        const lo = edges.vertices[e * 2] * 3, hi = edges.vertices[e * 2 + 1] * 3
        const ex = model[hi] - model[lo], ey = model[hi + 1] - model[lo + 1], ez = model[hi + 2] - model[lo + 2]
        const length = Math.hypot(ex, ey, ez) || 1
        row = places.add(KIND.LINE, p[o], p[o + 1], p[o + 2], cloud.sizes[i])
        for (let k = 0, s = i * 9; k < cloud.sideCount[i]; k++, s += 3) {
          places.side(row, k, sides[s], sides[s + 1], sides[s + 2], ex / length, ey / length, ez / length)
        }
        places.edges[row] = e
        places.at[row] = cloud.lineAt[i]
      } else if (fixed && kind === KIND.CORNER && corner >= 0 && cloud.sideCount[i] > 0) {
        row = places.add(KIND.CORNER, p[o], p[o + 1], p[o + 2], cloud.sizes[i])
        for (let k = 0, s = i * 9, a = corner * 9; k < cloud.sideCount[i]; k++, s += 3, a += 3) {
          places.side(row, k, sides[s], sides[s + 1], sides[s + 2],
            this.cornerAxes[a], this.cornerAxes[a + 1], this.cornerAxes[a + 2])
        }
        places.vertices[row] = cloud.lineVertex[i]
        cornerHas[corner] = 1
      } else {
        row = places.add(KIND.HELD, p[o], p[o + 1], p[o + 2], fixed ? cloud.sizes[i] : scale * cloud.sizes[i])
        places.side(row, 0, n[o], n[o + 1], n[o + 2], u[o], u[o + 1], u[o + 2])
      }
      places.triangles[row] = cloud.triangles[i]
      places.cubes[row] = i
      this.enter(row)
    }
    const standing = places.count

    // The corners of the part.
    for (let c = 0; c < lines.corners.length; c++) {
      const v = lines.corners[c], o = v * 3, size = scale * sizing.spacing[v]
      if (cornerHas[c] || this.heldOn[v] || this.cornerSides[c] === 0 || !(size > 0)) continue
      if (!inside(model[o], model[o + 1], model[o + 2])) continue
      const row = places.add(KIND.CORNER, model[o], model[o + 1], model[o + 2], size)
      for (let k = 0, s = c * 9; k < this.cornerSides[c]; k++, s += 3) {
        places.side(row, k, this.cornerNormals[s], this.cornerNormals[s + 1], this.cornerNormals[s + 2],
          this.cornerAxes[s], this.cornerAxes[s + 1], this.cornerAxes[s + 2])
      }
      places.vertices[row] = v
      this.enter(row)
    }

    // The lines of the part: per chain the rows that stand on it, by where they are along it.
    const chains = this.partStart.length - 1
    const chainOf = new Int32Array(edges.count).fill(-1), firstPart = new Int32Array(edges.count)
    for (let c = 0; c < chains; c++) {
      for (let part = this.partStart[c]; part < this.partStart[c + 1]; part++) {
        const e = this.partEdge[part]
        if (chainOf[e] < 0) { chainOf[e] = c; firstPart[e] = part }
      }
    }
    const anchors: number[][] = []
    for (let c = 0; c < chains; c++) anchors.push([])
    for (let g = 0; g < standing; g++) {
      const e = places.edges[g]
      if (places.kinds[g] !== KIND.LINE || e < 0 || chainOf[e] < 0) continue
      const c = chainOf[e], at = places.at[g], cuts = this.ctx.field.edgeSegments[e]
      for (let part = firstPart[e]; part < firstPart[e] + cuts; part++) {
        const from = this.partFrom[part], to = this.partTo[part]
        if (at < Math.min(from, to) || at > Math.max(from, to)) continue
        const before = part === this.partStart[c] ? 0 : this.partSum[part - 1]
        anchors[c].push(before + ((at - from) / (to - from)) * (this.partSum[part] - before))
        break
      }
    }
    for (let c = 0; c < chains; c++) {
      const first = this.partStart[c], last = this.partStart[c + 1]
      if (first === last) continue
      const total = this.partSum[last - 1], closed = lines.chainClosed[c] === 1
      if (!(total > 0) || !Number.isFinite(total)) continue
      const on = anchors[c].sort((a, b) => a - b)
      if (closed && on.length === 0) {
        // No row stands on the loop: it is laid as a whole, counted as in any growth.
        if (this.reaches(c, 0, total)) this.layLoop(c)
        continue
      }
      const stops = closed ? [...on, on[0] + total] : [0, ...on, total]
      for (let k = 0; k + 1 < stops.length; k++) {
        const from = stops[k], to = stops[k + 1]
        if (!(to - from > 1e-9 * total) || !this.reaches(c, from, to)) continue
        const intervals = Math.max(1, Math.round((to - from) / scale))
        for (let j = 1; j < intervals; j++) {
          const want = from + ((to - from) * j) / intervals
          this.linePlace(c, want >= total ? want - total : want)
        }
      }
    }

    this.laySeams()

    // The front: from the corners and the lines of the part first, then from the rows that stand.
    this.front = standing
    yield* this.advance()
    for (let q = 0; q < standing && places.count < this.limit; q++) {
      this.expand(q)
      if (this.work >= BATCH) { this.work = 0; yield PLANNING }
    }
    yield* this.advance()
    yield* this.startAtSamples()
    return places
  }

  /** Does the stretch of chain c between two places along it, as integrals of ds / h, pass through where new places
   *  may lie? It is asked at the middle of every part of the chain in the stretch. */
  private reaches(c: number, from: number, to: number): boolean {
    const inside = this.inside
    if (inside === null) return true
    const { edges, positions: p } = this.ctx.source, first = this.partStart[c], last = this.partStart[c + 1]
    const total = this.partSum[last - 1]
    for (let part = first; part < last; part++) {
      const before = part === first ? 0 : this.partSum[part - 1], after = this.partSum[part]
      // A stretch of a loop may run over its end: the part is asked as it lies, and one turn further.
      for (let turn = 0; turn <= (to > total ? 1 : 0); turn++) {
        const a = Math.max(from, before + turn * total), b = Math.min(to, after + turn * total)
        if (!(b > a)) continue
        const span = after - before, t = span > 0 ? ((a + b) / 2 - turn * total - before) / span : 0.5
        const at = this.partFrom[part] + t * (this.partTo[part] - this.partFrom[part])
        const e = this.partEdge[part], lo = edges.vertices[e * 2] * 3, hi = edges.vertices[e * 2 + 1] * 3
        if (inside(p[lo] + (p[hi] - p[lo]) * at, p[lo + 1] + (p[hi + 1] - p[lo + 1]) * at, p[lo + 2] + (p[hi + 2] - p[lo + 2]) * at)) {
          return true
        }
      }
    }
    return false
  }

  /** A closed chain laid as a whole in a patch: as layLines() lays it. */
  private layLoop(c: number): void {
    const first = this.partStart[c], last = this.partStart[c + 1], total = this.partSum[last - 1], scale = this.scale
    let intervals = Math.max(3, Math.round(total / scale))
    const crossing = this.planes ? this.crossing(c) : null
    if (crossing && crossing.planes > 1) intervals = Math.max(4, 2 * Math.round(total / scale / 2))
    for (let j = 0; j < intervals; j++) {
      let want = (total * j) / intervals
      if (crossing && crossing.at > 0) {
        want += crossing.at
        if (want >= total) want -= total
      }
      this.linePlace(c, want)
    }
  }

  /** A place on chain c where the integral of ds / h from its start is `want`, as layLines() lays one: kept where a
   *  candidate is near, unless on each of its faces a place is in its square already. In a patch, only where new
   *  places may lie. */
  private linePlace(c: number, want: number): void {
    const { places, scale } = this, { edges, positions: p, faceNormals: faces } = this.ctx.source
    const first = this.partStart[c], last = this.partStart[c + 1]
    let part = first
    while (part < last - 1 && this.partSum[part] < want) part++
    const before = part === first ? 0 : this.partSum[part - 1], span = this.partSum[part] - before
    const t = span > 0 ? Math.min(1, Math.max(0, (want - before) / span)) : 0
    const e = this.partEdge[part], lo = edges.vertices[e * 2] * 3, hi = edges.vertices[e * 2 + 1] * 3
    const at = this.partFrom[part] + t * (this.partTo[part] - this.partFrom[part])
    const size = scale * (this.partSize[part * 2] + t * (this.partSize[part * 2 + 1] - this.partSize[part * 2]))
    if (!(size > 0)) return
    const ex = p[hi] - p[lo], ey = p[hi + 1] - p[lo + 1], ez = p[hi + 2] - p[lo + 2], length = Math.hypot(ex, ey, ez)
    if (!(length > 0)) return
    const x = Math.fround(p[lo] + ex * at), y = Math.fround(p[lo + 1] + ey * at), z = Math.fround(p[lo + 2] + ez * at)
    if (this.inside !== null && !this.inside(x, y, z)) return
    this.frame[0] = ex / length; this.frame[1] = ey / length; this.frame[2] = ez / length

    const a = edges.triangles[e * 2] * 3, b = edges.triangles[e * 2 + 1] * 3
    const two = b >= 0 && faces[a] * faces[b] + faces[a + 1] * faces[b + 1] + faces[a + 2] * faces[b + 2] < K.FLAT_DOT
    let near = this.counts(x, y, z, faces[a], faces[a + 1], faces[a + 2], size)
    let free = !this.taken(x, y, z, faces[a], faces[a + 1], faces[a + 2], K.TAKEN * size)
    if (two) {
      near ||= this.counts(x, y, z, faces[b], faces[b + 1], faces[b + 2], size)
      free ||= !this.taken(x, y, z, faces[b], faces[b + 1], faces[b + 2], K.TAKEN * size)
    }
    if (!near || !free) return
    const [ux, uy, uz] = this.frame
    const row = places.add(KIND.LINE, x, y, z, size)
    places.side(row, 0, faces[a], faces[a + 1], faces[a + 2], ux, uy, uz)
    if (two) places.side(row, 1, faces[b], faces[b + 1], faces[b + 2], ux, uy, uz)
    places.edges[row] = e
    places.at[row] = at
    this.enter(row)
  }

  /** Starts at the samples of the surface, in their order: every part that no front has reached, and what the
   *  fronts left. The front runs empty after every start. */
  private *startAtSamples(): Generator<string, void> {
    const places = this.places
    const samples = this.ctx.source.samples(K.START_SAMPLES * this.target), at = samples.positions, n = samples.normals
    for (let k = 0; k < samples.count && places.count < this.limit; k++) {
      const o = k * 3
      if (++this.work >= BATCH) { this.work = 0; yield PLANNING }
      if (this.start(at[o], at[o + 1], at[o + 2], n[o], n[o + 1], n[o + 2])) yield* this.advance()
    }
  }

  /** The places of a growth made symmetric across the mirror planes (`planes`: per axis its place, NaN for none).
   *
   *  What lies on a line or a corner, and every held cube, stays as it is, on both sides. Of the places on faces
   *  those stay that lie on the side of every plane where the coordinate is larger; one within K.MIRROR_SNAP of
   *  its size from a plane that the surface crosses there is put on that plane; the others are left out. Every
   *  place that stays is then laid again as its image across each plane it is not on, and across each set of them:
   *  the point of the surface nearest to the mirrored place, facing the mirrored normal. An image is left out where
   *  the model has no such point within K.MIRROR_OFF of the size, where another place lies within K.MIRROR_NEAR of
   *  it, and where no candidate is near: a model that is not symmetric is mirrored as far as it is.
   *
   *  A surface that lies along a plane instead of crossing it (its normal leans on the axis by more than
   *  K.MIRROR_STEEP: the two faces of a thin wall on the plane) is not put on the plane: each face is a side.
   *
   *  What the images leave open, where the model is not symmetric, is then laid as in any growth: the places on
   *  the planes and beyond them lay their neighbours, and after them the samples of the surface start what is
   *  still bare. A place laid so has no image. */
  *mirrored(grown: Places, planes: Float64Array): Generator<string, Places> {
    const { field } = this.ctx, scale = grown.scale, FREE = KIND.FREE
    const out = this.places = new Places(scale)
    this.grid.build(out.positions, 0, K.REACH * scale * this.cell)
    for (let g = 0; g < grown.count; g++) if (grown.kinds[g] !== FREE) this.enter(out.copy(grown, g))

    const at = new Float64Array(3), n = new Float64Array(3), u = new Float64Array(3)
    /** Adds the point in `hit` as a place on a face of the size given, with the axis in `u` laid into its plane. */
    const lay = (size: number): number => {
      const hit = this.hit
      const along = u[0] * hit.nx + u[1] * hit.ny + u[2] * hit.nz
      let ux = u[0] - along * hit.nx, uy = u[1] - along * hit.ny, uz = u[2] - along * hit.nz
      const length = Math.hypot(ux, uy, uz)
      if (length > 1e-6) { ux /= length; uy /= length; uz /= length } else {
        readCross(field, this.ctx.cross, hit, hit.nx, hit.ny, hit.nz, this.frame, 0)
        ux = this.frame[0]; uy = this.frame[1]; uz = this.frame[2]
      }
      const row = out.add(FREE, hit.x, hit.y, hit.z, size)
      out.side(row, 0, hit.nx, hit.ny, hit.nz, ux, uy, uz)
      out.triangles[row] = hit.triangle
      this.enter(row)
      return row
    }
    /** Is the point in `hit` further than `far` from (x, y, z)? */
    const off = (x: number, y: number, z: number, far: number): boolean =>
      (this.hit.x - x) ** 2 + (this.hit.y - y) ** 2 + (this.hit.z - z) ** 2 > far * far

    for (let g = 0; g < grown.count; g++) {
      if (grown.kinds[g] !== FREE) continue
      const o = g * 3, s = g * 9, size = grown.sizes[g], band = K.MIRROR_SNAP * size
      let on = 0, behind = false
      for (let a = 0; a < 3 && !behind; a++) {
        if (planes[a] !== planes[a]) continue
        const d = grown.positions[o + a] - planes[a]
        if (Math.abs(grown.normals[s + a]) <= K.MIRROR_STEEP && Math.abs(d) < band) on |= 1 << a
        else if (d < 0) behind = true
      }
      if (behind) continue

      // The place itself: as it is, or on the planes that it is near.
      let rep = -1
      if (on !== 0) {
        for (let k = 0; k < 3; k++) {
          const put = (on >> k) & 1
          at[k] = put ? planes[k] : grown.positions[o + k]
          n[k] = put ? 0 : grown.normals[s + k]
          u[k] = grown.axes[s + k]
        }
        const length = Math.hypot(n[0], n[1], n[2])
        this.work++
        if (length > 1e-6 && field.closestFacing(at[0], at[1], at[2], n[0] / length, n[1] / length, n[2] / length,
          this.hit, FACING) && !off(at[0], at[1], at[2], K.MIRROR_OFF * size)) {
          const hit = this.hit
          if (this.crowded(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, K.MIRROR_NEAR * size)) continue
          rep = lay(size)
          out.onPlane[rep] = on
          out.twinOf[rep] = rep
        } else {
          // No surface on the plane here: the place stays where it is if it is on the side that is kept.
          let kept = true
          for (let a = 0; a < 3; a++) if ((on >> a) & 1 && grown.positions[o + a] < planes[a]) kept = false
          if (!kept) continue
          on = 0
        }
      }
      if (rep < 0) { rep = out.copy(grown, g); this.enter(rep) }

      // Its images: across every set of the planes that it is not on.
      let free = 0
      for (let a = 0; a < 3; a++) if (planes[a] === planes[a] && !((on >> a) & 1)) free |= 1 << a
      for (let mask = 1; mask < 8; mask++) {
        if ((mask & free) !== mask) continue
        const r = rep * 3, t = rep * 9
        for (let k = 0; k < 3; k++) {
          const flip = (mask >> k) & 1
          at[k] = flip ? 2 * planes[k] - out.positions[r + k] : out.positions[r + k]
          n[k] = flip ? -out.normals[t + k] : out.normals[t + k]
          u[k] = flip ? -out.axes[t + k] : out.axes[t + k]
        }
        this.work++
        if (!field.closestFacing(at[0], at[1], at[2], n[0], n[1], n[2], this.hit, FACING)) continue
        if (off(at[0], at[1], at[2], K.MIRROR_OFF * size)) continue
        const hit = this.hit
        if (this.crowded(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, K.MIRROR_NEAR * size)) continue
        if (!this.counts(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, size)) continue
        const image = lay(size)
        out.twinOf[image] = rep
        out.flips[image] = mask
        out.twinOf[rep] = rep
      }
      if (this.work >= BATCH) { this.work = 0; yield PLANNING }
    }

    // A place of the side that is kept has all its neighbours still. Every other one lays its own again where they
    // are gone, and what it lays goes on from there.
    const laid = out.count
    this.limit = RUNAWAY * this.target + 1024
    for (let q = 0; q < laid && out.count < this.limit; q++) {
      const twin = out.twinOf[q]
      if (out.kinds[q] === FREE && (twin < 0 || (twin === q && out.onPlane[q] === 0))) continue
      this.expand(q)
      if (this.work >= BATCH) { this.work = 0; yield PLANNING }
    }
    this.front = laid
    yield* this.advance()
    yield* this.startAtSamples()
    return out
  }

  /** Where chain c first crosses a mirror plane, as the integral of ds / h from its start, for the first of the
   *  planes that it crosses at all; and how many of the planes it crosses. null if it crosses none. */
  private crossing(c: number): { at: number; planes: number } | null {
    const planes = this.planes
    if (!planes) return null
    const { edges, positions: p } = this.ctx.source, first = this.partStart[c], last = this.partStart[c + 1]
    let at = -1, crossed = 0
    for (let a = 0; a < 3; a++) {
      if (planes[a] !== planes[a]) continue
      for (let part = first; part < last; part++) {
        const e = this.partEdge[part], lo = edges.vertices[e * 2] * 3 + a, hi = edges.vertices[e * 2 + 1] * 3 + a
        const from = p[lo] + (p[hi] - p[lo]) * this.partFrom[part] - planes[a]
        const to = p[lo] + (p[hi] - p[lo]) * this.partTo[part] - planes[a]
        if (from === to || from * to > 0) continue
        crossed++
        if (at < 0) {
          const before = part === first ? 0 : this.partSum[part - 1]
          at = before + (from / (from - to)) * (this.partSum[part] - before)
        }
        break
      }
    }
    return crossed > 0 ? { at, planes: crossed } : null
  }

  /** Is a place that faces the normal n nearer to the point than r? */
  private crowded(x: number, y: number, z: number, nx: number, ny: number, nz: number, r: number): boolean {
    this.qx = x; this.qy = y; this.qz = z
    this.nx = nx; this.ny = ny; this.nz = nz
    this.reach = r
    this.found = false
    this.grid.around(x, y, z, r, this.isCrowding)
    return this.found
  }

  private readonly isCrowding = (row: number): boolean => {
    const p = this.places.positions, o = row * 3, r = this.reach
    const dx = p[o] - this.qx, dy = p[o + 1] - this.qy, dz = p[o + 2] - this.qz
    if (dx * dx + dy * dy + dz * dz >= r * r) return false
    if (!this.places.faces(row, this.nx, this.ny, this.nz)) return false
    return this.found = true
  }

  /** A start: the point of the surface nearest to (x, y, z) that faces the normal becomes a place on a face, if no
   *  place is in its square yet and a candidate is near. Says whether it did. */
  private start(x: number, y: number, z: number, nx: number, ny: number, nz: number): boolean {
    const { field, cross } = this.ctx, hit = this.hit
    if (this.inside !== null && !this.inside(x, y, z)) return false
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

  /** Places along the seams drawn by hand (2.15), as on the lines of the model: at equal steps of the integral of
   *  ds / (c h) between its ends and the turns in it, and one on each of those. Not where a place is already: there
   *  the seam goes through that one. In a patch only where new places may lie: a seam is in it whole or not at all. */
  private laySeams(): void {
    const { places, scale } = this, { seams, source, sizing, field } = this.ctx, hit = this.hit, spacing = sizing.spacing
    if (!seams) return
    for (const line of seams.seams) {
      const { points: p, count: n, closed } = line, segments = closed ? n : n - 1
      const h = (k: number): number => {
        const t = line.triangles[k] * 3, w = k * 3
        return line.weights[w] * spacing[field.indices[t]] + line.weights[w + 1] * spacing[field.indices[t + 1]]
          + line.weights[w + 2] * spacing[field.indices[t + 2]]
      }
      // sum[k]: the integral of ds / h from the first point to point k; the last entry is the whole length.
      const sum = new Float64Array(segments + 1)
      for (let k = 0; k < segments; k++) {
        const a = k * 3, b = ((k + 1) % n) * 3, size = (h(k) + h((k + 1) % n)) / 2
        sum[k + 1] = sum[k] + (size > 0 ? Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]) / size : 0)
      }
      const total = sum[segments]
      if (!(total > 0) || !Number.isFinite(total)) continue
      const lay = (want: number): void => {
        if (want >= total) want = closed ? want - total : total
        let lo = 0, hi = segments - 1
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (sum[mid] <= want) lo = mid; else hi = mid - 1 }
        const span = sum[lo + 1] - sum[lo], t = span > 0 ? Math.min(1, Math.max(0, (want - sum[lo]) / span)) : 0
        const a = lo * 3, b = ((lo + 1) % n) * 3, size = scale * (h(lo) + t * (h((lo + 1) % n) - h(lo)))
        if (!(size > 0)) return
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2]
        if (!field.closest(p[a] + dx * t, p[a + 1] + dy * t, p[a + 2] + dz * t, hit)) return
        const x = Math.fround(hit.x), y = Math.fround(hit.y), z = Math.fround(hit.z), { nx, ny, nz } = hit
        if (this.inside !== null && !this.inside(x, y, z)) return
        const along = dx * nx + dy * ny + dz * nz
        const ux = dx - along * nx, uy = dy - along * ny, uz = dz - along * nz, l = Math.hypot(ux, uy, uz)
        if (!(l > 0)) return
        this.frame[0] = ux / l; this.frame[1] = uy / l; this.frame[2] = uz / l
        if (this.taken(x, y, z, nx, ny, nz, K.TAKEN * size)) return
        const row = places.add(KIND.LINE, x, y, z, size)
        places.side(row, 0, nx, ny, nz, ux / l, uy / l, uz / l)
        places.edges[row] = source.edges.count + line.base + lo
        places.at[row] = t
        this.enter(row)
      }
      const stops = Array.from(line.breaks, k => sum[k])
      if (closed && stops.length === 0) {
        const intervals = Math.max(3, Math.round(total / scale))
        for (let j = 0; j < intervals; j++) lay((total * j) / intervals)
        continue
      }
      if (closed) stops.push(stops[0] + total)
      else { stops.unshift(0); stops.push(total) }
      for (const stop of closed ? stops.slice(0, -1) : stops) lay(stop)
      for (let k = 0; k + 1 < stops.length; k++) {
        const intervals = Math.max(1, Math.round((stops[k + 1] - stops[k]) / scale))
        for (let j = 1; j < intervals; j++) lay(stops[k] + ((stops[k + 1] - stops[k]) * j) / intervals)
      }
    }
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
        if (this.inside !== null && !this.inside(hit.x, hit.y, hit.z)) continue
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
      let intervals = Math.max(closed ? 3 : 1, Math.round(total / scale))
      // A loop has no end to count from: its places are counted from its vertex of lowest id. In a symmetric cloud
      // they are counted from where the loop crosses a mirror plane instead, so that the places of a loop that is
      // symmetric are. Across two planes that takes an even number of them.
      const crossing = closed && this.planes ? this.crossing(c) : null
      if (crossing && crossing.planes > 1) intervals = Math.max(4, 2 * Math.round(total / scale / 2))
      for (let j = closed ? 0 : 1, part = first; j < intervals; j++) {
        let want = (total * j) / intervals
        if (crossing && crossing.at > 0) {
          want += crossing.at
          if (want >= total) want -= total
          part = first
        }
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
