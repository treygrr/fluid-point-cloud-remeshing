// Puts window.__app in place: see testHooks.ts.
import { useBrushStore, useViewStore } from './store'
import type { AppStore, Look } from './store'
import type { Viewport } from './viewport/Viewport'

export function installTestHooks(store: AppStore, viewport: () => Viewport | null): void {
  const view = useViewStore(), brush = useBrushStore()
  window.__app = {
    async ready() {
      while (!viewport()) await new Promise(resolve => setTimeout(resolve, 10))
    },
    loadSample: name => store.loadSample(name),
    setParams: partial => store.setParams(partial),
    async setSymmetry(on, plane) {
      if (plane) store.choosePlane(plane)
      await store.setSymmetry(on)
    },
    face: () => ({ state: store.face, loops: store.loops.map(({ name, points }) => ({ name, points })) }),
    run: () => store.run(),
    rebuild: () => store.rebuild(),
    async bake(settings) {
      Object.assign(store.bakeSettings, settings)
      const { size, charts, used, missed, range, reach, ms, msUnwrap, maps } = await store.bake()
      return { size, charts, used, missed, range, reach, ms, msUnwrap, maps: Object.keys(maps) }
    },
    baked: () => store.baked,
    bakeFiles: () => store.bakeFiles(),
    setLook: look => { store.look = look as Look },
    look: (from, nearer, at) => viewport()?.lookFrom(from, nearer, at),
    state: () => ({
      status: store.status, source: store.source, stats: store.stats, rounds: store.stats?.rounds ?? 0,
      settled: store.settled, error: store.error, tool: brush.tool, undo: store.undoCount, redo: store.redoCount,
    }),
    fluid: () => store.fluid,
    mesh: () => store.mesh,
    drawn: () => viewport()?.counts() ?? null,
    setView: partial => { Object.assign(view.settings, partial) },
    showView(name) {
      if (name === 'all') { if (view.panes.length < 4) view.toggleAll() } else if (name) view.open(name)
      return view.panes.map(p => p.view)
    },
  }
}
