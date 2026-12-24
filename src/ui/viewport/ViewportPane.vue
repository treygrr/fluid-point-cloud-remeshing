<script setup lang="ts">
// The middle of the app: the three.js viewport with its view options, the settings of the active tool and the
// progress of the run. Here the store meets the viewport: what the store holds is handed over to be drawn, and the
// pointer is passed on to the active tool.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Snapshot } from '../../engine/types'
import { count } from '../format'
import ViewMenu from '../panels/ViewMenu.vue'
import { useSeamStore } from '../seams'
import { useAppStore, useViewStore } from '../store'
import { activateTool, activeTool, modifiersOf, toolForShortcut } from '../tools/registry'
import type { ToolContext, ToolPointer } from '../tools/registry'
import { Viewport } from './Viewport'
import type { SurfaceHit } from './Viewport'

const store = useAppStore()
const seams = useSeamStore()
const view = useViewStore()
const host = ref<HTMLElement | null>(null)
const viewport = shallowRef<Viewport | null>(null)
const failure = ref<string | null>(null)
let pressedId: number | null = null
let lastMove: PointerEvent | null = null         // while the pointer is over the viewport

const context = (): ToolContext | null => viewport.value && { store, viewport: viewport.value }

// ---- Pointer ---------------------------------------------------------------------------------------------------

function pointerOf(event: PointerEvent, vp: Viewport): ToolPointer {
  const box = vp.canvas.getBoundingClientRect()
  return {
    hit: vp.pick(event.clientX, event.clientY),
    x: event.clientX - box.left, y: event.clientY - box.top,
    pressed: pressedId === event.pointerId,
    ...modifiersOf(event), pressure: event.pressure, event,
  }
}

/** Hears a press before the camera does, and says for this press whom the left button belongs to: the tool when it
 *  takes the press, else the view. So a brush paints on the model, and beside the model the same drag turns the view. */
function onDown(event: PointerEvent): void {
  const c = context(), tool = activeTool.value
  if (!c || pressedId !== null) return
  if (event.button !== 0 || !tool.onDown) {
    c.viewport.setLeftButtonOrbits(!tool.onDown)
    return
  }
  pressedId = event.pointerId
  const taken = tool.onDown(pointerOf(event, c.viewport), c) !== false
  c.viewport.setLeftButtonOrbits(!taken)
  if (taken) c.viewport.canvas.setPointerCapture(event.pointerId)
  else pressedId = null
}
function onMove(event: PointerEvent): void {
  const c = context(), tool = activeTool.value
  lastMove = event
  if (!c) return
  const pointer = pointerOf(event, c.viewport)
  tool.onMove?.(pointer, c)
  // No ring while a button turns or moves the view.
  showRing(event.buttons !== 0 && !pointer.pressed ? null : pointer.hit)
}
function onUp(event: PointerEvent): void {
  const c = context()
  if (!c || event.pointerId !== pressedId || event.button !== 0) return
  const pointer = pointerOf(event, c.viewport)
  pressedId = null
  activeTool.value.onUp?.(pointer, c)
}
function cancelPress(): void {
  const c = context()
  if (!c || pressedId === null) return
  pressedId = null
  activeTool.value.onCancel?.(c)
}
function onLeave(): void {
  lastMove = null
  showRing(null)
  const c = context()
  if (c) activeTool.value.onLeave?.(c)
}

/** The ring of the brush: on the model under the pointer, while a brush is selected. With symmetry on there is one
 *  at every mirror image of that place too. */
function showRing(hit: SurfaceHit | null): void {
  const flow = seams.tool?.id === 'flow'           // its ring is as wide as it reaches
  viewport.value?.setBrush(
    (store.tool || flow) && hit ? { point: hit.point, normal: hit.normal } : null, flow ? seams.reach : store.brush.radius,
    store.mirror,
  )
}
function showRingAtPointer(): void {
  showRing(lastMove && viewport.value ? viewport.value.pick(lastMove.clientX, lastMove.clientY) : null)
}

watch(activeTool, (tool, before) => {
  const c = context()
  if (!c) return
  if (pressedId !== null) before.onCancel?.(c)
  pressedId = null
  before.onDeactivate?.(c)
  useTool()
  tool.onActivate?.(c)
  showRingAtPointer()
}, { flush: 'sync' })
watch(() => [store.brush.radius, seams.reach, store.mirror], showRingAtPointer)

function useTool(): void {
  const tool = activeTool.value
  viewport.value?.setLeftButtonOrbits(!tool.onDown)
  if (viewport.value) viewport.value.canvas.style.cursor = tool.cursor ?? 'default'
}

// ---- Keys ------------------------------------------------------------------------------------------------------

