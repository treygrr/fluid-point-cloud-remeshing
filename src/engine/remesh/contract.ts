// The engine's internal contract: the constants that the tables and the join share, the tables that are made once,
// what every step of a run receives, the cloud that the steps share, and the signature of the steps (docs/DESIGN.md).
// pipeline.ts decides only the order in which they are called. The constants of the fluid itself are in tension.ts.
import type { EdgeTable, FacingOptions, PreparedSource, SurfaceHit } from '../source'
import type { Loop, Mirror, Params, Snapshot, Stats } from '../types'

/** Every constant of the method. Lengths "of D" are fractions of the diagonal; "of h" of a cube's side. */
export const K = {
  // the field surface
  FIELD_EDGE: 0.01,                  // longest edge wanted on F, of D
  PAINT_CELL: 0.02,                  // cell of F's vertex grid, of D
  // candidates
  GAP_LENGTH_MIN: 2,
  TYPICAL_CAP: 0.02,                 // the fill spacing is at most this, of D
  SHARP_COS: 0.8660254037844387,     // faces more than 30 degrees apart make a sharp edge
  FLAT_DOT: 0.999999,                // faces this parallel may share a diagonal
  FILL_BUDGET: 65536,
  EXCLUDE: 0.85,
  OTHER_SIDE_DOT: -0.1,
  // lines
  LINE_MIN: 0.01,                    // of D
  CORNER_COS: 0.8660254037844387,    // a line that turns by more than 30 degrees makes a corner
  // cross field
  CURVATURE_PULL: 0.3,
  ANISOTROPY_MIN: 0.3,
  CROSS_TOP: 32,
  CROSS_SWEEPS: 6,
  // share and spacing
  OWN_REACH: 2.5,
  GAP_SIZE: 4,
  SIZE_CAP: 0.5,                     // of D
  COMPATIBLE: 0.3,                   // least dot product of two normals on the same side of the model
  // join
  SNAP: 0.1,                         // of h
  WELD: 1e-6,                        // of D
  COLLAPSE_ROUNDS: 8,
  FLIP_SWEEPS: 8,
  FLIP_EPS: 1e-9,
  CREASE_COS: 0.766044443118978,     // 40 degrees
  BORDER_WEIGHT: 0.05,
  GREEDY_MIN: 0.1,
  SQUARE_FIRM: 2,                    // what giving up a square of the film costs a path of the pairing, in weights
} as const

/** Snapshot.kinds and Cloud.kinds of the vertices of a mesh. A sphere of the film has 0 while it is loose and SET once
 *  the film has taken it in. */
export const KIND = { FREE: 0, LINE: 1, CORNER: 2, HELD: 3, ADDED: 4 } as const
export const SET = 1
/** Cloud.origins of a row that is not a cube. */
export const NO_ORIGIN = 0xffffffff

// ---- Tables made once and shared -------------------------------------------------------------------------------

/** A triangle mesh cut by rows. */
export interface Tessellation {
  readonly positions: Float32Array      // xyz; vertices 0 .. sourceVertices-1 are the model's, bit for bit
  readonly indices: Uint32Array
  readonly parent: Uint32Array          // per triangle: the model triangle it is a piece of
  readonly childStart: Uint32Array      // model triangle t is triangles childStart[t] .. childStart[t+1]-1; length T+1
  readonly sourceVertices: number
  readonly edgeStart: Uint32Array       // per model edge: its first new vertex; point k (1 .. n-1) is edgeStart[e]+k-1
  readonly edgeSegments: Uint32Array    // per model edge: n
}

/** Cuts every model edge e into segments[e] equal parts and every triangle into rows no longer than the least
 *  target[] of its edges.
 *  Must: keep the model's vertices and winding; give children of one triangle in one run; be bit-identical on a repeat.
 *  Must not: make a triangle of zero area, or a new border. */
export type Tessellate = (positions: Float32Array, indices: Uint32Array, edges: EdgeTable,
  segments: Uint32Array, target: Float64Array) => Tessellation

