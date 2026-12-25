// The hooks on window.__app that browser tests and scripts use. They are always installed, so they drive the app that
// users get, and never its markup.
import type { Baked, BakeSettings } from '../engine/bake/types'
import type { Params, Snapshot, SourceInfo, Stats } from '../engine/types'

export interface TestHooks {
  ready(): Promise<void>
  loadSample(name: string): Promise<SourceInfo>
  setParams(partial: Partial<Params>): void
  /** Answers the question that is asked when a file was opened, or changes it later; resolves when the face was looked for. */
  setSymmetry(on: boolean, plane?: { axis?: 0 | 1 | 2; side?: 1 | -1 }): Promise<void>
  /** The loops around the eyes, the nose, the mouth and the ears. */
  face(): { state: string; loops: { name: string; points: [number, number, number][] }[] }
  run(): Promise<Stats>                  // simulates the fluid; resolves with the final stats
  rebuild(): Promise<Stats>              // rebuilds the mesh from the fluid at rest
  bake(settings?: Partial<BakeSettings>): Promise<Pick<Baked, 'size' | 'charts' | 'used' | 'missed' | 'range' | 'reach' | 'ms' | 'msUnwrap'> & { maps: string[] }>
  baked(): Baked | null                  // the maps; read them only
  bakeFiles(): Promise<Uint8Array>
  setLook(look: string): void
  /** Moves the camera: from which side, and how much nearer than where the whole model is seen. */
  look(from: [number, number, number], nearer?: number, at?: [number, number, number]): void
  state(): { status: 'empty' | 'loading' | 'running' | 'rebuilding' | 'baking' | 'done' | 'error'; source: SourceInfo | null;
             stats: Stats | null; rounds: number; settled: boolean; error: string | null;
             tool: string; undo: number; redo: number }
  fluid(): Snapshot | null               // the spheres as shown; read it only
  mesh(): Snapshot | null                // the rebuilt mesh; null until it is rebuilt
  /** What the viewport draws. */
  drawn(): { spheres: number; squares: number; anchors: number; links: number; quads: boolean; model: boolean } | null
  setView(partial: Record<string, boolean>): void
  /** Shows one view alone, or all four; without a name it only says which are shown. */
  showView(view?: 'base' | 'fluid' | 'mesh' | 'baked' | 'all'): string[]
}

declare global {
  interface Window { __app?: TestHooks }
}
