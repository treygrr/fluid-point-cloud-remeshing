<script setup lang="ts">
// A named number: a slider, logarithmic if asked, and a field that takes what the slider cannot hit.
// Also meant for the settings of tools.
import { computed, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  label: string
  min: number
  max: number
  step: number
  log?: boolean
  integer?: boolean
  unit?: string
  help?: string
  disabled?: boolean
  resetTo?: number          // double-click on the name
}>(), { unit: '', help: '', log: false, integer: false, disabled: false, resetTo: undefined })
const model = defineModel<number>({ required: true })

const STEPS = 1000
const position = computed(() => {
  const { min, max, log } = props
  const v = Math.min(max, Math.max(min, model.value))
  return Math.round(STEPS * (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min)))
})

function limited(value: number): number {
  const v = Math.min(props.max, Math.max(props.min, value))
  return props.integer ? Math.round(v) : v
}

function onSlide(event: Event): void {
  const u = Number((event.target as HTMLInputElement).value) / STEPS
  const { min, max, step, log } = props
  // Two or three meaningful digits on a logarithmic slider, whole steps on an even one.
  const value = log
    ? Number((min * (max / min) ** u).toPrecision(2))
    : Number((min + Math.round((u * (max - min)) / step) * step).toFixed(6))
  model.value = limited(value)
}

const show = (value: number): string => String(Number(value.toPrecision(7)))
const text = ref(show(model.value))
watch(model, value => { text.value = show(value) })

function commit(): void {
  const value = Number(text.value.trim().replace(',', '.'))
  if (text.value.trim() !== '' && Number.isFinite(value)) model.value = limited(value)
  text.value = show(model.value)
}

function nudge(direction: number): void {
  const { step, log } = props
  const value = log ? Number((model.value * 1.1 ** direction).toPrecision(3)) : model.value + direction * step
  model.value = limited(Number((props.integer && value === model.value ? value + direction : value).toFixed(6)))
}

function reset(): void {
  if (props.resetTo !== undefined && !props.disabled) model.value = props.resetTo
}
</script>

<template>
  <div class="row" :class="{ off: disabled }" :title="help">
    <span class="label" @dblclick="reset">{{ label }}</span>
    <input
      type="range" min="0" :max="STEPS" :value="position" :disabled="disabled" :aria-label="label" tabindex="-1"
      @input="onSlide"
    >
    <span class="field box">
      <input
        v-model="text" class="num" type="text" inputmode="decimal" :disabled="disabled" :aria-label="label"
        @change="commit" @blur="commit" @keydown.enter="commit"
        @keydown.up.prevent="nudge(1)" @keydown.down.prevent="nudge(-1)"
      >
      <span v-if="unit" class="dim">{{ unit }}</span>
    </span>
  </div>
</template>

<style scoped>
.box { display: flex; align-items: center; gap: 3px; }
.box:focus-within { border-color: var(--accent); }
.box input { flex: 1; width: 0; min-width: 0; padding: 0; background: none; border: 0; outline: 0; text-align: right; }
.box span { font-size: 11px; white-space: nowrap; }
</style>