function onKey(event: KeyboardEvent): void {
  const target = event.target
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return
  if (target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox') return
  const key = event.key.toLowerCase()
  if (event.ctrlKey || event.metaKey) {
    // Back and forth over the strokes: Ctrl or Cmd with Z, and with Shift and Z or with Y.
    const redo = key === 'y' || (key === 'z' && event.shiftKey)
    if (event.altKey || (!redo && key !== 'z')) return
    event.preventDefault()
    if (redo) store.redo()
    else store.undo()
    return
  }
  if (event.altKey || event.repeat) return
  if (key === 'escape') {
    if (pressedId !== null) cancelPress()
    else activateTool('orbit')
    return
  }
  const c = context()
  if (c && activeTool.value.onKey?.(key, c)) {
    event.preventDefault()
    if (lastMove && pressedId === null) activeTool.value.onMove?.(pointerOf(lastMove, c.viewport), c)
    return
  }
  const tool = toolForShortcut(key)
  if (tool) activateTool(tool.id)
  else if (key === 'home' || key === '.') viewport.value?.frame()
}

/** Ctrl, Alt and Shift change what a brush does, also while the pointer rests. */
function onModifier(event: KeyboardEvent): void {
  const c = context(), tool = activeTool.value
  if (!c || !lastMove || !tool.onMove || !['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return
  tool.onMove({ ...pointerOf(lastMove, c.viewport), ...modifiersOf(event) }, c)
}

// ---- What is shown ---------------------------------------------------------------------------------------------

let kept: Snapshot | null = null                 // the result that is drawn dimmed

function showSource(): void {
  viewport.value?.setSource(store.sourceMesh, store.source)
  showRing(null)
}
/** The newest snapshot, and under it, dimmed, the last result with quads until the run has quads of its own. */
function showResult(): void {
  const vp = viewport.value
  if (!vp) return
  vp.setResult(store.snapshot)
  const under = store.result !== store.snapshot ? store.result : null
  if (under !== kept) vp.setKept(kept = under)
}
function showPaintSurface(): void {
  viewport.value?.setPaintSurface(store.paintSurface)
  showPaint()
}
function showPaint(): void {
  viewport.value?.setPaint(view.settings.paint ? store.paintValues : null)
}
function showView(): void {
  viewport.value?.setView(view.settings)
}
/** The planes of the mirrors, while there is something in the hand that they mirror: a brush, or the point edit. */
function showMirror(): void {
  viewport.value?.setMirror(store.tool || store.pointMode || seams.tool ? store.mirror : null)
}
/** The seams and flows, with the one in the hand, and the handles of the loop that is being changed. */
function showLines(): void {
  viewport.value?.setLines(seams.shown, seams.handles)
}
/** The point edit: while it is on its marks are drawn, and the cubes that it selects. */
function showPointMode(): void {
  viewport.value?.setPointMode(store.pointMode)
}
/** The points with a value set on them, of the kind that is shown, each on its square. */
function showPointMarks(): void {
  viewport.value?.setPointMarks(store.paintKind ?? store.pointKind, store.pointMarks)
}
/** The square under the pointer, the selected one and its mirror images, where they are in the snapshot shown. */
function showPointRings(): void {
  const { hover, selected, mirrored } = store.pointShown
  viewport.value?.setPointRings(hover, selected, mirrored)
}

watch(() => store.sourceMesh, () => { cancelPress(); showSource(); showMirror() })
watch(() => [store.mirror, store.tool, store.pointMode, seams.tool], showMirror)
watch(() => [seams.shown, seams.handles], showLines)
watch(() => seams.tool, tool => { if (tool) view.settings.seams = true })
watch(() => store.pointMode, showPointMode)
watch(() => [store.pointMarks, store.paintKind], showPointMarks)
// Who takes a brush or the point edit in the hand wants to see its paint: a switch that was left off goes on again.
watch(() => store.paintKind, kind => { if (kind) view.settings.paint = true })
watch(() => store.pointShown, showPointRings)
watch(() => [store.snapshot, store.result], showResult)
watch(() => store.paintSurface, showPaintSurface)
watch(() => [store.paintValues, view.settings.paint], showPaint)
watch(view.settings, showView)

onMounted(() => {
  if (!host.value) return
  try {
    viewport.value = new Viewport(host.value)
  } catch (reason) {
    failure.value = `The 3D view could not start: ${reason instanceof Error ? reason.message : String(reason)}`
    return
  }
  const { canvas } = viewport.value
  // On the way down to the canvas: before the camera's own listener there.
  host.value.addEventListener('pointerdown', onDown, { capture: true })
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', cancelPress)
  canvas.addEventListener('pointerleave', onLeave)
  window.addEventListener('keydown', onKey)
  window.addEventListener('keydown', onModifier)
  window.addEventListener('keyup', onModifier)
  useTool()
  showView(); showSource(); showResult(); showPaintSurface()
  showMirror(); showPointMode(); showPointMarks(); showPointRings(); showLines()
})
onBeforeUnmount(() => {
  host.value?.removeEventListener('pointerdown', onDown, { capture: true })
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('keydown', onModifier)
  window.removeEventListener('keyup', onModifier)
  viewport.value?.dispose()
  viewport.value = null
})

// ---- Status ----------------------------------------------------------------------------------------------------

const busy = computed(() => store.status === 'running' || store.status === 'loading')
const statusText = computed(() => {
  switch (store.status) {
    case 'empty': return 'No model'
    case 'loading': return `Loading: ${store.progress.stage}`
    case 'running': return store.progress.stage || 'Running'
    case 'error': return 'Error'
    case 'done': return !store.stats ? 'Ready' : store.stats.stopped === 'cancelled' ? 'Cancelled' : 'Done'
  }
  return ''
})
/** The button for both meshes at once: on when both are smooth. */
const smooth = computed({
  get: () => view.settings.smooth && view.settings.sourceSmooth,
  set: on => { view.settings.smooth = view.settings.sourceSmooth = on },
})
const strip = computed(() => activeTool.value.settings !== undefined || activeTool.value.hint !== undefined)

defineExpose({ viewport })
</script>

<template>
  <main class="pane">
    <div class="options">
      <span class="gap" />
      <button
        class="btn small" :class="{ on: smooth }" :aria-pressed="smooth" data-action="smooth"
        title="Shades both meshes smooth; Show has a switch for each. Hard edges stay hard. It changes how they look, not the mesh."
        @click="smooth = !smooth"
      >Smooth Shading</button>
      <ViewMenu />
      <button class="btn small" title="Show the whole model (Home)" :disabled="!store.source" @click="viewport?.frame()">
        Frame
      </button>
    </div>

    <div class="stage">
      <div ref="host" class="host" data-role="viewport" />
      <div v-if="strip" class="tool" data-role="tool-settings">
        <component :is="activeTool.settings" v-if="activeTool.settings" />
        <span v-if="activeTool.hint" class="dim">{{ activeTool.hint }}</span>
      </div>
      <p v-if="failure" class="empty">{{ failure }}</p>
      <p v-else-if="!store.source && !busy" class="empty">
        <b>Drop a model here</b>OBJ, STL, PLY, GLB, GLTF or FBX. Or choose one under Samples.
      </p>
      <div v-if="store.error" class="error" role="alert">
        <span>{{ store.error }}</span>
        <button class="btn small" @click="store.dismissError()">Close</button>
      </div>
    </div>

    <footer class="status" data-role="status">
      <span class="name" :title="store.source?.name">{{ store.source?.name ?? '' }}</span>
      <span class="text dim">{{ statusText }}</span>
      <span class="track"><i :style="{ width: `${busy ? store.progress.fraction * 100 : 0}%` }" /></span>
      <span class="pass num dim">Pass {{ store.source ? store.progress.pass : '–' }}</span>
      <span class="figure num">{{ store.stats ? `${count(store.stats.points)} points` : '' }}</span>
    </footer>
  </main>
</template>

<style scoped>
.pane { display: grid; grid-template-rows: auto minmax(0, 1fr) 24px; min-width: 0; min-height: 0; }
.options { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-height: 31px; padding: 3px 10px;
  background: var(--panel); border-bottom: 1px solid var(--line); }
.gap { flex: 1; }
.stage { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
.host { position: absolute; inset: 0; }
.host :deep(canvas) { display: block; touch-action: none; }
.tool { position: absolute; top: 8px; left: 8px; max-width: calc(100% - 16px); padding: 7px 10px;
  background: #23272fee; border: 1px solid var(--line); border-radius: 5px; }
.empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 5px; color: var(--text-dim); pointer-events: none; }
.empty b { font-size: 16px; font-weight: 600; color: var(--text); }
.error { position: absolute; left: 50%; top: 52px; transform: translateX(-50%); display: flex; align-items: center;
  gap: 12px; width: max-content; max-width: calc(100% - 32px); padding: 8px 10px 8px 12px; background: #4a2522;
  border: 1px solid var(--bad); border-radius: 5px; user-select: text; -webkit-user-select: text; }
.status { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) 120px 54px 100px; align-items: center;
  gap: 10px; padding: 0 10px; background: var(--panel); border-top: 1px solid var(--line); white-space: nowrap; }
.status > span { overflow: hidden; text-overflow: ellipsis; }
.track { height: 4px; background: var(--field); border-radius: 2px; }
.track i { display: block; height: 100%; background: var(--accent); }
.figure { text-align: right; }
</style>