/** F: the model cut to short edges, where the cross field and the spacing live, and where spheres are kept. */
export interface FieldSurface extends Tessellation {
  readonly vertexCount: number
  readonly triangleCount: number
  readonly faceNormals: Float32Array    // per triangle, the parent's
  readonly cornerNormals: Float32Array  // 9 per triangle, from the model's corner normals
  readonly vertexNormals: Float32Array
  readonly vertexAreas: Float32Array
  readonly adjStart: Uint32Array        // vertex v has neighbours adj[adjStart[v] .. adjStart[v+1]-1], rising
  readonly adj: Uint32Array
  readonly adjLength: Float32Array      // length of the edge to each neighbour
  /** As PreparedSource.closest; the hit's triangle, u, v, w index F. */
  closest(x: number, y: number, z: number, out: SurfaceHit, maxDistance?: number): boolean
  /** As PreparedSource.closestFacing. */
  closestFacing(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: SurfaceHit,
    options?: FacingOptions): boolean
  /** Calls visit for every vertex within `radius` of the point, in rising vertex order per cell, cells in a fixed
   *  order. */
  near(x: number, y: number, z: number, radius: number, visit: (vertex: number) => void): void
  /** Writes the tangent basis e1 (3 numbers) and e2 (3 numbers) of a vertex to out[0..5]. */
  basis(vertex: number, out: Float64Array): void
}
/** Must not: depend on Params. */
export type BuildField = (source: PreparedSource) => FieldSurface

/** The vertices a cloud may start on, their graph, and the mesh that joining works on. */
export interface Candidates {
  readonly count: number                // V'
  readonly modelVertices: number        // rows 0 .. modelVertices-1 are the model's vertices, with their ids
  readonly filled: number
  readonly positions: Float32Array      // xyz
  readonly normals: Float32Array
  readonly kinds: Uint8Array            // 0 model vertex, 1 on a long sharp edge, 2 on another long edge, 3 inside a
                                        // long face
  readonly areas: Float32Array          // a(v), smoothed
  readonly spacing: Float32Array        // l(v) = sqrt(a(v))
  readonly adjStart: Uint32Array        // the graph: rows sorted, no doubles
  readonly adj: Uint32Array
  readonly mesh: Tessellation           // G; the model itself when nothing was filled
  readonly meshVertex: Uint32Array      // per candidate: its vertex in G
  readonly edgeKind: Uint8Array         // per model edge, bits: 1 sharp, 2 diagonal, 4 long
  readonly gapTriangle: Uint8Array      // per model triangle: 1 = a long face that was not filled
  readonly fieldCorner: Uint32Array     // 3 per candidate: vertices of F
  readonly fieldWeight: Float32Array    // 3 per candidate
  readonly nearest: Uint32Array         // per vertex of F: the nearest candidate along F
  readonly along: Float32Array          // per vertex of F: how far that is, along F
  readonly typicalEdge: number          // l_typ, model units
  readonly fillEdge: number             // l_fill, model units
  readonly budgetScale: number          // 1 unless the budget coarsened the fill
}
/** Must: give V' = V and G = the model when fillGaps is off or no edge is long; sum the areas to the model's.
 *  Must not: measure "long" in percent of D. */
export type BuildCandidates = (source: PreparedSource, field: FieldSurface, fillGaps: boolean, gapLength: number)
  => Candidates

/** rank[v] of every candidate: a permutation of 0 .. V'-1; a cloud of n points is the candidates of rank below n.
 *  Must not: read a position, a length or a normal. */
export type BuildRank = (candidates: Candidates) => Uint32Array

/** Sharp edges, borders and the borders of gaps, as chains between corners. */
export interface Lines {
  readonly edgeLine: Uint8Array         // per model edge: 1 = on a line
  readonly vertexKind: Uint8Array       // per model vertex: 0 none, 1 on a line, 2 a corner
  readonly corners: Uint32Array         // model vertices, rising
  readonly chainStart: Uint32Array      // chain c is entries chainStart[c] .. chainStart[c+1]-1 of the three below
  readonly chainVertices: Uint32Array   // model vertices along the chain; a closed chain does not repeat its first
  readonly chainEdges: Uint32Array      // the model edge from each vertex to the next (for the last of a closed chain:
                                        // to the first)
  readonly chainArc: Float64Array       // arc length at each vertex
  readonly chainClosed: Uint8Array      // per chain
  readonly chainLength: Float64Array    // per chain
}
export type BuildLines = (source: PreparedSource, candidates: Candidates) => Lines

