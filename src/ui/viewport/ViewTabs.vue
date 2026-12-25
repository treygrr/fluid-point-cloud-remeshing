<script setup lang="ts">
// The views as tabs over the viewport: what is looked at. The dot is on the view of the step that is worked on. Looking at
// another one changes nothing.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { VIEWS, infoOf } from '../steps'
import type { ViewName } from '../steps'
import { useAppStore, useViewStore } from '../store'

const store = useAppStore(), view = useViewStore()
const own = computed(() => infoOf(store.step).view)
const tabs = ref<HTMLElement | null>(null)
/** Where the tabs do not all fit they can be moved sideways: the one that is shown is brought into sight. */
function bringIn(): void {
  const box = tabs.value, tab = box?.querySelector<HTMLElement>('.on')
  if (box && tab) box.scrollTo({ left: tab.offsetLeft - (box.clientWidth - tab.offsetWidth) / 2, behavior: 'smooth' })
}
watch(() => view.shown, bringIn, { flush: 'post' })
onMounted(() => window.addEventListener('resize', bringIn))
onBeforeUnmount(() => window.removeEventListener('resize', bringIn))
const there = (name: ViewName): boolean => name === own.value || ({ base: store.source, fluid: store.fluid, mesh: store.mesh, baked: store.baked })[name] !== null
</script>

<template>
  <div ref="tabs" class="tabs" role="tablist" aria-label="Views">
    <button
      v-for="(v, i) in VIEWS" :key="v.view" role="tab" class="tab" :class="{ on: view.shown === v.view, own: own === v.view }" :aria-selected="view.shown === v.view"
      :data-view="v.view" :disabled="!there(v.view)" :title="`${v.help} (${i + 1})`" @click="view.shown = v.view"
    >{{ v.label }}</button>
  </div>
</template>

<style scoped>
.tabs { position: relative; display: flex; align-self: stretch; min-width: 0; overflow-x: auto; scrollbar-width: none; overscroll-behavior: contain; }
.tab { position: relative; flex: none; padding: 0 13px; color: var(--text-dim); background: none; border: 0; border-bottom: 2px solid transparent; cursor: pointer; }
@media (hover: hover) { .tab:hover:not(:disabled) { color: var(--text); } }
.tab:disabled { opacity: 0.5; cursor: default; }
.tab.on { color: var(--text); font-weight: 600; border-bottom-color: var(--accent); }
.tab.own::after { content: ''; position: absolute; top: 7px; right: 5px; width: 5px; height: 5px; background: var(--accent); border-radius: 50%; }
@media (max-width: 760px), (max-height: 500px) {
  /* More of them are to be had where they fade out. */
  .tabs { padding: 0 8px; mask-image: linear-gradient(90deg, transparent, #000 10px calc(100% - 10px), transparent); }
  .tab { min-width: 44px; padding: 0 10px; }
}
</style>
