<script setup lang="ts">
import { ref } from 'vue'
import { SAMPLE_NAMES } from '../engine/testmeshes'
import { MODEL_EXTENSIONS } from './io/loadFile'
import { useAppStore } from './store'

const store = useAppStore()
const picker = ref<HTMLInputElement | null>(null)
const accept = MODEL_EXTENSIONS.map(e => `.${e}`).join(',') + ',.bin'

const LABELS: Record<string, string> = { cubeTurned: 'Turned Cube' }
const sampleLabel = (name: string): string => LABELS[name] ?? name[0].toUpperCase() + name.slice(1)

function onPick(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''                                 // so that the same file can be picked again
  if (files.length > 0) store.loadFiles(files).catch(() => undefined)      // the store shows what went wrong
}
function onSample(event: Event): void {
  const select = event.target as HTMLSelectElement
  const name = select.value
  select.value = ''
  select.blur()
  store.loadSample(name).catch(() => undefined)
}

async function exportObj(): Promise<void> {
  try {
    const text = await store.exportObj()
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    // The file holds the rebuilt mesh when there is one, else the spheres as points.
    const what = store.mesh ? 'quads' : 'spheres'
    link.download = `${(store.source?.name ?? 'model').replace(/\.[^.]+$/, '')}_${what}.obj`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
  } catch (reason) {
    store.error = `The result could not be exported: ${reason instanceof Error ? reason.message : String(reason)}`
  }
}
</script>

<template>
  <header class="bar">
    <button class="btn" title="OBJ, STL, PLY, GLB, GLTF or FBX. Or drop a file anywhere." @click="picker?.click()">
      Open…
    </button>
    <input ref="picker" type="file" multiple hidden :accept="accept" data-role="file" @change="onPick">
    <select class="samples" aria-label="Samples" value="" @change="onSample">
      <option value="" disabled hidden>Samples</option>
      <option v-for="name in SAMPLE_NAMES" :key="name" :value="name">{{ sampleLabel(name) }}</option>
    </select>

    <span class="gap" />
    <label class="check" title="Simulate again after every change of a setting, and when a model is loaded.">
      <input v-model="store.autoRun" type="checkbox" data-role="auto-run">Auto Run
    </label>
    <button
      class="btn primary run" data-action="run" :disabled="!store.source || store.status === 'loading' || store.status === 'rebuilding'"
      title="Simulates the fluid: the spheres start on vertices of the model, and surface tension draws them into a film of squares that meet at their anchors."
      @click="store.runQuietly()"
    >Simulate</button>
    <button class="btn" data-action="cancel" :disabled="store.status !== 'running'" @click="store.cancel()">Cancel</button>
    <button
      class="btn primary" data-action="rebuild" :disabled="!store.settled || store.status !== 'done'"
      title="Rebuilds the model from the fluid at rest: a mesh of quads only. Anchors that came together become one vertex, and every square becomes a face."
      @click="store.rebuildQuietly()"
    >Rebuild Mesh</button>
    <button
      class="btn" data-action="export" :disabled="!store.fluid || store.status === 'running' || store.status === 'rebuilding'"
      title="The rebuilt mesh; before it is rebuilt, the spheres as points." @click="exportObj"
    >Export OBJ</button>
  </header>
</template>

<style scoped>
.bar { display: flex; align-items: center; gap: 7px; padding: 0 10px; background: var(--panel);
  border-bottom: 1px solid var(--line); overflow: hidden; }
.samples { height: 26px; width: 92px; background: var(--panel-raised); border-radius: 4px; cursor: pointer; }
.gap { flex: 1; }
.run { min-width: 52px; }
</style>
