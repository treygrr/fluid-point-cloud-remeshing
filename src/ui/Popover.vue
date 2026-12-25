<script setup lang="ts">
// A button with a sheet of what belongs to it: under the button, and on a phone from the bottom of the screen. It stays
// open while it is used, and closes with a press anywhere else, with Escape, or with its button.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'

defineProps<{ title: string; icon: 'eye' | 'info' | 'overview'; label?: string; help?: string; action: string }>()
const open = ref(false)
const root = ref<HTMLElement | null>(null), sheet = ref<HTMLElement | null>(null)

/** A press on the model only closes the sheet: it does not turn the view. */
function onPress(event: PointerEvent): void {
  if (!open.value || !(event.target instanceof Node) || root.value?.contains(event.target) || sheet.value?.contains(event.target)) return
  open.value = false
  if (event.target instanceof HTMLCanvasElement) event.stopPropagation()
}
function onKey(event: KeyboardEvent): void {
  if (!open.value || event.key !== 'Escape') return
  open.value = false
  event.stopImmediatePropagation()
}
onMounted(() => {
  window.addEventListener('pointerdown', onPress, { capture: true })
  window.addEventListener('keydown', onKey, { capture: true })
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onPress, { capture: true })
  window.removeEventListener('keydown', onKey, { capture: true })
})
</script>

<template>
  <div ref="root" class="popover">
    <button class="btn" :class="{ open, round: !label }" :aria-expanded="open" aria-haspopup="dialog" :aria-label="title" :title="help ?? title" :data-action="action" @click="open = !open">
      <Icon :name="icon" /><span v-if="label" class="word">{{ label }}</span>
    </button>
    <div v-if="open" ref="sheet" class="sheet" role="dialog" :aria-label="title">
      <header><b>{{ title }}</b><button class="btn round plain" aria-label="Close" @click="open = false"><Icon name="close" /></button></header>
      <div class="content"><slot /></div>
    </div>
  </div>
</template>

<style scoped>
.popover { position: relative; }
.btn.open { background: #384050; border-color: var(--accent); }
.sheet { position: absolute; top: calc(100% + 6px); right: 0; z-index: 20; display: flex; flex-direction: column; width: 290px; max-height: min(560px, calc(100dvh - 130px));
  background: var(--panel); border: 1px solid var(--line); border-radius: 7px; box-shadow: 0 10px 30px #0009; }
header { display: flex; flex: none; align-items: center; justify-content: space-between; padding: 5px 5px 5px 12px; border-bottom: 1px solid var(--line); }
.content { min-height: 0; padding: 8px 12px 11px; overflow-y: auto; scrollbar-width: thin; }
</style>
