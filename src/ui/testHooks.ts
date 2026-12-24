// The hooks on window.__app that browser tests and scripts use. They are always installed, so they drive the app that
// users get, and never its markup.
import type { Params, Snapshot, SourceInfo, Stats } from '../engine/types'

export interface TestHooks {
  ready(): Promise<void>
  loadSample(name: string): Promise<SourceInfo>
  setParams(partial: Partial<Params>): void
  run(): Promise<Stats>                  // simulates the fluid; resolves with the final stats
  rebuild(): Promise<Stats>              // rebuilds the mesh from the fluid at rest
  state(): { status: 'empty' | 'loading' | 'running' | 'rebuilding' | 'done' | 'error'; source: SourceInfo | null;
             stats: Stats | null; rounds: number; settled: boolean; error: string | null;
             tool: string; undo: number; redo: number }
  fluid(): Snapshot | null               // the spheres as shown; read it only
  mesh(): Snapshot | null                // the rebuilt mesh; null until it is rebuilt
  /** What the viewport draws. */
  drawn(): { spheres: number; squares: number; anchors: number; links: number; quads: boolean; model: boolean } | null
  setView(partial: Record<string, boolean>): void
}

declare global {
  interface Window { __app?: TestHooks }
}
