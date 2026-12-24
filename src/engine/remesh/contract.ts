// The engine's internal contract: the constants of the method, the tables that are made once and shared, what every
// step of a run receives, the cloud that the steps share, and the signature of every step with what it must and must
// not do (docs/DESIGN.md, sections 2 and 3.4). pipeline.ts decides only the order in which they are called.
//
// A step whose file still starts with the line `// STUB` has its signature and the simplest honest body.
import type { EdgeTable, FacingOptions, PreparedSource, SurfaceHit } from '../source'
import type { Guides, PaintKind, PaintValues, Params, Snapshot, Stats, Stroke } from '../types'

/** Every constant of the method. Lengths "of D" are fractions of the diagonal; "of h" of a cube's side. */
export const K = {
  // 2.1 the field surface
  FIELD_EDGE: 0.01,                  // longest edge wanted on F, of D
  PAINT_CELL: 0.02,                  // cell of F's vertex grid, of D
  // 2.2 candidates
  GAP_LENGTH_MIN: 2,
  TYPICAL_CAP: 0.02,                 // the fill spacing is at most this, of D
  SHARP_COS: 0.8660254037844387,     // faces more than 30 degrees apart make a sharp edge
  FLAT_DOT: 0.999999,                // faces this parallel may share a diagonal
  FILL_BUDGET: 65536,
  EXCLUDE: 0.85,
  OTHER_SIDE_DOT: -0.1,
  // 2.4 lines
  LINE_MIN: 0.01,                    // of D
  CORNER_COS: 0.8660254037844387,    // a line that turns by more than 30 degrees makes a corner
  // 2.5 paint
  BRUSH_MIN: 0.1,                    // percent of D
  JUMP: 4,
  THROUGH_DOT: 0.2,
  PIN_REACH: 0.5,                    // of the spacing of the candidates: how near a set value lies to its vertex
  MIRROR_SNAP: 1 / 3,                // of h: a place this near to a mirror plane is put on it
  MIRROR_STEEP: 0.7,                 // a surface whose normal leans on the mirror axis by more lies along the plane
  MIRROR_OFF: 0.5,                   // of h: a mirror image that lands further from where it should is left out
  MIRROR_NEAR: 0.5,                  // of h: and one that lands this near to another place
  // 2.6 cross field
  CURVATURE_PULL: 0.3,
  ANISOTROPY_MIN: 0.3,
  CROSS_TOP: 32,
  CROSS_SWEEPS: 6,
  // 2.7 share and spacing
  SHARE_FLOOR: 1 / 16,
  OWN_REACH: 2.5,
  GAP_SIZE: 4,
  SIZE_CAP: 0.5,                     // of D
  // 2.8 seed
  MAGNET_BASE: 4,
  HOLD_SHARE: 0.95,
  STICK_HOLD: 0.5,
  // 2.9 plan
  COMPATIBLE: 0.3,                   // least dot product of two normals on the same side of the model
  COUNTS: 0.8,                       // of h
  TAKEN: 0.7,                        // of h
  START_SAMPLES: 4,
  START_TAKEN: 0.85,                 // of h
  COUNT_TOLERANCE: 0.02,
  GROWTHS: 3,
  LOOKS: [1, 1.4, 2] as readonly number[],   // of h
  // 2.10 settle
  FLOW_ROUNDS: 8,
  MERGE_CONTRAST: 4,                 // with merged areas: cubes of more different sizes do not pull on each other
  REACH: 1.6,                        // of h
  STEP: 0.5,
  FULL_ROUNDS: 24,
  DECAY: 0.85,
  MOVE_CAP: 0.5,                     // of h
  REST: 0.005,                       // of h
  LATTICE_ROUNDS: 64,
  // 2.11 join
  SNAP: 0.1,                         // of h
  WELD: 1e-6,                        // of D
  COLLAPSE_ROUNDS: 8,
  FLIP_SWEEPS: 8,
  FLIP_EPS: 1e-9,
  CREASE_COS: 0.766044443118978,     // 40 degrees
  BORDER_WEIGHT: 0.05,
  GREEDY_MIN: 0.1,
  // 2.13 an incremental run
  LOCAL_PAD: 1.5,                    // of h: a row this near to a place that changed is simulated again
  LOCAL_MASK: 1.25,                  // of h: a new place lies this near to where a row was taken away
  LOCAL_RIM: 3.2,                    // of h: the rows at rest this far around stand as neighbours (twice REACH)
  LOCAL_TURN: 3,                     // degrees: a direction that turned by less has not changed
  LOCAL_SCALE: 1.25,                 // the places of a part are laid at c divided by this at the least
  LOCAL_FIRM: 2,                     // what giving up a pair of the run before costs a path of the pairing, in weights
  LOCAL_MOST: 0.5,                   // of the cubes: with more of them to simulate, the run is a whole one
} as const