/** The cross field: xyz per vertex of F, a unit tangent meant up to quarter turns. It runs along the hard lines of
 *  the model and, away from them, the way the model bends most. */
export type BuildCross = (source: PreparedSource, field: FieldSurface, lines: Lines) => Float32Array
/** The axis at a hit on F, in the plane of the normal (nx, ny, nz): three numbers to out[at..at+2]. */
export type ReadCross = (field: FieldSurface, cross: Float32Array, hit: SurfaceHit, nx: number, ny: number, nz: number,
  out: Float32Array | Float64Array, at: number) => void

/** The spacing of a run: the side of a square, from the density. */
export interface Sizing {
  readonly base: Float32Array           // per candidate: the side of a square that starts there, model units
  readonly spacing: Float32Array        // h per vertex of F, model units
}
export type BuildSizing = (source: PreparedSource, field: FieldSurface, candidates: Candidates, density: number) => Sizing

/** What every step receives. Made once per run by prepareContext() in context.ts; steps do not change it. */
export interface RunContext {
  readonly source: PreparedSource
  readonly params: Params
  /** One percent of the source's diagonal, in model units. */
  readonly percentOfD: number
  /** One percent of the source's area, in model units squared. */
  readonly percentOfS: number
  /** The spheres that the cloud starts with: pointsFor() of candidates.count. */
  readonly targetCount: number
  readonly field: FieldSurface
  readonly candidates: Candidates
  readonly rank: Uint32Array
  readonly lines: Lines
  readonly cross: Float32Array
  readonly sizing: Sizing
  /** `source` is one half of a model that is the same on both sides of this plane, cut at it. */
  readonly mirror?: Mirror | null
  readonly loops?: readonly Loop[]
}

/** `density` percent of the vertices, but at least one point and no more than there are vertices. */
export function pointsFor(vertices: number, density: number): number {
  return Math.min(vertices, Math.max(1, Math.round((vertices * density) / 100)))
}

/** One table with a row per point: the spheres of the fluid, or the vertices that a mesh is joined from. */
export class Cloud {
  count = 0                            // the rows
  scale = 1                            // sizes hold scale x h
  round = 0                            // rounds of the fluid done
  positions = new Float32Array(0)      // xyz, on the surface
  normals = new Float32Array(0)        // unit normal of the surface under the row
  origins = new Uint32Array(0)         // the candidate a sphere started on; NO_ORIGIN for a row that is none
  starts = new Float32Array(0)         // xyz at snapshot 0
  sizes = new Float32Array(0)          // h, model units
  axes = new Float32Array(0)           // xyz, unit tangent
  kinds = new Uint8Array(0)            // KIND
  lineEdge = new Int32Array(0)         // the model edge a LINE row lies on, else -1
  lineAt = new Float32Array(0)         // where on it, 0 at the vertex of lower id to 1
  lineVertex = new Int32Array(0)       // the model vertex of a CORNER row, else -1
  triangles = new Int32Array(0)        // the triangle of F under the row, -1 if not known
  private capacity = 0

  get rows(): number { return this.count }

  /** Sets the number of rows. Rows that stay keep what they hold; new rows are zero. */
  resize(count: number): void {
    const before = this.count
    this.reserve(count)
    if (count < before) this.clear(count, before)
    this.count = count
  }

  /** Makes row `to` of this cloud what row `row` of another cloud is: every column of it. Both rows must exist. */
  take(from: Cloud, row: number, to: number): void {
    const theirs = from.columns(), ours = this.columns()
    for (let k = 0; k < ours.length; k++) {
      const [source, width] = theirs[k], target = ours[k][0]
      for (let i = 0, a = row * width, b = to * width; i < width; i++) target[b + i] = source[a + i]
    }
  }

  private clear(from: number, to: number): void {
    for (const [column, width] of this.columns()) column.fill(0, from * width, to * width)
  }

  private columns(): [Float32Array | Uint32Array | Int32Array | Uint8Array, number][] {
    return [[this.positions, 3], [this.normals, 3], [this.origins, 1], [this.starts, 3], [this.sizes, 1],
      [this.axes, 3], [this.kinds, 1], [this.lineEdge, 1], [this.lineAt, 1], [this.lineVertex, 1], [this.triangles, 1]]
  }

