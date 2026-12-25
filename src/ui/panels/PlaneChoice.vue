<script setup lang="ts">
// Which plane the model is made the same on both sides of, and which side is kept.
import { computed } from 'vue'
import { useAppStore } from '../store'

defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ change: [] }>()
const store = useAppStore()
const AXES = ['X', 'Y', 'Z'] as const
const axis = computed(() => AXES[store.plane.axis])

function choose(next: { axis?: 0 | 1 | 2; side?: 1 | -1 }): void {
  store.choosePlane(next)
  emit('change')
}
</script>

<template>
  <span class="choice">
    <span class="segmented" role="group" aria-label="Mirror across">
      <button
        v-for="(name, i) in AXES" :key="name" class="btn small" :class="{ on: store.plane.axis === i }" :aria-pressed="store.plane.axis === i"
        :disabled="disabled" :data-axis="name" :title="`Mirrors across the ${name} axis.`" @click="choose({ axis: i as 0 | 1 | 2 })"
      >{{ name }}</button>
    </span>
    <span class="segmented" role="group" aria-label="Side that is kept">
      <button
        v-for="side in [1, -1] as const" :key="side" class="btn small" :class="{ on: store.plane.side === side }" :aria-pressed="store.plane.side === side"
        :disabled="disabled" :data-side="side" title="The side that is kept. The other one becomes its mirror image." @click="choose({ side })"
      >Keep {{ side > 0 ? '+' : '−' }}{{ axis }}</button>
    </span>
  </span>
</template>

<style scoped>
.choice { display: inline-flex; flex-wrap: wrap; gap: 6px; }
</style>
