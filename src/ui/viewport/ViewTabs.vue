<script setup lang="ts">
// The views as tabs over the viewport: what is looked at. The dot is on the view of the step that is worked on. Looking at
// another one changes nothing.
import { computed } from 'vue'
import { VIEWS, infoOf } from '../steps'
import type { ViewName } from '../steps'
import { useAppStore, useViewStore } from '../store'

const store = useAppStore(), view = useViewStore()
const own = computed(() => infoOf(store.step).view)
const there = (name: ViewName): boolean => name === own.value || ({ base: store.source, fluid: store.fluid, mesh: store.mesh, baked: store.baked })[name] !== null
</script>

<template>
  <div class="tabs" role="tablist" aria-label="Views">
    <button
      v-for="(v, i) in VIEWS" :key="v.view" role="tab" class="tab" :class="{ on: view.shown === v.view, own: own === v.view }" :aria-selected="view.shown === v.view"
      :data-view="v.view" :disabled="!there(v.view)" :title="`${v.help} (${i + 1})`" @click="view.shown = v.view"
    >{{ v.label }}</button>
  </div>
</template>

<style scoped>
.tabs { display: flex; align-self: stretch; min-width: 0; overflow-x: auto; scrollbar-width: none; }
.tab { position: relative; flex: none; padding: 0 13px; color: var(--text-dim); background: none; border: 0; border-bottom: 2px solid transparent; cursor: pointer; }
.tab:hover:not(:disabled) { color: var(--text); }
.tab:disabled { opacity: 0.5; cursor: default; }
.tab.on { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }
.tab.own::after { content: ''; position: absolute; top: 7px; right: 5px; width: 5px; height: 5px; background: var(--accent); border-radius: 50%; }
</style>
