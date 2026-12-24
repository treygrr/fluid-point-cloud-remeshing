<script setup lang="ts">
import { ref } from 'vue'
import { SAMPLE_NAMES } from '../engine/testmeshes'
import { MODEL_EXTENSIONS } from './io/loadFile'
import { useAppStore } from './store'
import { activateTool, activeTool, visibleTools } from './tools/registry'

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
    // The file holds the quads when the result has them, else the points of the cloud.
    const what = (store.snapshot?.quads.length ?? 0) > 0 ? 'quads' : 'cloud'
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
    <span class="segmented" role="toolbar" aria-label="Tools">
      <button
        v-for="tool in visibleTools" :key="tool.id" class="btn" :class="{ on: activeTool.id === tool.id }"
        :title="tool.shortcut ? `${tool.label} (${tool.shortcut.toUpperCase()})` : tool.label" :data-tool="tool.id"
        @click="activateTool(tool.id)"
      ><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="tool.icon" /></svg><span class="name">{{ tool.label }}</span></button>
    </span>

    <span class="gap" />
    <label class="check" title="Run again after every change of a setting or a stroke.">
      <input v-model="store.autoRun" type="checkbox" data-role="auto-run">Auto Run
    </label>
    <button
      class="btn primary run" data-action="run" :disabled="!store.source || store.status === 'loading'"
      @click="store.runQuietly()"
    >Run</button>
    <button class="btn" data-action="cancel" :disabled="store.status !== 'running'" @click="store.cancel()">Cancel</button>
    <button
      class="btn" data-action="export" :disabled="!store.snapshot || store.status === 'running'"
      title="The quads of the result; the points of the cloud when a run was cancelled." @click="exportObj"
    >Export OBJ</button>
  </header>
</template>

<style scoped>
.bar { display: flex; align-items: center; gap: 7px; padding: 0 10px; background: var(--panel);
  border-bottom: 1px solid var(--line); overflow: hidden; }
.samples { height: 26px; width: 92px; background: var(--panel-raised); border-radius: 4px; cursor: pointer; }
.gap { flex: 1; }
.run { min-width: 52px; }
/* On a narrow window only the tool in the hand has its name; the others say it when the pointer rests on them. */
@media (max-width: 1430px) { .segmented .btn:not(.on) .name { display: none; } }
</style>
