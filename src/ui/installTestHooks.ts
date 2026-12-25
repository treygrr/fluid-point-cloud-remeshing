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
      if (store.step !== 'open') await store.enter('open')
      if (plane) store.choosePlane(plane)
      await store.setSymmetry(on)
    },
    face: () => ({ state: store.face, applied: store.applied?.length ?? 0, waiting: store.loopsWaiting, loops: store.loops.map(({ name, points }) => ({ name, points })) }),
    async step(to) {
      if (to) await store.enter(to)
      return store.step
    },
    async applyLoops() {
      await store.applyLoops()
      return store.applied?.map(l => l.name) ?? null
    },
    warning: () => store.warning && { title: store.warning.title, losses: store.warning.losses },
    async run() {
      if (store.step !== 'fluid') {
        const auto = store.autoRun
        store.autoRun = false
        try { await store.enter('fluid') } finally { store.autoRun = auto }
      }
      return store.run()
    },
    async rebuild() {
      if (store.step === 'mesh') return store.rebuild()
      await store.enter('mesh')
      return store.stats!
    },
    async bake(settings) {
      if (store.step !== 'bake') await store.enter('bake')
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
      step: store.step, settled: store.settled, error: store.error, tool: brush.tool, undo: store.undoCount, redo: store.redoCount, strokes: store.strokeCount,
    }),
    fluid: () => store.fluid,
    mesh: () => store.mesh,
    drawn: () => viewport()?.counts() ?? null,
    setView: partial => { Object.assign(view.settings, partial) },
    showView(name) {
      if (name) view.shown = name
      return view.shown
    },
  }
}
