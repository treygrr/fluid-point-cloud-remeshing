// Puts window.__app in place: see testHooks.ts.
import { useBrushStore, useViewStore } from './store'
import type { AppStore } from './store'
import type { Viewport } from './viewport/Viewport'

export function installTestHooks(store: AppStore, viewport: () => Viewport | null): void {
  const view = useViewStore(), brush = useBrushStore()
  window.__app = {
    async ready() {
      while (!viewport()) await new Promise(resolve => setTimeout(resolve, 10))
    },
    loadSample: name => store.loadSample(name),
    setParams: partial => store.setParams(partial),
    run: () => store.run(),
    rebuild: () => store.rebuild(),
    state: () => ({
      status: store.status, source: store.source, stats: store.stats, rounds: store.stats?.rounds ?? 0,
      settled: store.settled, error: store.error, tool: brush.tool, undo: store.undoCount, redo: store.redoCount,
    }),
    fluid: () => store.fluid,
    mesh: () => store.mesh,
    drawn: () => viewport()?.counts() ?? null,
    setView: partial => { Object.assign(view.settings, partial) },
  }
}