/** Snapshot.kinds and Cloud.kinds. */
export const KIND = { FREE: 0, LINE: 1, CORNER: 2, HELD: 3, ADDED: 4 } as const
/** Cloud.origins of a row that is not a cube. */
export const NO_ORIGIN = 0xffffffff

// ---- Tables made once and shared -------------------------------------------------------------------------------

/** A triangle mesh cut by rows (2.1). */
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

/** F (2.1): where paint, the cross field and the spacing live, and where cubes are kept. */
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
/** Must not: depend on Params or Guides. */
export type BuildField = (source: PreparedSource) => FieldSurface

/** The vertices a cloud may start on (2.2), their graph, and the mesh that joining works on. */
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
 *  Must not: measure "long" in percent of D; read Guides. */
export type BuildCandidates = (source: PreparedSource, field: FieldSurface, fillGaps: boolean, gapLength: number)
  => Candidates

/** rank[v] of every candidate: a permutation of 0 .. V'-1; a cloud of n points is the candidates of rank below n (2.3).
 *  Must not: read a position, a length or a normal. */
export type BuildRank = (candidates: Candidates) => Uint32Array

/** Sharp edges, borders and the borders of gaps, as chains between corners (2.4). */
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
export type BuildLines = (source: PreparedSource, candidates: Candidates, dropped?: Uint8Array | null) => Lines

/** What the strokes paint, per vertex of F (2.5). Never written after it is returned. */
export interface PaintFields {
  readonly strokes: readonly Stroke[]   // the list it holds, in order
  readonly density: Float32Array        // -1 to 1
  readonly magnetism: Float32Array      // -1 to 1
  readonly direction: Float32Array      // 2 per vertex: z in the vertex's basis, |z| <= 1
  readonly merge: Float32Array          // the size of a merged point there, model units; 0 where nothing is merged
}
/** The values that are set on single vertices (2.5), per candidate. They are not part of the fields of F: a run reads
 *  them in place of what is painted at the candidate. */
export interface Pins {
  readonly density: Float32Array        // the value set on the candidate; NaN where none is
  readonly magnetism: Float32Array
  readonly direction: Uint8Array        // 1 where a direction is set on the candidate (it is laid into PaintFields)
}

/** Must: when `from` holds the first strokes of the list, replay only the rest, on a copy; lay a stroke with its
 *  mirror images as one; leave the density and magnetism of F as they are under a `single` stroke, and set its
 *  direction on F after all strokes.
 *  Must not: write to `from`; let a stroke count twice at a vertex; paint through a thin wall. */
export type PaintStrokes = (source: PreparedSource, field: FieldSurface, strokes: readonly Stroke[],
  from: PaintFields | null) => PaintFields
/** The fields of one kind as the page shows them. */
export type ShowPaint = (field: FieldSurface, paint: PaintFields, kind: PaintKind) => PaintValues

/** The cross field: xyz per vertex of F, a unit tangent meant up to quarter turns (2.6). With seams, `rest` is the
 *  field without them: it stays wherever they do not reach (2.15). */
export type BuildCross = (source: PreparedSource, field: FieldSurface, lines: Lines, paint: PaintFields,
  seams?: Seams | null, rest?: Float32Array | null) => Float32Array
