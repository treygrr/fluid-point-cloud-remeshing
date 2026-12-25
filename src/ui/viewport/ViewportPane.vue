<script setup lang="ts">
// The middle of the app: the three.js viewport with its view options and the progress of the run. Here the store
// meets the viewport: what the store holds is handed over to be drawn.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { count } from '../format'
import SymmetryQuestion from '../panels/SymmetryQuestion.vue'
import ViewMenu from '../panels/ViewMenu.vue'
import { BRUSH_SIZE, BRUSH_STRENGTH, useAppStore, useBrushStore, useViewStore } from '../store'
import type { Tool } from '../store'
import { attachBrush } from './brushInput'
import { attachLoops } from './loopInput'
import { stage } from './dock'
import { VIEWS } from './layout'
import PaneFrames from './PaneFrames.vue'
import ViewTabs from './ViewTabs.vue'
import { Viewport } from './Viewport'

const store = useAppStore()
const view = useViewStore()
const brush = useBrushStore()
const host = ref<HTMLElement | null>(null)
const viewport = shallowRef<Viewport | null>(null)
const failure = ref<string | null>(null)

const TOOLS: readonly { tool: Tool; label: string; key: string; title: string }[] = [
  { tool: 'orbit', label: 'Orbit', key: 'Esc', title: 'The pointer turns the view.' },
  { tool: 'move', label: 'Move', key: 'G',
    title: 'Drag the bubbles along the surface; those nearer the middle of the brush go further. Hold Shift to relax instead.' },
  { tool: 'relax', label: 'Relax', key: 'R',
    title: 'Lets surface tension even out the bubbles under the brush. Hold Shift to move instead.' },
]

