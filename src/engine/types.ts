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

/** A stroke of paint on the surface of the model, or a value set on one vertex (`single`). */
export interface Stroke {
  id: string
  // What it changes: how many points there are, how sticky they are, or which way they line up. The direction is
  // the one the stroke was drawn in.
  kind: 'density' | 'magnetism' | 'direction'
  points: number[]           // xyz triples on the source surface, in the order they were drawn
  radius: number             // of the brush, percent of D
  // -1 to 1. Density and magnetism: above 0 adds, below 0 takes away. Direction: above 0 lays the direction of the
  // stroke, below 0 erases painted direction.
  amount: number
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
export interface Guides { strokes: Stroke[] }

export type PaintKind = Stroke['kind']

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
}

// The stages a run reports are, in order: Reading the Surface, Finding Long Gaps, Ordering the Vertices, Reading the
// Paint, Laying Directions, Planning Rows, Settling, Joining into Quads.
export type RunEvent =
  | { kind: 'progress'; stage: string; fraction: number }
  | { kind: 'snapshot'; pass: number; final: boolean; mesh: Snapshot; stats: Stats }

export interface Session {
  loadSource(input: SourceInput, onProgress?: (stage: string, fraction: number) => void): Promise<SourceInfo>
  run(params: Params, guides: Guides, signal?: { cancelled: boolean }): AsyncGenerator<RunEvent>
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
