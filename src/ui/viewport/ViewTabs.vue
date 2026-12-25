<script setup lang="ts">
// The views as tabs over the viewport. A press shows one alone; dragged into the viewport it goes beside what is there.
import { useAppStore, useViewStore } from '../store'
import { drag, startDrag } from './dock'
import { VIEWS } from './layout'
import type { ViewName } from './layout'

const store = useAppStore(), view = useViewStore()
const ready = (name: ViewName): boolean => ({ base: store.source, fluid: store.fluid, mesh: store.mesh, baked: store.baked })[name] !== null
</script>

<template>
  <div class="tabs" role="tablist" aria-label="Views">
    <button
      v-for="(v, i) in VIEWS" :key="v.view" role="tab" class="tab" :class="{ on: view.shows(v.view), dim: !ready(v.view), held: drag.view === v.view }"
      :aria-selected="view.shows(v.view)" :data-view="v.view" :title="`${v.help} Press to show it alone (${i + 1}), or drag it into the view to see it beside the others.`"
      @pointerdown="startDrag($event, v.view, () => view.open(v.view))" @keydown.enter="view.open(v.view)" @keydown.space.prevent="view.open(v.view)"
    >{{ v.label }}</button>
    <span class="gap" />
    <button
      class="btn small" :class="{ on: view.panes.length === 4 }" :aria-pressed="view.panes.length === 4" data-action="all-views"
      title="Shows all four views at once, or goes back to one (5)." @click="view.toggleAll()"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM12 4v16M4 12h16" /></svg>All Four
    </button>
  </div>
  <Teleport to="body">
    <span v-if="drag.view" class="ghost" :style="{ left: `${drag.x}px`, top: `${drag.y}px` }">{{ VIEWS.find(v => v.view === drag.view)?.label }}</span>
  </Teleport>
</template>

<style scoped>
.tabs { display: flex; align-items: center; gap: 2px; height: 30px; padding: 0 10px; background: var(--panel); border-bottom: 1px solid var(--line); }
.tab { height: 100%; padding: 0 13px; color: var(--text-dim); background: none; border: 0; border-bottom: 2px solid transparent; cursor: grab; touch-action: none; }
.tab:hover { color: var(--text); }
.tab.on { color: var(--text); border-bottom-color: var(--accent); }
.tab.dim { opacity: 0.6; }
.tab.held { opacity: 0.4; }
.gap { flex: 1; }
.ghost { position: fixed; z-index: 20; transform: translate(10px, 10px); padding: 4px 10px; color: var(--accent-text); background: var(--accent);
  border-radius: 4px; pointer-events: none; }
</style>