/** The axis at a hit on F, in the plane of the normal (nx, ny, nz): three numbers to out[at..at+2]. */
export type ReadCross = (field: FieldSurface, cross: Float32Array, hit: SurfaceHit, nx: number, ny: number, nz: number,
  out: Float32Array | Float64Array, at: number) => void

/** Share and spacing of a run (2.7). */
export interface Sizing {
  readonly share: Float32Array          // s(v) per candidate, 0 to 1
  readonly base: Float32Array           // per candidate: the side of a cube that starts there, model units
  readonly spacing: Float32Array        // h per vertex of F, model units
  readonly fit: number                  // T: the places the spacing asks for
}
export type BuildSizing = (source: PreparedSource, field: FieldSurface, candidates: Candidates, paint: PaintFields,
  density: number, pins?: Pins | null) => Sizing

/** What every step receives. Made once per run by prepareContext() in context.ts; steps do not change it. */
/** A line drawn by hand, as short straight segments on the surface (2.15). */
export interface SeamLine {
  readonly key: string                  // equal only for equal lines
  readonly base: number                 // a row on its segment k has lineEdge = edges.count + base + k
  readonly count: number                // points; a closed line has as many segments, an open one fewer by one
  readonly closed: boolean
  readonly breaks: Int32Array           // points where it turns sharply, rising: a cube stands in each
  readonly radius: number               // how far it turns the cross field, model units
  readonly points: Float64Array         // xyz, on the surface
  readonly normals: Float32Array        // xyz
  readonly triangles: Int32Array        // the triangle of F under each point, and its three weights there
  readonly weights: Float32Array
}
export interface Seams { readonly seams: readonly SeamLine[]; readonly flows: readonly SeamLine[]; readonly key: string }

export interface RunContext {
  readonly source: PreparedSource
  readonly params: Params
  readonly guides: Guides
  /** One percent of the source's diagonal, in model units: lengths in Params and Guides are multiplied by it. */
  readonly percentOfD: number
  /** One percent of the source's area, in model units squared. */
  readonly percentOfS: number
  /** The points of the cloud where nothing is painted: pointsFor() of candidates.count. */
  readonly targetCount: number
  readonly field: FieldSurface
  readonly candidates: Candidates
  readonly rank: Uint32Array
  readonly lines: Lines
  readonly paint: PaintFields
  readonly cross: Float32Array
  readonly sizing: Sizing
  /** The lines drawn by hand; null or missing when there are none. */
  readonly seams?: Seams | null
  /** What is set on single vertices; null or missing when nothing is. */
  readonly pins?: Pins | null
}

/** `density` percent of the vertices, but at least one point and no more than there are vertices. */
export function pointsFor(vertices: number, density: number): number {
  return Math.min(vertices, Math.max(1, Math.round((vertices * density) / 100)))
}

/** The cloud: one table, a row per cube; after the plan, a row per added place behind them. */
export class Cloud {
  count = 0                            // the cubes: rows 0 .. count-1
  added = 0                            // places that no cube took: rows count .. count+added-1. They never move
  scale = 1                            // c of the plan: sizes hold c x h
  round = 0                            // rounds of settle done
  positions = new Float32Array(0)      // xyz, on the surface
  normals = new Float32Array(0)        // unit normal of the surface under the row
  origins = new Uint32Array(0)         // the candidate a cube started on; NO_ORIGIN for an added place
  starts = new Float32Array(0)         // xyz at snapshot 0
  goals = new Float32Array(0)          // xyz of the place it was given; NaN without
  sizes = new Float32Array(0)          // h, model units
  axes = new Float32Array(0)           // xyz, unit tangent
  kinds = new Uint8Array(0)            // KIND
  magnets = new Float32Array(0)        // m = MAGNET_BASE ^ magnetism paint
  sides = new Float32Array(0)          // 9 per row: up to three unit normals, the first is `normals` until the plan
  sideCount = new Uint8Array(0)
  lineEdge = new Int32Array(0)         // the model edge a LINE row lies on, else -1
  lineAt = new Float32Array(0)         // where on it, 0 at the vertex of lower id to 1
  lineVertex = new Int32Array(0)       // the model vertex of a CORNER row, else -1
  triangles = new Int32Array(0)        // the triangle of F under the row, -1 if not known
  // A symmetric cloud (2.9, "Mirrored"): 0 for a row that goes its own way; r + 1 for a cube that is the image of
  // cube r, or is r itself and has images; -1 for a cube that stays on its place, because its image cannot move.
  mirrorRep = new Int32Array(0)
  flips = new Uint8Array(0)            // of an image: the axes it is mirrored across, a bit each (1 x, 2 y, 4 z)
  onPlane = new Uint8Array(0)          // of a cube with images, or its own image: the mirror planes it lies on
  private capacity = 0

