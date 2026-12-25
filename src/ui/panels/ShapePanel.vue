<script setup lang="ts">
// Symmetry, and the loops around the eyes, the nose, the mouth and the ears of a face. Both can be changed at any time; what was
// made of the model before is made anew.
import { computed } from 'vue'
import type { FacePart } from '../face/outlines'
import { useAppStore } from '../store'
import { LOOP_COLOURS } from '../viewport/loops'
import PlaneChoice from './PlaneChoice.vue'

const store = useAppStore()
const busy = computed(() => !store.source || store.asking || store.status === 'loading' || store.status === 'rebuilding' || store.status === 'baking')
const PARTS: readonly { part: FacePart; label: string }[] = [{ part: 'eyes', label: 'Eyes' }, { part: 'nose', label: 'Nose' }, { part: 'mouth', label: 'Mouth' }, { part: 'ears', label: 'Ears' }]
const FACE = { unasked: 'Not looked for yet.', looking: 'Looking for a face…', none: 'No face was found.', found: '' }
const again = (): void => { if (store.mirror) void store.setSymmetry(true) }
async function look(): Promise<void> {
  await store.lookForFace()
  if (store.loops.length > 0 && store.autoRun) store.runQuietly()
}
</script>

<template>
  <details class="group" open>
    <summary>Symmetry</summary>
    <label class="row" title="Keeps one side of the model and mirrors it. An edge loop goes down the middle.">
      <span class="label">Symmetry</span>
      <span class="wide check">
        <input
          type="checkbox" :checked="store.mirror !== null" :disabled="busy" data-role="symmetry"
          @change="store.setSymmetry(($event.target as HTMLInputElement).checked)"
        >
      </span>
    </label>
    <PlaneChoice v-if="store.source && !store.asking" :disabled="busy" @change="again" />
  </details>
  <details class="group" open>
    <summary>Face Loops</summary>
    <template v-if="store.loops.length > 0">
      <div class="parts">
        <label v-for="{ part, label } in PARTS" :key="part" class="check" :title="`Edge loops around the ${label.toLowerCase()}.`">
          <input v-model="store.loopParts[part]" type="checkbox" :disabled="busy" :data-loop="part">
          <i :style="{ background: LOOP_COLOURS[part] }" />{{ label }}
        </label>
      </div>
      <button
        class="btn small" :class="{ on: store.adjusting }" :aria-pressed="store.adjusting" :disabled="busy || store.status === 'running'" data-action="adjust-loops"
        title="Shows the points of the loops. Drag them over the model to where the loops should go." @click="store.adjusting = !store.adjusting"
      >{{ store.adjusting ? 'Done' : 'Adjust Loops' }}</button>
      <p v-if="store.adjusting" class="dim">Drag the dots on the model.</p>
    </template>
    <template v-else>
      <p class="dim">{{ FACE[store.face] }}</p>
      <button
        v-if="store.source && store.face !== 'looking'" class="btn small" :disabled="busy || store.status === 'running'" data-action="find-face"
        title="Looks for a face on the model, and lays edge loops around its eyes, nose, mouth and ears. It is done on your computer." @click="look"
      >Find Face</button>
    </template>
  </details>
</template>

<style scoped>
.parts { display: flex; flex-wrap: wrap; gap: 5px 12px; margin-bottom: 7px; }
.parts i { width: 9px; height: 9px; border-radius: 50%; }
p { margin: 5px 0; }
</style>
