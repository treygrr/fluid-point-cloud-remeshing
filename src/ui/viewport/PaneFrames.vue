<script setup lang="ts">
// What lies over the panes of the viewport: their names, the lines between them, what is missing in one, and where a view
// that is dragged would go.
import { computed } from 'vue'
import { useAppStore, useViewStore } from '../store'
import { drag, stage, startDrag } from './dock'
import { VIEWS, labelOf } from './layout'
import type { Box, Divider, ViewName } from './layout'

const store = useAppStore(), view = useViewStore()
const busy = computed(() => store.status === 'running' || store.status === 'loading')
const place = ({ x, y, w, h }: Box): Record<string, string> => ({ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` })
function missing(name: ViewName): string {
  if (!store.source || (busy.value && name === 'fluid')) return ''
  const there = { base: store.source, fluid: store.fluid, mesh: store.mesh, baked: store.baked }[name]
  return there ? '' : VIEWS.find(v => v.view === name)!.empty
}

function resize(event: PointerEvent, { path, way, room }: Divider): void {
  const line = event.currentTarget as HTMLElement
  line.setPointerCapture(event.pointerId)
  line.onpointermove = e => {
    const all = stage.value?.getBoundingClientRect()
    if (!all) return
    view.setShare(path, way === 'row' ? ((e.clientX - all.left) / all.width - room.x) / room.w : ((e.clientY - all.top) / all.height - room.y) / room.h)
  }
  line.onpointerup = line.onpointercancel = () => { line.onpointermove = line.onpointerup = line.onpointercancel = null }
}
</script>

<template>
  <div class="frames">
    <div v-for="pane in view.panes" :key="pane.view" class="pane" :style="place(pane)" :data-pane="pane.view">
      <span v-if="view.panes.length > 1" class="name">
        <button :title="'Drag it to another place. Press twice to show it alone.'" @pointerdown="startDrag($event, pane.view)" @dblclick="view.open(pane.view)">{{ labelOf(pane.view) }}</button>
        <button class="close" :aria-label="`Close ${labelOf(pane.view)}`" title="Close" @click="view.close(pane.view)">×</button>
      </span>
      <p v-if="missing(pane.view)" class="missing">{{ missing(pane.view) }}</p>
    </div>
    <i v-for="line in view.dividers" :key="line.path" class="line" :class="line.way" :style="place(line)" title="Drag to change the sizes." @pointerdown="resize($event, line)" />
    <div v-if="drag.over" class="target" :style="place(drag.over.box)" data-role="drop-target" />
  </div>
</template>

<style scoped>
.frames { position: absolute; inset: 0; pointer-events: none; }
.pane { position: absolute; }
.name { position: absolute; left: 8px; top: 8px; display: inline-flex; background: #23272fdd; border: 1px solid var(--line); border-radius: 4px; pointer-events: auto; }
.name button { height: 21px; padding: 0 8px; background: none; border: 0; cursor: grab; touch-action: none; }
.name .close { padding: 0 7px; color: var(--text-dim); border-left: 1px solid var(--line); cursor: pointer; }
.name .close:hover { color: var(--text); }
.missing { position: absolute; inset: 0; display: grid; place-items: center; padding: 20px; color: var(--text-dim); text-align: center; }
.line { position: absolute; pointer-events: auto; touch-action: none; }
.line::before { content: ''; position: absolute; background: var(--line); }
.line:hover::before { background: var(--accent); }
.line.row { padding: 0 4px; margin-left: -4px; cursor: col-resize; }
.line.row::before { left: 3px; width: 2px; top: 0; bottom: 0; }
.line.column { padding: 4px 0; margin-top: -4px; cursor: row-resize; }
.line.column::before { top: 3px; height: 2px; left: 0; right: 0; }
.target { position: absolute; background: #f0913a33; border: 2px solid var(--accent); border-radius: 4px; }
</style>