  get rows(): number { return this.count + this.added }

  /** Sets the number of cubes and removes the added places. Rows that stay keep what they hold; new rows are zero. */
  resize(count: number): void {
    const before = this.rows
    this.reserve(count)
    if (count < before) this.clear(count, before)
    this.count = count
    this.added = 0
  }

  /** Sets the number of added places behind the cubes. New rows are zero. */
  resizeAdded(added: number): void {
    const before = this.rows, rows = this.count + added
    this.reserve(rows)
    if (rows < before) this.clear(rows, before)
    this.added = added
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
    return [[this.positions, 3], [this.normals, 3], [this.origins, 1], [this.starts, 3], [this.goals, 3],
      [this.sizes, 1], [this.axes, 3], [this.kinds, 1], [this.magnets, 1], [this.sides, 9], [this.sideCount, 1],
      [this.lineEdge, 1], [this.lineAt, 1], [this.lineVertex, 1], [this.triangles, 1], [this.mirrorRep, 1],
      [this.flips, 1], [this.onPlane, 1]]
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
    this.origins = grown(this.origins, 1); this.starts = grown(this.starts, 3); this.goals = grown(this.goals, 3)
    this.sizes = grown(this.sizes, 1); this.axes = grown(this.axes, 3); this.kinds = grown(this.kinds, 1)
    this.magnets = grown(this.magnets, 1); this.sides = grown(this.sides, 9); this.sideCount = grown(this.sideCount, 1)
    this.lineEdge = grown(this.lineEdge, 1); this.lineAt = grown(this.lineAt, 1)
    this.lineVertex = grown(this.lineVertex, 1); this.triangles = grown(this.triangles, 1)
    this.mirrorRep = grown(this.mirrorRep, 1); this.flips = grown(this.flips, 1); this.onPlane = grown(this.onPlane, 1)
    this.capacity = rows
  }
}

/** The mirror planes of a run as three numbers, NaN for an axis without one; null when there is none at all. */
export function mirrorPlanes(mirror: readonly (number | null)[] | undefined | null): Float64Array | null {
  if (!mirror) return null
  const planes = new Float64Array(3).fill(NaN)
  let any = false
  for (let a = 0; a < 3; a++) {
    const at = mirror[a]
    if (typeof at === 'number' && Number.isFinite(at)) { planes[a] = at; any = true }
  }
  return any ? planes : null
}

/** The cubes as the page draws them: copies. Added places are not in it; quads is empty. */
export function toSnapshot(cloud: Cloud): Snapshot {
  const n = cloud.count
  return { points: cloud.positions.slice(0, n * 3), normals: cloud.normals.slice(0, n * 3),
    sizes: cloud.sizes.slice(0, n), axes: cloud.axes.slice(0, n * 3), kinds: cloud.kinds.slice(0, n),
    quads: new Uint32Array(0) }
}

// ---- The steps, in the order of a run --------------------------------------------------------------------------

/** The start (2.8): the candidates whose rank is below their share, in rising candidate row, each
 *  exactly at its candidate with its normal. Fills origins, starts, sizes, axes, magnets, kinds (FREE or HELD), sides,
 *  sideCount 1, goals NaN, lineEdge -1, lineVertex -1, triangles -1; sets added 0, scale 1, round 0.
 *  Must: give pointsFor(candidates.count, density) points when no density is painted.
 *  Must not: move a point off its vertex. */
export type Seed = (ctx: RunContext, cloud: Cloud) => void

