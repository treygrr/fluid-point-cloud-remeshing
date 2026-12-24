// Puts window.__app in place, for the browser tests: see testHooks.ts.
import { nextTick } from 'vue'
import type { PaintValues } from '../engine/types'
import { useSeamStore } from './seams'
import { useViewStore } from './store'
import type { AppStore } from './store'
import { POINT_TOOL } from './tools/point'
import { activateTool } from './tools/registry'
import type { Viewport } from './viewport/Viewport'

/** The next frame that is drawn; or a moment, on a page that draws none because it is not seen. */
function nextFrame(): Promise<void> {
  return new Promise(resolve => {
    const late = setTimeout(resolve, 200)
    requestAnimationFrame(() => {
      clearTimeout(late)
      resolve()
    })
  })
}

export function installTestHooks(store: AppStore, viewport: () => Viewport | null): void {
  const view = useViewStore(), seams = useSeamStore()
  const ready = (): Viewport => {
    const vp = viewport()
    if (!vp) throw new Error('The viewport is not ready.')
    return vp
  }
  /** What the viewport pane hands to the viewport to draw. */
  const paint = (): PaintValues | null => view.settings.paint ? store.paintValues : null

  window.__app = {
    async ready() {
      while (!viewport()) await new Promise(resolve => setTimeout(resolve, 10))
    },
    loadSample: name => store.loadSample(name),
    setParams: partial => store.setParams(partial),
    run: () => store.run(),
    state: () => ({
      status: store.status, source: store.source, stats: store.stats, passes: store.stats?.passes ?? 0,
      error: store.error,
    }),
    project(point) {
      const vp = ready()
      const box = vp.canvas.getBoundingClientRect(), at = vp.project(point)
      return { x: box.left + at.x, y: box.top + at.y }
    },
    pick: (x, y) => viewport()?.pick(x, y) ?? null,
    setStrokes: strokes => store.setStrokes(strokes),
    strokes: () => store.strokes,
    activeTool: () => store.brushTool ?? '',
    mesh: () => store.snapshot,
    start: () => store.start,
    result: () => store.result,
    setTool: tool => store.setTool(tool),
    brush: () => ({ radius: store.brush.radius, strength: store.brush.strength }),
    setBrush: partial => store.setBrush(partial),
    undo: () => store.undo(),
    redo: () => store.redo(),
    async paintSettled() {
      await store.paintSettled()
      await nextTick()             // the pane hands it to the viewport
      await nextFrame()            // and the viewport draws it
    },
    paintShown() {
      const shown = paint()
      if (!shown) return null
      let painted = 0, min = Infinity, max = -Infinity
      for (const value of shown.values) {
        if (value !== 0) painted++
        if (value < min) min = value
        if (value > max) max = value
      }
      const vertices = shown.values.length
      return { kind: shown.kind, vertices, painted, min: vertices ? min : 0, max: vertices ? max : 0 }
    },
    paintAt(point) {
      const shown = paint(), surface = store.paintSurface
      if (!shown || !surface) return null
      const p = surface.positions
      let nearest = -1, least = Infinity
      for (let v = 0; v < shown.values.length; v++) {
        const d = (p[v * 3] - point[0]) ** 2 + (p[v * 3 + 1] - point[1]) ** 2 + (p[v * 3 + 2] - point[2]) ** 2
        if (d < least) { least = d; nearest = v }
      }
      return nearest < 0 ? null : shown.values[nearest]
    },
    pixel: (x, y) => ready().pixel(x, y),
    setSymmetry: partial => store.setSymmetry(partial),
    symmetry: () => ({ ...store.symmetry }),
    setPointMode: on => activateTool(on ? POINT_TOOL : 'orbit'),
    async pointSettled() {
      await store.pointSettled()
      await store.paintSettled()
      await nextTick()
      await nextFrame()
    },
    vertices: () => store.vertices
      && { count: store.vertices.positions.length / 3, modelVertices: store.vertices.modelVertices },
    selectPoint: point => store.selectPoint(point && { point }),
    point: () => store.point && {
      vertex: store.point.vertex, position: store.point.position, filled: store.point.filled,
      starts: store.pointStarts, values: store.pointValues, angle: store.pointAngle,
      mirrored: store.pointMirrored.map(image => image.position),
    },
    setPoint: (kind, amount, angle) => store.setPoint(kind, amount, angle),
    resetPoint: kind => store.resetPoint(kind),
    pointDrawn: () => ready().pointCounts(),
    pointSquare() {
      const { selected, mirrored } = store.pointShown
      return selected && {
        row: selected.row, position: selected.position, size: selected.size,
        mirrored: mirrored.map(image => ({ row: image.row, position: image.position })),
      }
    },
    setMirrorCloud: on => store.setMirrorCloud(on),
    mirrorCloud: () => store.mirrorCloud,
    setLineTool: id => activateTool(id ?? 'orbit'),
    linesDrawn: () => ready().lineCounts(),
    loop: () => seams.selected && { id: seams.selected.id, turn: seams.selected.ring.turn, handles: seams.handles },
  }
}
