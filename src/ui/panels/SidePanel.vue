<script setup lang="ts">
// The tab area on the right; see tabs.ts.
import { computed, ref } from 'vue'
import { panelTabs } from './tabs'

const selected = ref('results')
const tab = computed(() => panelTabs.find(t => t.id === selected.value) ?? panelTabs[0])
</script>

<template>
  <aside class="side">
    <div class="tabs" role="tablist">
      <button
        v-for="t in panelTabs" :key="t.id" role="tab" :aria-selected="t.id === tab.id" :data-tab="t.id"
        @click="selected = t.id"
      >{{ t.label }}</button>
    </div>
    <div class="content"><KeepAlive><component :is="tab.component" :key="tab.id" /></KeepAlive></div>
  </aside>
</template>

<style scoped>
.side { display: flex; flex-direction: column; min-height: 0; background: var(--panel); border-left: 1px solid var(--line); }
.tabs { display: flex; flex: none; height: 31px; border-bottom: 1px solid var(--line); }
.tabs button { padding: 0 12px; color: var(--text-dim); background: none; border: 0; border-bottom: 2px solid transparent;
  cursor: pointer; }
.tabs button[aria-selected='true'] { color: var(--text); border-bottom-color: var(--accent); }
.content { flex: 1; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; scrollbar-width: thin; }
</style>