function onKey(event: KeyboardEvent): void {
  const target = event.target
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return
  if (target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox') return
  const key = event.key.toLowerCase()
  if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
    event.preventDefault()
    if (key === 'y' || event.shiftKey) store.redo()
    else store.undo()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (key === '[') brush.resize(-1)
  else if (key === ']') brush.resize(1)
  if (event.repeat) return
  if (key >= '1' && key <= '4') view.open(VIEWS[Number(key) - 1].view)
  else if (key === '5') view.toggleAll()
  else if (key === 'home' || key === '.') viewport.value?.frame()
  else if (key === 'escape') brush.tool = 'orbit'
  else if (key === 'g' && store.canBrush) brush.tool = 'move'
  else if (key === 'r' && store.canBrush) brush.tool = 'relax'
}

let detachBrush: (() => void) | undefined, detachLoops: (() => void) | undefined
/** A brush is chosen and there is a fluid to use it on. */
const brushing = computed(() => brush.tool !== 'orbit' && store.canBrush)
watch(brushing, on => { if (on) view.need('fluid') })

// Where one view is shown at a time, it is the one that something was made for last.
watch(() => store.sourceMesh, () => view.follow('base'))
watch(() => store.status, status => { if (status === 'running') view.follow('fluid') })
watch(() => store.mesh, (mesh, before) => { if (mesh && !before && !brushing.value) view.follow('mesh') })
watch(() => store.baked, baked => { if (baked) view.follow('baked'); else if (store.mesh && view.shows('baked')) view.follow('mesh') })
watch(() => store.asking || store.adjusting, on => { if (on) view.need('base') })

watch(() => store.sourceMesh, () => viewport.value?.setSource(store.sourceMesh, store.source, store.coat))
watch(() => store.coat, () => viewport.value?.setCoat(store.coat))
watch(() => store.fluid, () => viewport.value?.setFluid(store.fluid))
watch(() => store.mesh, () => viewport.value?.setMesh(store.mesh))
watch(() => store.baked, () => viewport.value?.setBaked(store.baked))
watch(() => store.look, () => viewport.value?.setLook(store.look))
const middle = computed(() => (store.asking ? store.plane : null))
watch(middle, plane => viewport.value?.setMiddle(plane), { flush: 'post' })
watch([() => store.loopsUsed, () => store.adjusting], () => viewport.value?.setLoops(store.loopsUsed, store.adjusting))
watch(() => view.panes, panes => viewport.value?.setPanes(panes))
watch(view.settings, () => viewport.value?.setView(view.settings))

onMounted(() => {
  if (!host.value) return
  try {
    viewport.value = new Viewport(host.value)
  } catch (reason) {
    failure.value = `The 3D view could not start: ${reason instanceof Error ? reason.message : String(reason)}`
    return
  }
  window.addEventListener('keydown', onKey)
  const vp = viewport.value
  vp.setView(view.settings)
  vp.setPanes(view.panes)
  vp.setSource(store.sourceMesh, store.source, store.coat)
  vp.setFluid(store.fluid)
  vp.setMesh(store.mesh)
  vp.setBaked(store.baked)
  vp.setLook(store.look)
  vp.setMiddle(middle.value)
  vp.setLoops(store.loopsUsed, store.adjusting)
  detachLoops = attachLoops(host.value, vp, store)
  detachBrush = attachBrush(host.value, vp, store, brush)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  detachBrush?.()
  detachLoops?.()
  viewport.value?.dispose()
  viewport.value = null
})

const busy = computed(() => store.status === 'running' || store.status === 'loading' || store.status === 'rebuilding' || store.status === 'baking')
const statusText = computed(() => {
  switch (store.status) {
    case 'empty': return 'No model'
    case 'loading': return `Loading: ${store.progress.stage}`
    case 'running': return store.progress.stage || 'Running'
    case 'rebuilding': return 'Rebuilding the Model'
    case 'baking': return store.progress.stage || 'Baking'
    case 'error': return 'Error'
    case 'done':
      if (store.asking) return 'Symmetry on or off?'
      if (!store.stats) return 'Ready'
      if (store.stats.stopped === 'cancelled') return 'Cancelled'
      if (store.baked) return 'Baked'
      return store.mesh ? 'Rebuilt' : 'Fluid at rest: ready to rebuild'
  }
  return ''
})
const figure = computed(() => {
  if (!store.stats) return ''
  return store.mesh ? `${count(store.stats.quads)} quads` : `${count(store.stats.spheres)} spheres`
})
/** The button for both meshes at once: on when both are smooth. */
const smooth = computed({
  get: () => view.settings.smooth && view.settings.sourceSmooth,
  set: on => { view.settings.smooth = view.settings.sourceSmooth = on },
})

defineExpose({ viewport })
</script>

<template>
  <main class="pane">
    <div class="options">
      <span class="segmented" role="group" aria-label="Tool">
        <button
          v-for="t in TOOLS" :key="t.tool" class="btn small" :class="{ on: brush.tool === t.tool }"
          :aria-pressed="brush.tool === t.tool" :data-action="`tool-${t.tool}`"
          :disabled="t.tool !== 'orbit' && !store.canBrush"
          :title="t.tool === 'orbit' || store.canBrush ? `${t.title} (${t.key})` : 'Simulate the fluid first: the brushes work on the bubbles at rest.'"
          @click="brush.tool = t.tool"
        >{{ t.label }}</button>
      </span>
      <template v-if="brushing">
        <label class="slide" title="How large the brush is on the screen. [ and ] make it smaller and larger.">
          Size
          <input v-model.number="brush.size" type="range" :min="BRUSH_SIZE.least" :max="BRUSH_SIZE.most" step="1" data-role="brush-size">
        </label>
        <label class="slide" title="How much of the way the bubbles go.">
          Strength
          <input v-model.number="brush.strength" type="range" :min="BRUSH_STRENGTH.least" :max="BRUSH_STRENGTH.most" step="0.05" data-role="brush-strength">
        </label>
      </template>
      <button
        v-if="store.undoCount > 0 || store.redoCount > 0 || brushing" class="btn small" data-action="undo"
        :disabled="store.undoCount === 0 || !store.canBrush" title="Takes the last brush stroke back (Ctrl+Z, Cmd+Z)" @click="store.undo()"
      >Undo</button>
      <button
        v-if="store.undoCount > 0 || store.redoCount > 0 || brushing" class="btn small" data-action="redo"
        :disabled="store.redoCount === 0 || !store.canBrush" title="Does the stroke again (Shift+Ctrl+Z, Shift+Cmd+Z)" @click="store.redo()"
      >Redo</button>
      <span class="gap" />
      <button
        class="btn small" :class="{ on: smooth }" :aria-pressed="smooth" data-action="smooth"
        title="Shades the model and the rebuilt mesh smooth; Show has a switch for each. Hard edges stay hard. It changes how they look, not the mesh."
        @click="smooth = !smooth"
      >Smooth Shading</button>
      <ViewMenu />
      <button class="btn small" title="Show the whole model (Home)" :disabled="!store.source" @click="viewport?.frame()">
        Frame
      </button>
    </div>

    <ViewTabs />

    <div ref="stage" class="stage">
      <div ref="host" class="host" data-role="viewport" />
      <PaneFrames v-if="!failure" />
      <p v-if="failure" class="empty">{{ failure }}</p>
      <p v-else-if="!store.source && !busy" class="empty">
        <b>Drop a model here</b>OBJ, STL, PLY, GLB, GLTF or FBX. Or choose one under Samples.
      </p>
      <div v-if="store.error" class="error" role="alert">
        <span>{{ store.error }}</span>
        <button class="btn small" @click="store.dismissError()">Close</button>
      </div>
      <div v-else-if="store.notice" class="error notice" role="status" data-role="notice">
        <span>{{ store.notice }}</span>
        <button class="btn small" @click="store.notice = null">Close</button>
      </div>
      <SymmetryQuestion v-if="store.asking && !failure" />
    </div>

    <footer class="status" data-role="status">
      <span class="name" :title="store.source?.name">{{ store.source?.name ?? '' }}</span>
      <span class="text dim">{{ statusText }}</span>
      <span class="track"><i :style="{ width: `${busy ? store.progress.fraction * 100 : 0}%` }" /></span>
      <span class="pass num dim">Round {{ store.source ? store.progress.pass : '–' }}</span>
      <span class="figure num">{{ figure }}</span>
    </footer>
  </main>
</template>

<style scoped>
.pane { display: grid; grid-template-rows: auto auto minmax(0, 1fr) 24px; min-width: 0; min-height: 0; }
.options { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-height: 31px; padding: 3px 10px;
  background: var(--panel); border-bottom: 1px solid var(--line); }
.gap { flex: 1; }
.slide { display: inline-flex; align-items: center; gap: 6px; color: var(--text-dim); white-space: nowrap; }
.slide input { width: 92px; }
.stage { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
.host { position: absolute; inset: 0; }
.host :deep(canvas) { display: block; touch-action: none; }
.empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 5px; color: var(--text-dim); pointer-events: none; }
.empty b { font-size: 16px; font-weight: 600; color: var(--text); }
.error { position: absolute; left: 50%; top: 52px; transform: translateX(-50%); display: flex; align-items: center;
  gap: 12px; width: max-content; max-width: calc(100% - 32px); padding: 8px 10px 8px 12px; background: #4a2522;
  border: 1px solid var(--bad); border-radius: 5px; user-select: text; -webkit-user-select: text; }
.notice { background: var(--panel-raised); border-color: var(--warn); max-width: min(620px, calc(100% - 32px)); line-height: 1.45; }
.status { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) 120px 70px 110px; align-items: center;
  gap: 10px; padding: 0 10px; background: var(--panel); border-top: 1px solid var(--line); white-space: nowrap; }
.status > span { overflow: hidden; text-overflow: ellipsis; }
.track { height: 4px; background: var(--field); border-radius: 2px; }
.track i { display: block; height: 100%; background: var(--accent); }
.figure { text-align: right; }
</style>
