<script setup lang="ts">
// The dropdown on the bar of the viewport that says what is drawn in it. It stays open while its switches are used,
// and closes with a press anywhere else, with Escape, or with its button.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import ViewPanel from './ViewPanel.vue'

const open = ref(false)
const menu = ref<HTMLElement | null>(null)

/** A press on the model only closes the menu: it does not paint or select there. */
function onPress(event: PointerEvent): void {
  if (!open.value || !(event.target instanceof Node) || menu.value?.contains(event.target)) return
  open.value = false
  if (event.target instanceof HTMLCanvasElement) event.stopPropagation()
}
/** Escape closes the menu, and the tool in the hand stays there. */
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
  <div ref="menu" class="menu">
    <button
      class="btn small" :class="{ open }" :aria-expanded="open" aria-haspopup="true" data-action="show-menu"
      title="What is drawn: the original mesh, the fluid mesh, and what lies over both" @click="open = !open"
    >
      <svg class="eye" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" />
      </svg>
      Show
      <svg class="caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <div v-if="open" class="drop"><ViewPanel /></div>
  </div>
</template>

<style scoped>
.menu { position: relative; }
.btn.open { background: #384050; border-color: var(--accent); }
.btn .eye { width: 15px; height: 15px; }
.btn .caret { width: 11px; height: 11px; stroke-width: 2.5; }
.drop { position: absolute; top: calc(100% + 5px); right: 0; z-index: 20; width: 292px; padding: 10px 12px;
  background: var(--panel); border: 1px solid var(--line); border-radius: 5px; box-shadow: 0 8px 24px #0008; }
</style>
