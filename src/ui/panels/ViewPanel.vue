<script setup lang="ts">
// What is drawn in the viewport: the model, the cubes of the cloud, the quads of the result, and the paint of the
// selected brush.
import { useViewStore } from '../store'
import type { ViewSettings } from '../store'

const view = useViewStore()

const SWITCHES: { key: keyof ViewSettings; label: string; help: string }[] = [
  { key: 'source', label: 'Model', help: 'The model that was loaded.' },
  { key: 'cloud', label: 'Cubes', help: 'The cubes of the cloud.' },
  { key: 'quads', label: 'Quads', help: 'The quads of the result, with their edges.' },
  { key: 'paint', label: 'Paint', help: 'What is painted with the selected brush, in its colour.' },
]
</script>

<template>
  <details class="group" open data-role="show">
    <summary>Show</summary>
    <div class="switches">
      <label v-for="item in SWITCHES" :key="item.key" class="check" :title="item.help">
        <input v-model="view.settings[item.key]" type="checkbox" :data-show="item.key">{{ item.label }}
      </label>
    </div>
  </details>
</template>

<style scoped>
.switches { display: flex; flex-wrap: wrap; gap: 4px 14px; min-height: 22px; align-items: center; }
</style>
