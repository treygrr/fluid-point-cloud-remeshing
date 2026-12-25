<script setup lang="ts">
// The loops of a face: which there are, which are used, and where they go.
import { PARTS } from '../face/outlines'
import type { FaceLoop, FacePart } from '../face/outlines'
import { sheet } from '../Popover.vue'
import { useAppStore } from '../store'
import { LOOP_COLOURS } from '../viewport/loops'

const store = useAppStore()
const fingers = matchMedia('(pointer: coarse)').matches
const laid = (part: FacePart): FaceLoop[] => store.loops.filter(l => l.part === part)
function place(part: FacePart): void {
  store.placing = store.placing === part ? null : part
  if (store.placing) sheet.value = null                // on a phone it would be in the way
}
</script>

<template>
  <section class="group">
    <h3>Loops</h3>
    <p v-if="store.face === 'looking'" class="dim">Looking for a face…</p>
    <template v-else>
      <div v-for="{ part, one, all, pair } in PARTS" :key="part" class="part">
        <label class="check" :class="{ dim: laid(part).length === 0 }" :title="`Edge loops around the ${all.toLowerCase()}.`">
          <input
            type="checkbox" :checked="laid(part).length > 0 && store.loopParts[part]" :disabled="store.status !== 'done' || laid(part).length === 0" :data-loop="part"
            @change="store.loopParts[part] = ($event.target as HTMLInputElement).checked"
          >
          <i :style="{ background: LOOP_COLOURS[part] }" />{{ pair && laid(part).length === 1 ? laid(part)[0].name : all }}
        </label>
        <button
          v-if="laid(part).length < (pair ? 2 : 1)" class="btn small" :class="{ on: store.placing === part }" :disabled="store.status !== 'done'" :data-add="part"
          title="Lays a loop where you press on the model." @click="place(part)"
        >{{ store.placing === part ? 'Cancel' : laid(part).length > 0 ? 'Add Other' : `Add ${one}` }}</button>
        <button v-if="laid(part).length > 0" class="btn small" :disabled="store.status !== 'done'" :data-remove="part" :aria-label="`Remove ${all}`" @click="store.removeLoops(part)">Remove</button>
      </div>
      <p class="dim">{{ store.loops.length > 0 ? `Drag the dots on the model to where the loops should go.${fingers ? ' Zoom in where they are close together.' : ''}` : store.face === 'none' ? 'No face was found. You can add loops by hand.' : 'Add a loop, and press on the model where it should go.' }}</p>
    </template>
  </section>
</template>

<style scoped>
.part { display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 3px 0; }
.part .check { flex: 1; }
.part .check.dim input { visibility: hidden; }
.part i { width: 9px; height: 9px; border-radius: 50%; }
p { margin-top: 5px; line-height: 1.45; }
</style>
