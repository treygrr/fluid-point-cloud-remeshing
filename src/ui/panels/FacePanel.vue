<script setup lang="ts">
// The loops of a face: which are used, and where they go.
import type { FacePart } from '../face/outlines'
import { useAppStore } from '../store'
import { LOOP_COLOURS } from '../viewport/loops'

const store = useAppStore()
const PARTS: readonly { part: FacePart; label: string }[] = [{ part: 'eyes', label: 'Eyes' }, { part: 'nose', label: 'Nose' }, { part: 'mouth', label: 'Mouth' }, { part: 'ears', label: 'Ears' }]
const has = (part: FacePart): boolean => store.loops.some(l => l.part === part)
</script>

<template>
  <section class="group">
    <h3>Loops</h3>
    <p v-if="store.face === 'looking'" class="dim">Looking for a face…</p>
    <template v-else-if="store.loops.length > 0">
      <div class="parts">
        <label v-for="{ part, label } in PARTS" v-show="has(part)" :key="part" class="check" :title="`Edge loops around the ${label.toLowerCase()}.`">
          <input v-model="store.loopParts[part]" type="checkbox" :disabled="store.status !== 'done'" :data-loop="part">
          <i :style="{ background: LOOP_COLOURS[part] }" />{{ label }}
        </label>
      </div>
      <p class="dim">Drag the dots on the model to where the loops should go.</p>
    </template>
    <p v-else class="dim">No face was found.</p>
  </section>
</template>

<style scoped>
.parts { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 12px; margin: 3px 0 9px; }
.parts i { width: 9px; height: 9px; border-radius: 50%; }
p { line-height: 1.45; }
</style>