/** The plan (2.9): lays the places, fits their number, gives every cube its place and appends the places that no cube
 *  took as added rows. Yields the name of what it is about to do ('Planning Rows') at least before every growth and
 *  before matching.
 *  Must: write the cloud only at its very end; leave count, positions and normals of the cubes alone.
 *  Must not: lay a place where no candidate is near. */
export type Plan = (ctx: RunContext, cloud: Cloud) => Generator<string, void>

/** One round (2.10): adds 1 to cloud.round; rounds 1 to K.FLOW_ROUNDS move the cubes to their
 *  goals, the rounds after are lattice rounds. Returns the furthest real move in model units; 0 = at rest. A flow round
 *  never returns 0 unless the cloud has no FREE, no LINE and no CORNER cube. A CORNER cube flows to its place as a LINE
 *  cube does, and is on it exactly from round K.FLOW_ROUNDS on.
 *  Must: leave count and added alone, rows of kind HELD and ADDED bit for bit, and rows of kind CORNER and LINE bit
 *  for bit once the flow is over.
 *  Must not: keep state outside the cloud. */
export type Settle = (ctx: RunContext, cloud: Cloud) => number

/** The working mesh of joining: a corner table (2.11). Made by table.ts. */
export interface WorkMesh {
  triangles: number                     // rows of tv in use, dead ones included
  vertices: number
  tv: Int32Array                        // 3 per triangle: the vertex at each corner; -1 = dead triangle
  op: Int32Array                        // 3 per triangle: the corner across the opposite edge; -1 = border
  vc: Int32Array                        // per vertex: one live corner; -1 = removed
  pos: Float64Array                     // xyz per vertex
  row: Int32Array                       // per vertex: the row of the cloud it is (cube or added place); -1 = none
  locked: Uint8Array                    // per corner: 1 = the opposite edge must not flip and is paired last
  dropped: number                       // cubes that became no vertex
}

/** Cut, insert, label, collapse, flip (2.11): the triangle mesh whose vertices are the rows of the cloud, plus the
 *  extras that could not be removed. Yields the name of each stage before it starts.
 *  Must: keep the surface of the model (parts, handles, borders, winding); put every cube at its own position.
 *  Must not: move or drop a cube that does not lie within K.WELD of another. */
export type Triangulate = (ctx: RunContext, cloud: Cloud) => Generator<string, WorkMesh>

/** The result of joining. mesh: rows 0 .. cloud.count-1 are the cubes bit for bit; then every other vertex. */
export interface Joined {
  mesh: Snapshot; dropped: number; splitParts: number
  /** The pairs of triangles between four rows of the cloud, four rows each, as they were before the repair: what
   *  the join of an incremental run (2.13) is given as `prior`. */
  pairs?: Uint32Array
}

/** Pair, repair (2.11): quads only from any WorkMesh that is an oriented manifold with border.
 *  Must: leave no triangle; never remove a pair from the graph, only weigh it.
 *  Must not: move a cube. */
export type Pair = (ctx: RunContext, cloud: Cloud, work: WorkMesh, prior?: Uint32Array) => Generator<string, Joined>

/** Triangulate, then Pair. `prior` (2.13): pairs of the run before, four rows of the cloud each, all of them rows
 *  that lie where they lay. Where the two triangles of such a pair are there again, they are paired first. Without
 *  it nothing is different. */
export type Join = (ctx: RunContext, cloud: Cloud, prior?: Uint32Array) => Generator<string, Joined>

/** The measured figures of the cloud as it is.
 *  Must not: change the cloud. */
export type Measure = (ctx: RunContext, cloud: Cloud) => Pick<Stats, 'points' | 'distMax'>
/** How far the cubes are from where they started. */
export type MeasureCloud = (ctx: RunContext, cloud: Cloud)
  => Pick<Stats, 'held' | 'travelMean' | 'travelMax' | 'onVertex'>
/** The figures of the mesh, from the snapshot alone and the model. Must not: trust anything the join reports. */
export type MeasureQuads = (ctx: RunContext, mesh: Snapshot, cubes: number)
  => Pick<Stats, 'vertices' | 'added' | 'quads' | 'regular' | 'sineMean' | 'weak' | 'folded' | 'distMax'>
