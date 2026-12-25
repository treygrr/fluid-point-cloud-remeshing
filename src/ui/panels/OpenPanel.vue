<script setup lang="ts">
// The first step: the model, whether both of its sides are the same, and its textures.
import { computed } from 'vue'
import { SAMPLE_NAMES } from '../../engine/testmeshes'
import { sheet } from '../Popover.vue'
import { useAppStore } from '../store'
import PicturesPanel from './PicturesPanel.vue'
import PlaneChoice from './PlaneChoice.vue'

const store = useAppStore()
const busy = computed(() => !store.source || store.asking || store.status !== 'done')
const again = (): void => { if (store.mirror) void store.setSymmetry(true) }

const LABELS: Record<string, string> = { cubeTurned: 'Turned Cube' }
const sampleLabel = (name: string): string => LABELS[name] ?? name[0].toUpperCase() + name.slice(1)
function onSample(event: Event): void {
  const select = event.target as HTMLSelectElement, name = select.value
  select.value = ''
  select.blur()
  sheet.value = null
  store.openSample(name)
}
</script>

<template>
  <div>
    <section class="group">
      <h3>Model</h3>
      <p v-if="store.source" class="name" :title="store.source.name">{{ store.source.name }}</p>
      <p v-else class="dim">OBJ, STL, PLY, GLB, GLTF or FBX.<span class="mouse"> You can also drop a file anywhere.</span></p>
      <label class="row">
        <span class="label">Samples</span>
        <select class="wide" aria-label="Samples" value="" data-role="samples" @change="onSample">
          <option value="" disabled hidden>Try one…</option>
          <option v-for="name in SAMPLE_NAMES" :key="name" :value="name">{{ sampleLabel(name) }}</option>
        </select>
      </label>
    </section>
    <section v-if="store.source && !store.asking" class="group">
      <h3>Symmetry</h3>
      <label class="row" title="Keeps one side of the model and mirrors it. An edge loop goes down the middle.">
        <span class="label">Both Sides Alike</span>
        <span class="wide check">
          <input
            type="checkbox" :checked="store.mirror !== null" :disabled="busy" data-role="symmetry"
            @change="store.setSymmetry(($event.target as HTMLInputElement).checked)"
          >
        </span>
      </label>
      <PlaneChoice :disabled="busy" @change="again" />
    </section>
    <PicturesPanel v-if="store.source" />
  </div>
</template>

<style scoped>
.name { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.row { margin-top: 5px; }
</style>
