<script setup lang="ts">
// Asked when a model was opened, before anything is made of it: should it be symmetrical?
import { computed } from 'vue'
import { useAppStore } from '../store'
import PlaneChoice from './PlaneChoice.vue'

const store = useAppStore()
/** How unlike the two sides are, in percent of the size of the model. */
const off = computed(() => store.source?.symmetry?.find(g => g.axis === store.plane.axis)?.off ?? 0)
const likely = computed(() => off.value < 0.5)
const says = computed(() => {
  if (off.value < 0.002) return 'Both sides of this model are already the same.'
  if (likely.value) return 'Both sides of this model are almost the same.'
  return 'The two sides of this model differ. With symmetry the darkened side is replaced.'
})
</script>

<template>
  <div class="card" role="dialog" aria-label="Symmetry" data-role="symmetry-question">
    <b>Use symmetry?</b>
    <p>{{ says }} On keeps the bright side, mirrors it, and puts an edge loop down the middle.</p>
    <PlaneChoice />
    <span class="answers">
      <button class="btn" :class="{ primary: likely }" data-action="symmetry-on" @click="store.setSymmetry(true)">Symmetry On</button>
      <button class="btn" :class="{ primary: !likely }" data-action="symmetry-off" @click="store.setSymmetry(false)">Off</button>
    </span>
  </div>
</template>

<style scoped>
.card { position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%); display: grid; gap: 9px; width: min(430px, calc(100% - 32px));
  padding: 13px 15px; background: var(--panel-raised); border: 1px solid var(--accent); border-radius: 7px; box-shadow: 0 8px 28px #0008; line-height: 1.45; }
.card b { font-size: 14px; font-weight: 600; }
.card p { color: var(--text-dim); }
.answers { display: flex; gap: 7px; }
.answers .btn { flex: 1; height: 30px; }
</style>
