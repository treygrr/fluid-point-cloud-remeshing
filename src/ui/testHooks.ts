// The hooks on window.__app that the browser tests use: docs/DESIGN.md, section 3. Change it only by adding.
// They are always installed, so the tests drive the app that users get, and never its markup.
import type { PaintAt, PaintKind, Params, Snapshot, SourceInfo, Stats, Stroke, Vec3 } from '../engine/types'

export interface TestHooks {
  ready(): Promise<void>
  loadSample(name: string): Promise<SourceInfo>
  setParams(partial: Partial<Params>): void
  run(): Promise<Stats>                  // resolves with the final stats
  state(): { status: 'empty' | 'loading' | 'running' | 'done' | 'error'; source: SourceInfo | null;
             stats: Stats | null; passes: number; error: string | null }
  // For aiming the mouse in tests. x and y are page pixels (clientX, clientY).
  project(point: Vec3): { x: number; y: number }
  pick(x: number, y: number): { point: Vec3; normal: Vec3; distance: number } | null
  // Additions by whoever needs them, each optional.
  setStrokes?(strokes: Stroke[]): void
  strokes?(): readonly Stroke[]          // as they are in the store
  activeTool?(): string                  // '' for no tool, else the kind of its paint
  mesh?(): Snapshot | null               // the result as shown; read it only
  start?(): Snapshot | null              // snapshot 0 of the run that is shown: the cloud on its vertices
  result?(): Snapshot | null             // the last final snapshot that has quads
  setTool?(tool: PaintKind | 'density-lower' | null): void // null: no brush, the mouse turns the view
  brush?(): { radius: number; strength: number }
  setBrush?(partial: { radius?: number; strength?: number }): void
  undo?(): void
  redo?(): void
  paintSettled?(): Promise<void>         // resolves when the paint shown is that of the strokes in the store
  /** What the overlay shows: the kind, how many of its vertices carry paint, and the least and largest value. */
  paintShown?(): { kind: PaintKind; vertices: number; painted: number; min: number; max: number } | null
  /** The value shown at the overlay vertex nearest to a point; null when nothing is shown. */
  paintAt?(point: Vec3): number | null
  /** The colour drawn at page pixel x, y, as [r, g, b] 0 to 255: for checking that paint is seen. */
  pixel?(x: number, y: number): [number, number, number]
  // Symmetry: which mirrors are on.
  setSymmetry?(partial: { x?: boolean; y?: boolean; z?: boolean }): void
  symmetry?(): { x: boolean; y: boolean; z: boolean }
  // The point edit.
  setPointMode?(on: boolean): void       // takes the tool in the hand, or puts it down
  pointSettled?(): Promise<void>         // resolves when the vertices and the values shown are those of the store
  vertices?(): { count: number; modelVertices: number } | null     // the vertices that can be selected
  selectPoint?(point: Vec3 | null): void // the point whose square is nearest to a place; null for none
  /** The selected point by the vertex that it starts on: where that is, whether a point starts on it in the run
   *  shown, and its values. `mirrored` has the vertices that its mirror images start on. */
  point?(): { vertex: number; position: Vec3; filled: boolean; starts: boolean | null; values: PaintAt | null;
              angle: number; mirrored: Vec3[] } | null
  setPoint?(kind: Exclude<PaintKind, 'merge'>, amount: number, angle?: number): void  // sets a value of the selected vertex
  resetPoint?(kind: Exclude<PaintKind, 'merge'>): void
  /** What the viewport has drawn for the point edit and the symmetry. `rings` counts every point that is ringed,
   *  `outlines` those of them that are squares of the cloud; `dots` is 0: none is drawn on the vertices. `cubes`
   *  says whether the cubes are drawn. */
  pointDrawn?(): { dots: number; marks: number; rings: number; crosses: boolean; planes: number; outlines?: number;
                   cubes?: boolean }
  /** The selected point as it is drawn: the row of its square in the snapshot shown (-1 when no point starts on its
   *  vertex in this run), where that square lies, and the same of its mirror images. */
  pointSquare?(): { row: number; position: Vec3; size: number; mirrored: { row: number; position: Vec3 }[] } | null
  /** The cloud itself is made symmetric across the mirrors that are on: a setting of a run. */
  setMirrorCloud?(on: boolean): void
  mirrorCloud?(): boolean
  // Seams and flow.
  setLineTool?(id: 'seam' | 'loop' | 'flow' | null): void
  linesDrawn?(): { lines: number; handles: number }
  /** The places of the handles of the loop that is being changed, and how it is turned. */
  loop?(): { id: string; turn: number; handles: Vec3[] } | null
}

declare global {
  interface Window { __app?: TestHooks }
}