  private reserve(rows: number): void {
    if (rows <= this.capacity) return
    const keep = this.rows
    const grown = <T extends Float32Array | Uint32Array | Int32Array | Uint8Array>(old: T, width: number): T => {
      const next = new (old.constructor as new (length: number) => T)(rows * width)
      next.set(old.subarray(0, keep * width))
      return next
    }
    this.positions = grown(this.positions, 3); this.normals = grown(this.normals, 3)
    this.origins = grown(this.origins, 1); this.starts = grown(this.starts, 3)
    this.sizes = grown(this.sizes, 1); this.axes = grown(this.axes, 3); this.kinds = grown(this.kinds, 1)
    this.lineEdge = grown(this.lineEdge, 1); this.lineAt = grown(this.lineAt, 1)
    this.lineVertex = grown(this.lineVertex, 1); this.triangles = grown(this.triangles, 1)
    this.capacity = rows
  }
}

/** The rows as the page draws them: copies. */
export function toSnapshot(cloud: Cloud): Snapshot {
  const n = cloud.count
  return { points: cloud.positions.slice(0, n * 3), normals: cloud.normals.slice(0, n * 3),
    sizes: cloud.sizes.slice(0, n), axes: cloud.axes.slice(0, n * 3), kinds: cloud.kinds.slice(0, n),
    quads: new Uint32Array(0) }
}

/** The start: the candidates of rank below ctx.targetCount, in rising candidate row, each a sphere exactly at its
 *  candidate with its normal, loose.
 *  Must not: move a sphere off its vertex. */
export type Seed = (ctx: RunContext, cloud: Cloud) => void

/** The working mesh of joining: a corner table. Made by table.ts. */
export interface WorkMesh {
  triangles: number                     // rows of tv in use, dead ones included
  vertices: number
  tv: Int32Array                        // 3 per triangle: the vertex at each corner; -1 = dead triangle
  op: Int32Array                        // 3 per triangle: the corner across the opposite edge; -1 = border
  vc: Int32Array                        // per vertex: one live corner; -1 = removed
  pos: Float64Array                     // xyz per vertex
  row: Int32Array                       // per vertex: the row of the cloud it is; -1 = none
  locked: Uint8Array                    // per corner: 1 = the opposite edge must not flip and is paired last
  dropped: number                       // rows that became no vertex
}

/** Cut, insert, label, collapse, flip: the triangle mesh whose vertices are the rows of the cloud, plus the
 *  extras that could not be removed. Yields the name of each stage before it starts.
 *  Must: keep the surface of the model (parts, handles, borders, winding); put every row at its own position.
 *  Must not: move or drop a row that does not lie within K.WELD of another. */
export type Triangulate = (ctx: RunContext, cloud: Cloud) => Generator<string, WorkMesh>

/** The result of joining. mesh: rows 0 .. cloud.count-1 are the rows of the cloud bit for bit; then every other
 *  vertex. */
export interface Joined {
  mesh: Snapshot; dropped: number; splitParts: number
  /** The pairs of triangles between four rows of the cloud, four rows each, as they were before the repair. */
  pairs?: Uint32Array
}

/** Pair, repair: quads only from any WorkMesh that is an oriented manifold with border.
 *  Must: leave no triangle; never remove a pair from the graph, only weigh it.
 *  Must not: move a row. */
export type Pair = (ctx: RunContext, cloud: Cloud, work: WorkMesh, prior?: Uint32Array) => Generator<string, Joined>

/** Triangulate, then Pair. `prior`: quads that are wanted, four rows of the cloud each. Where the two triangles of
 *  one are in the triangle mesh, they are paired first. Without it nothing is different. */
export type Join = (ctx: RunContext, cloud: Cloud, prior?: Uint32Array) => Generator<string, Joined>

/** The figures of the mesh, from the snapshot alone and the model. Must not: trust anything the join reports. */
export type MeasureQuads = (ctx: RunContext, mesh: Snapshot)
  => Pick<Stats, 'vertices' | 'quads' | 'regular' | 'open' | 'crowded' | 'sineMean' | 'weak' | 'folded' | 'distMax'>
