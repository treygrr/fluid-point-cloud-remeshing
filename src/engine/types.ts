// The contract shared by the engine, the worker and the UI (docs/DESIGN.md).
// createSession(): Session is exported by src/engine/pipeline.ts.
//
// D is the diagonal of the model's bounding box. A candidate is a vertex the cloud may start on: every vertex of the
// model and, with fillGaps on, every vertex filled into a long gap.

import type { Farm } from './bake/bake'
import type { Baked, BakeSettings, Material, Picture, Skin } from './bake/types'

export type Vec3 = [number, number, number]

export interface Params {
  density: number            // spheres of the cloud, percent of the candidates. Default 30; UI range 0.1 to 100
  fillGaps: boolean          // put vertices into long gaps; they count as vertices of the model. Default true
  gapLength: number          // a gap is long from this many typical edges of the model. Default 4; UI range 2 to 50
  relaxPasses: number        // passes of Relax over the whole film once the simulation is complete. Default 4; UI range 0 to 100
}

/** `skin`: what the file has for its triangles besides their places; for baking only. */
export interface SourceInput { name: string; positions: Float32Array; indices: Uint32Array; skin?: Skin }

/** A line over the surface that the squares have to go along, as around an eye: xyz of its points in their order. The
 *  first loops are the ones that matter most: a later one makes way where there is no room for both. */
export interface Loop { name: string; closed: boolean; points: Float32Array }

/** A plane across an axis of the model, and the side of it that is kept: 1 where the numbers are larger. */
export interface Mirror { axis: 0 | 1 | 2; at: number; side: 1 | -1 }
/** The plane that a model is most alike on both sides of. `off`: how unlike it is all the same, percent of D. */
export interface MirrorGuess { axis: 0 | 1 | 2; at: number; off: number }

export interface SourceInfo {
  name: string
  triangles: number; vertices: number
  bboxMin: Vec3; bboxMax: Vec3
  diagonal: number; area: number
  closed: boolean; boundaryEdges: number; components: number
  prepareMs: number
  /** Where it could be made the same on both sides: a plane across every axis, the best first. */
  symmetry?: MirrorGuess[]
}

/** Points with what belongs to each: the spheres of the fluid, or the vertices of the rebuilt mesh.
 *
 *  Of the fluid, a row is a sphere. It lies on the model with its middle, and holds a square: the square lies in the
 *  surface under the sphere, has the side `sizes`, and its sides run along `axes` and normal x axes. The four corners
 *  of the square are the anchors of the sphere, so the sphere has the radius side / sqrt(2). `quads` is empty.
 *
 *  Of the mesh, a row is a vertex, and `quads` holds the faces. */
export interface Snapshot {
  points: Float32Array       // xyz of every row
  normals: Float32Array      // the unit normal of the model's surface under each row
  sizes: Float32Array        // the side of each square, model units
  axes: Float32Array         // xyz per row: a unit tangent, one axis of the square. The other is normal x axis
  kinds: Uint8Array          // of a sphere: 0 loose, still on its vertex; 1 in the film.
                             // of a vertex: 0 free, 1 on a hard line, 2 on a corner, 4 added by joining
  quads: Uint32Array         // four rows of `points` per quad, wound as the model
  /** Of the fluid at rest only: xyz of the four anchors of every sphere, each on the surface of the model or on the
   *  hard line that it is held on. Counter-clockwise seen from outside. */
  anchors?: Float32Array
  /** Of the fluid at rest only: the spheres that are connected, two rows per connection. Two are connected when a
   *  side of the square of one is a side of the square of the other. */
  links?: Uint32Array
  /** With `links`: per sphere, how many of its four sides have neither a sphere nor a hard line on them. */
  open?: Uint8Array
}

export interface Stats {
  spheres: number            // the spheres of the fluid
  loose: number              // of them, those that the film has not reached yet
  rounds: number; ms: number
  stopped: 'settled' | 'cancelled'
  candidates: number         // vertices the cloud could start on: the model's and the filled ones
  filled: number             // of them, filled into long gaps
  typicalEdge: number        // the model's typical edge, percent of D
  holds: number              // places on the hard lines of the model where the film is held
  restMove: number           // the furthest move of the last round, percent of the side of the square
  travelMean: number         // start to rest, mean over the spheres, in sides of a square
  added: number              // spheres that were made for a place in the film with no loose sphere near it
  dropped: number            // spheres that no place in the film was left for
  loops: number              // of the loops that were given, those that the squares go along,
  loopNames: string[]        // and which these are
  relaxed: number            // passes of Relax over the whole film after the simulation was complete
  connected: number          // share of the spheres with a sphere or a hard line on all four sides, 0 to 1
  msFields: number; msFluid: number
  // The figures of the rebuilt mesh: 0 until it is rebuilt.
  bonded: number             // share of the anchors that lie with three others, or on a hold, 0 to 1
  whole: number              // share of the squares that are a face of the mesh as they are, 0 to 1
  vertices: number
  quads: number
  regular: number            // share of the inner vertices with four edges, 0 to 1
  open: number               // edges with one quad: the end of the mesh, or a hole in it
  crowded: number            // edges with more than two quads: there it is no surface
  sineMean: number           // mean over the quads of the least sine of their corners
  weak: number               // share of the quads whose least sine is under 0.5
  folded: number             // quads that face against the model
  distMax: number            // the vertex furthest from the model's surface, percent of D
  msRebuild: number
}

