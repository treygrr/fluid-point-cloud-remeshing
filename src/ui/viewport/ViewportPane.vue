<script setup lang="ts">
// The view of the model: the tabs, the eye and the info of the view that is shown, the brushes, and the three.js viewport.
// Here the store meets the viewport: what the store holds is handed over to be drawn.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from '../Icon.vue'
import InfoPanel from '../panels/InfoPanel.vue'
import SymmetryQuestion from '../panels/SymmetryQuestion.vue'
import ViewPanel from '../panels/ViewPanel.vue'
import Popover from '../Popover.vue'
import { VIEWS, infoOf, labelOf } from '../steps'
import { BRUSH_SIZE, BRUSH_STRENGTH, useAppStore, useBrushStore, useViewStore } from '../store'
import type { Tool } from '../store'
import { attachBrush } from './brushInput'
import { attachLoops } from './loopInput'
import FaceQuestion from './FaceQuestion.vue'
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
  if (store.warning) return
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
  if (key >= '1' && key <= '4') document.querySelector<HTMLElement>(`[data-view=${VIEWS[Number(key) - 1].view}]`)?.click()
  else if (key === 'home' || key === '.') viewport.value?.frame()
  else if (key === 'escape') brush.tool = 'orbit'
  else if (key === 'g' && store.canBrush) brush.tool = 'move'
  else if (key === 'r' && store.canBrush) brush.tool = 'relax'
}

let detachBrush: (() => void) | undefined, detachLoops: (() => void) | undefined
/** A brush is chosen and there is a fluid to use it on. */
const brushing = computed(() => brush.tool !== 'orbit' && store.canBrush)
/** The points of the loops can be taken: not while a brush is. */
const adjusting = computed(() => store.adjusting && brush.tool === 'orbit')

// The view follows the step, and what is made in it. What the user looks at in the meantime is up to the tabs.
const own = computed(() => infoOf(store.step).view)
watch(() => store.step, () => { brush.tool = 'orbit'; view.shown = own.value })
watch(() => store.source, () => { view.shown = own.value })
watch(() => store.status, status => { if (status === 'running') view.shown = 'fluid' })
watch(() => store.baked, baked => { if (baked) view.shown = 'baked' })
watch(brushing, on => { if (on) view.shown = 'fluid' })

watch(() => store.sourceMesh, () => viewport.value?.setSource(store.sourceMesh, store.source, store.coat))
watch(() => store.coat, () => viewport.value?.setCoat(store.coat))
watch(() => store.fluid, () => viewport.value?.setFluid(store.fluid))
watch(() => store.mesh, () => viewport.value?.setMesh(store.mesh))
watch(() => store.baked, () => viewport.value?.setBaked(store.baked))
watch(() => store.look, () => viewport.value?.setLook(store.look))
const middle = computed(() => (store.asking ? store.plane : null))
watch(middle, plane => viewport.value?.setMiddle(plane), { flush: 'post' })
watch([() => store.loopsUsed, adjusting], () => viewport.value?.setLoops(store.loopsUsed, adjusting.value))
watch(() => view.shown, shown => viewport.value?.show(shown))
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
  vp.show(view.shown)
  vp.setSource(store.sourceMesh, store.source, store.coat)
  vp.setFluid(store.fluid)
  vp.setMesh(store.mesh)
  vp.setBaked(store.baked)
  vp.setLook(store.look)
  vp.setMiddle(middle.value)
  vp.setLoops(store.loopsUsed, adjusting.value)
  detachLoops = attachLoops(host.value, vp, store, () => adjusting.value)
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
/** What is still to be done before the view of the step has something to show. */
const hint = computed(() => {
  if (busy.value || view.shown !== own.value) return ''
  if (store.step === 'fluid' && !store.fluid) return 'Press Simulate to fill the model with bubbles.'
  return store.step === 'bake' && !store.baked ? 'Not baked yet: this is the plain mesh.' : ''
})

defineExpose({ viewport })
</script>

