// The contract shared by the engine, the worker and the UI: docs/DESIGN.md, section 3. Change it only by adding.
// createSession(): Session is exported by src/engine/pipeline.ts.
//
// D is the diagonal of the model's bounding box. A candidate is a vertex the cloud may start on: every vertex of the
// model and, with fillGaps on, every vertex filled into a long gap.

export type Vec3 = [number, number, number]

export interface Params {
  density: number            // points of the cloud, percent of the candidates. Default 30; UI range 0.1 to 100
  fillGaps: boolean          // put vertices into long gaps; they count as vertices of the model. Default true
  gapLength: number          // a gap is long from this many typical edges of the model. Default 4; UI range 2 to 50
}

/** The planes that a stroke is mirrored in: for x, y and z the place of a plane across that axis, in model units, or
 *  null for no plane across it. */
export type Mirror = [number | null, number | null, number | null]

/** How a loop around the model was made: a cut through the model at a place, turned about the normal there, and moved
 *  sideways at its handles. */
export interface Ring {
  at: Vec3                   // the place that was clicked, on the surface
  normal: Vec3               // the normal there
  axis: Vec3                 // a unit tangent there: with no turn the cut runs along it
  turn: number               // degrees about the normal
  /** Where along the loop a handle is, 0 to 1 from `at`, and how far the loop is moved sideways there, model units. */
  handles: { along: number; offset: number }[]
}

/** A stroke of paint on the surface of the model, or a value set on one vertex (`single`). */
export interface Stroke {
  id: string
  // What it changes: how many points there are, how sticky they are, or which way they line up. The direction is
  // the one the stroke was drawn in. Merge: points under it that lie closer together than the brush is wide become
  // one, and so do the fine creases there. Seam and flow are lines, not paint: a row of cubes lies on a seam and no
  // quad across it; along a flow, and fading out to `radius` beside it, the rows run its way.
  kind: 'density' | 'magnetism' | 'direction' | 'merge' | 'seam' | 'flow'
  points: number[]           // xyz triples on the source surface, in the order they were drawn
  radius: number             // of the brush, percent of D
  // -1 to 1. Density and magnetism: above 0 adds, below 0 takes away. Direction: above 0 lays the direction of the
  // stroke, below 0 erases painted direction. Merge: above 0 merges, below 0 erases that; how far makes no difference.
  amount: number
  /** Density and magnetism: the stroke only erases. It brings what is painted back towards 0 and never past it, so an
   *  amount below 0 takes from what was added, and one above 0 from what was taken away; the rest stays as it is. */
  erase?: boolean
  /** A seam or flow that ends where it begins. `points` does not repeat the first one. */
  closed?: boolean
  /** What the page keeps to change a loop later. The engine does not look at it. */
  ring?: Ring
  /** Symmetry: the stroke is laid as it is and as its mirror images in these planes, all of them as one stroke: a
   *  vertex takes from the nearest of them, once. */
  mirror?: Mirror
  /** A value set on one vertex, not painted. `points` is the place of the vertex: a candidate, or as near to one as
   *  half the spacing of the candidates there. `amount` is the value the vertex has from now on, whatever is painted
   *  there: -1 to 1 for density and magnetism. For a direction `points` holds a second place, which the direction
   *  runs towards, and `amount` is how firmly it holds, 0 to 1; with 0, or without the second place, the vertex has
   *  no direction. The last one in the list counts. `radius` and `mirror` are not looked at. */
  single?: boolean
}
export interface Guides {
  strokes: Stroke[]
  /** Makes the cloud symmetric: per axis the place of a mirror plane across it, or null. The rows of the side
   *  where the coordinate is larger are laid on the other side as their mirror images, and the cubes of the two
   *  sides stay images of each other while they settle. Lines, corners and held cubes stay as they are. */
  mirror?: Mirror
}

/** The kinds that are paint: they have a value everywhere on the model. */
export type PaintKind = Exclude<Stroke['kind'], 'seam' | 'flow'>

/** The surface that paint is shown on: the model cut to edges of about 1% of D. The same for a model whatever is
 *  painted. */
export interface PaintSurface {
  positions: Float32Array    // xyz per vertex
  normals: Float32Array      // xyz per vertex
  indices: Uint32Array       // three vertices per triangle
}

/** What is painted of one kind, per vertex of the PaintSurface. */
export interface PaintValues {
  kind: PaintKind
  values: Float32Array       // density, magnetism: -1 to 1. direction: how firmly it is painted, 0 to 1
  directions: Float32Array   // direction: xyz of the unit tangent per vertex (one of the four of the cross); else empty
}

/** The vertices that a cloud may start on under given settings: the candidates. */
export interface VertexSet {
  positions: Float32Array    // xyz per vertex
  normals: Float32Array      // xyz per vertex, unit
  spacing: Float32Array      // per vertex: how far apart the vertices are there, model units
  modelVertices: number      // vertices 0 .. modelVertices-1 are the model's own; the rest are filled into long gaps
}