// The stages a run reports are, in order: Reading the Surface, Finding Long Gaps, Ordering the Vertices, Laying
// Directions, Planning the Squares, Simulating Surface Tension, Relaxing the Film.
export type RunEvent =
  | { kind: 'progress'; stage: string; fraction: number }
  | { kind: 'snapshot'; pass: number; final: boolean; mesh: Snapshot; stats: Stats }

/** Move slides the spheres under the brush along the surface; Relax lets surface tension act on them. */
export type BrushTool = 'move' | 'relax'

/** One event of a brush stroke on the fluid at rest. A stroke is a `begin`, any number of `drag`, and an `end`.
 *  Lengths are in model units. */
export interface BrushEvent {
  phase: 'begin' | 'drag' | 'end'
  tool: BrushTool
  point: Vec3                // where the middle of the brush is, on the fluid
  normal: Vec3               // the normal of the fluid there
  delta: Vec3                // how far the brush went since the event before: what Move slides the spheres by
  radius: number
  strength: number           // 0 to 1
}

/** The fluid after a brush event or a step through the strokes, and how many strokes can be taken back and redone. */
export interface Brushed { mesh: Snapshot; undo: number; redo: number
  /** When the stroke is over: Stats.connected of the fluid as it is now. */
  connected?: number
}

export interface Session {
  loadSource(input: SourceInput, onProgress?: (stage: string, fraction: number) => void): Promise<SourceInfo>
  /** Makes the model the same on both sides of a plane: what is on the side that is kept, and that in the mirror. Null:
   *  the model as it was loaded. Forgets the fluid. Returns the model as it now is. */
  setSymmetry(mirror: Mirror | null, onProgress?: (stage: string, fraction: number) => void): Promise<{ info: SourceInfo; shape: SourceInput }>
  /** The lines that the squares go along from the next run on. */
  setLoops(loops: Loop[]): void
  /** Simulates the fluid: the spheres start on vertices of the model and surface tension draws them into a film of
   *  squares that meet at their anchors. Every round gives a snapshot of the spheres; the final one has the anchors. */
  run(params: Params, signal?: { cancelled: boolean }): AsyncGenerator<RunEvent>
  /** Rebuilds the model from the film of the last run that came to rest: a mesh of quads only that has the surface
   *  of the model. Throws when there is no such film. */
  rebuild(): Promise<{ mesh: Snapshot; stats: Stats }>
  /** A brush event on the fluid at rest. The fluid that an `end` gives has its anchors; the mesh that was rebuilt
   *  before the stroke is no longer the fluid's, and is forgotten. Throws when there is no fluid at rest. */
  brush(event: BrushEvent): Brushed
  /** Takes the last stroke back (-1) or does it again (1). Nothing changes when there is none. */
  history(step: -1 | 1): Brushed
  /** Brush events that were made on another fluid of this model, once more on this one. Null when there are none. */
  replay(events: readonly BrushEvent[]): Brushed | null
  /** Keeps the fluid at rest as it is, with its strokes, while others are simulated. Two are kept: the first one that was
   *  set aside, and the last. Throws when there is none. */
  setAside(): void
  /** The last fluid that was set aside is the fluid again, or the first, and then no other is kept. Throws when there is none. */
  bringBack(first?: boolean): Brushed & { stats: Stats }
  /** The fluid of the last run, and the mesh if it has been rebuilt since. */
  current(): { fluid: Snapshot; mesh: Snapshot | null; stats: Stats } | null
  /** What the model is painted with. A picture goes to its place in the list; those sent before stay. */
  setPaint(materials: Material[], pictures: { at: number; picture: Picture }[]): void
  /** Unwraps the rebuilt mesh and bakes onto it what the original has. `farm` traces the rows of the texture; without
   *  one this thread does. Throws when there is no mesh, and when it is cancelled. */
  bake(settings: BakeSettings, options?: {
    farm?: Farm; onProgress?: (stage: string, fraction: number) => void; signal?: { cancelled: boolean }
  }): Promise<Baked>
  /** The maps of the last bake and the mesh with its texture layout, as files in one ZIP. */
  bakeFiles(): Promise<Uint8Array<ArrayBuffer>>
  /** The rebuilt mesh as OBJ; before it is rebuilt, the spheres as points. */
  exportObj(): string
  dispose(): void
}
