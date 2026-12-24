<script setup lang="ts">
// Every field of Stats, and what is known about the model. What the lines say is in results.ts.
import { computed } from 'vue'
import { useAppStore } from '../store'
import { modelLines, resultSections } from './results'

const store = useAppStore()

const sections = computed(() => [
  ...resultSections(store.stats, store.mesh !== null, store.status === 'running'),
  { title: 'Model', note: undefined, lines: modelLines(store.source, store.stats) },
])
</script>

<template>
  <div data-role="results">
    <section v-for="section in sections" :key="section.title" class="group">
      <h3>{{ section.title }} <span v-if="section.note" class="dim note">{{ section.note }}</span></h3>
      <dl>
        <div v-for="item in section.lines" :key="item.label" :title="item.help">
          <dt>{{ item.label }}</dt><dd class="num" :class="{ warn: item.warn }">{{ item.value }}</dd>
        </div>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.note { font-weight: 400; }
dl > div { display: flex; justify-content: space-between; gap: 8px; line-height: 20px; }
dt { color: var(--text-dim); white-space: nowrap; }
dd { text-align: right; white-space: nowrap; }
.warn { color: var(--warn); font-weight: 600; }
</style>