<template>
  <main class="pane">
    <div class="tabbar">
      <ViewTabs />
      <span class="gap" />
      <button class="btn round" aria-label="Show the whole model" title="Show the whole model (Home)" data-action="frame" :disabled="!store.source" @click="viewport?.frame()"><Icon name="frame" /></button>
      <Popover :key="`eye-${view.shown}`" :title="`Show in ${labelOf(view.shown)}`" icon="eye" action="show"><ViewPanel :view="view.shown" /></Popover>
      <Popover :key="`info-${view.shown}`" :title="`${labelOf(view.shown)} Info`" icon="info" action="info"><InfoPanel :view="view.shown" /></Popover>
    </div>

    <div v-if="store.canBrush" class="tools" data-role="tools">
      <span class="segmented" role="group" aria-label="Tool">
        <button
          v-for="t in TOOLS" :key="t.tool" class="btn" :class="{ on: brush.tool === t.tool }" :aria-pressed="brush.tool === t.tool"
          :data-action="`tool-${t.tool}`" :title="`${t.title} (${t.key})`" @click="brush.tool = t.tool"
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
      <template v-if="store.undoCount > 0 || store.redoCount > 0 || brushing">
        <button class="btn round" aria-label="Undo" data-action="undo" :disabled="store.undoCount === 0" title="Takes the last brush stroke back (Ctrl+Z, Cmd+Z)" @click="store.undo()"><Icon name="undo" /></button>
        <button class="btn round" aria-label="Redo" data-action="redo" :disabled="store.redoCount === 0" title="Does the stroke again (Shift+Ctrl+Z, Shift+Cmd+Z)" @click="store.redo()"><Icon name="redo" /></button>
      </template>
    </div>

    <div class="stage">
      <div ref="host" class="host" data-role="viewport" />
      <i v-if="busy" class="track"><i :style="{ width: `${store.progress.fraction * 100}%` }" /></i>
      <p v-if="failure" class="empty">{{ failure }}</p>
      <p v-else-if="!store.source && !busy" class="empty">
        <b>Drop a model here</b>OBJ, STL, PLY, GLB, GLTF or FBX. Or try a sample.
      </p>
      <p v-else-if="hint" class="hint">{{ hint }}</p>
      <div v-if="store.error" class="error" role="alert">
        <span>{{ store.error }}</span>
        <button class="btn small" @click="store.dismissError()">Close</button>
      </div>
      <div v-else-if="store.notice" class="error notice" role="status" data-role="notice">
        <span>{{ store.notice }}</span>
        <button class="btn small" @click="store.notice = null">Close</button>
      </div>
      <SymmetryQuestion v-if="store.asking && !failure" />
      <FaceQuestion v-if="store.step === 'face' && store.status === 'done' && (store.placing !== null || (store.face === 'none' && store.loops.length === 0))" />
    </div>
  </main>
</template>

<style scoped>
.pane { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.tabbar { display: flex; flex: none; align-items: center; gap: 6px; height: 38px; padding: 0 10px 0 2px; background: var(--panel); border-bottom: 1px solid var(--line); }
.tools { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 5px 12px; min-height: 38px; padding: 4px 10px; background: var(--panel); border-bottom: 1px solid var(--line); }
.gap { flex: 1; }
.slide { display: inline-flex; align-items: center; gap: 6px; color: var(--text-dim); white-space: nowrap; }
.slide input { width: 92px; }
.stage { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.host { position: absolute; inset: 0; }
.host :deep(canvas) { display: block; touch-action: none; }
.track { position: absolute; inset: 0 0 auto; height: 3px; background: var(--field); }
.track i { display: block; height: 100%; background: var(--accent); }
.empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 5px; padding: 20px; color: var(--text-dim); text-align: center; pointer-events: none; }
.empty b { font-size: 16px; font-weight: 600; color: var(--text); }
.hint { position: absolute; left: 50%; bottom: 16px; width: max-content; max-width: calc(100% - 32px); padding: 6px 12px; color: var(--text-dim); background: #23272fdd; border-radius: 14px; transform: translateX(-50%); pointer-events: none; }
.error { position: absolute; left: 50%; top: 16px; z-index: 3; transform: translateX(-50%); display: flex; align-items: center;
  gap: 12px; width: max-content; max-width: calc(100% - 32px); padding: 8px 10px 8px 12px; background: #4a2522;
  border: 1px solid var(--bad); border-radius: 5px; user-select: text; -webkit-user-select: text; }
.notice { background: var(--panel-raised); border-color: var(--warn); max-width: min(620px, calc(100% - 32px)); line-height: 1.45; }
</style>