/** The values that one vertex has for the three brushes: what is painted there, or what is set on the vertex. */
export interface PaintAt {
  vertex: number             // which vertex of the VertexSet under the same settings
  density: number            // -1 to 1
  magnetism: number          // -1 to 1
  firmness: number           // of its direction, 0 to 1
  direction: Vec3            // a unit tangent, one of the four of the cross; zeros when it has none
  set: { density: boolean; magnetism: boolean; direction: boolean }   // which of them are set on the vertex itself
}

export interface SourceInput { name: string; positions: Float32Array; indices: Uint32Array }

export interface SourceInfo {
  name: string
  triangles: number; vertices: number
  bboxMin: Vec3; bboxMax: Vec3
  diagonal: number; area: number
  closed: boolean; boundaryEdges: number; components: number
  prepareMs: number
}

/** A row per cube. Rows 0 .. stats.points-1 are the cubes, the same ones in the same rows in every snapshot of a run;
 *  in the final snapshot the vertices that joining added follow them. */
export interface Snapshot {
  points: Float32Array       // xyz of every row
  normals: Float32Array      // the unit normal of the model's surface under each row
  sizes: Float32Array        // the side of each cube, model units
  axes: Float32Array         // xyz per row: a unit tangent, one axis of the cube. The other is normal x axis
  kinds: Uint8Array          // 0 free, 1 on a line, 2 on a corner, 3 held on its vertex, 4 added by joining
  quads: Uint32Array         // four rows of `points` per quad, wound as the model. Empty until the final snapshot
  /** In snapshot 0 of an incremental run only: xyz per cube, the vertex that it starts on. There the cubes that are
   *  kept lie where they came to rest, not on their vertices, so `points` does not say where a cube started. */
  starts?: Float32Array
}

export interface Stats {
  points: number             // the cubes
  distMax: number            // the point furthest from the model's surface, percent of D
  passes: number; ms: number
  stopped: 'settled' | 'maxPasses' | 'cancelled'
  candidates: number         // vertices the cloud could start on: the model's and the filled ones
  filled: number             // of them, filled into long gaps
  typicalEdge: number        // the model's typical edge, percent of D
  held: number               // cubes that are held on their vertex
  restMove: number           // the furthest move of the last round, percent of the cube's side
  travelMean: number         // start to rest, mean over the cubes, in sides of a cube
  travelMax: number
  onVertex: number           // share of the cubes that rest exactly where they started, 0 to 1
  // The figures of the mesh: 0 until the final snapshot, and 0 in a cancelled one.
  vertices: number           // rows of points: cubes and added
  added: number              // vertices that are not cubes
  dropped: number            // cubes that became no vertex (they lay on another)
  quads: number
  regular: number            // share of the inner vertices with four edges, 0 to 1
  sineMean: number           // mean over the quads of the least sine of their corners
  weak: number               // share of the quads whose least sine is under 0.5
  folded: number             // quads that face against the model
  splitParts: number         // parts whose faces had to be split to stay quads only; 0 unless a bug
  msFields: number; msPlan: number; msSettle: number; msJoin: number
  /** An incremental run only: the cubes that it simulated. Every other cube is where the run before left it. */
  simulated?: number
}

// The stages a run reports are, in order: Reading the Surface, Finding Long Gaps, Ordering the Vertices, Reading the
// Paint, Laying Directions, Planning Rows, Settling, Joining into Quads.
export type RunEvent =
  | { kind: 'progress'; stage: string; fraction: number }
  | { kind: 'snapshot'; pass: number; final: boolean; mesh: Snapshot; stats: Stats }

/** How a run is made. */
export interface RunOptions {
  /** Build on the last run of the session that came to its end: simulate only the cubes where something changed
   *  since, and keep every other cube where it came to rest. The run is a whole one all the same when there is no
   *  such run, when the model, the density, the settings of the long gaps or the mirror planes are others, or when
   *  more than half of the cubes changed. Without it every run is a whole one, and the same input gives the same
   *  result bit for bit. */
  incremental?: boolean
}

export interface Session {
  loadSource(input: SourceInput, onProgress?: (stage: string, fraction: number) => void): Promise<SourceInfo>
  run(params: Params, guides: Guides, signal?: { cancelled: boolean }, options?: RunOptions): AsyncGenerator<RunEvent>
  current(): { mesh: Snapshot; stats: Stats } | null
  exportObj(): string
  dispose(): void
  /** The surface that paint is shown on; null before a model is loaded. Made on first use, then kept. */
  paintSurface(): PaintSurface | null
  /** What the strokes of `kind` in `guides` paint, per vertex of paintSurface(). It does not disturb a run. */
  paint(kind: PaintKind, guides: Guides): PaintValues | null
  /** The vertices that the cloud may start on with these settings: only fillGaps and gapLength are looked at. Null
   *  before a model is loaded. Made on first use and kept for the runs with the same settings. */
  vertices(params: Params): VertexSet | null
  /** The values of the vertex nearest to `point`, as a run with these settings and strokes reads them. Null before a
   *  model is loaded. It does not disturb a run. */
  paintAt(params: Params, guides: Guides, point: Vec3): PaintAt | null
  // One method per interactive edit of the current result goes here. It returns only what changed: a patch.
}
