<script lang="ts">
// What the sheets share: the popovers, and on a phone the settings of the step (StepPanel.vue), which are always there on a
// desktop. A sheet closes with a press on the model, with Escape, and on a phone by pulling its header away.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Ref } from 'vue'
import { toCamera } from './viewport/brushInput'

/** The sheet that is open: never more than one. */
export const sheet = ref<string | null>(null)
export const toggleSheet = (name: string): void => { sheet.value = sheet.value === name ? null : name }

/** The layout of a phone, and of one on its side, where the sheets come from the right. The same as in the styles. */
const phone = matchMedia('(max-width: 760px), (max-height: 500px)'), aside = matchMedia('(max-height: 500px) and (orientation: landscape)')
phone.addEventListener('change', () => { sheet.value = null })

export function useSheet(name: string, root: Ref<HTMLElement | null>) {
  let from: PointerEvent | null = null         // where the header was taken
  let kept: PointerEvent | null = null         // the finger that closed the sheet, while it is down
  const away = ref(0)                          // how far the sheet is pulled
  const pulled = computed(() => (away.value > 0 ? { transform: `translate${aside.matches ? 'X' : 'Y'}(${away.value}px)`, transition: 'none' } : undefined))
  const way = (e: PointerEvent, start: PointerEvent): number => Math.max(0, aside.matches ? e.clientX - start.clientX : e.clientY - start.clientY)
  const header = {
    pointerdown(e: PointerEvent): void {
      const { target, currentTarget } = e
      if (!phone.matches || !(target instanceof Element) || !(currentTarget instanceof Element) || target.closest('button')) return
      from = e
      currentTarget.setPointerCapture(e.pointerId)
    },
    pointermove(e: PointerEvent): void { if (from) away.value = way(e, from) },
    pointerup(e: PointerEvent): void {
      const far = from ? way(e, from) : 0
      // Far enough, or a flick.
      if (from && (far > 70 || (far > 16 && far > 0.3 * (e.timeStamp - from.timeStamp)))) sheet.value = null
      header.pointercancel()
    },
    pointercancel(): void { from = null; away.value = 0 },
  }

  /** A press on the model only closes the sheet: it does not turn the view. With a second finger both move it. */
  function onPress(event: PointerEvent): void {
    if (kept && event.pointerId !== kept.pointerId) toCamera(kept.target as HTMLElement, kept)
    kept = null
    const { target } = event, model = target instanceof HTMLCanvasElement
    if (sheet.value !== name || !(target instanceof Node) || root.value?.contains(target)) return
    if (name === 'settings' && !model) return  // the buttons beside them can be used meanwhile
    sheet.value = null
    if (!model) return
    event.stopPropagation()
    if (event.pointerType !== 'mouse') kept = event
  }
  const onMove = (event: PointerEvent): void => { if (event.pointerId === kept?.pointerId) kept = event }
  const onUp = (event: PointerEvent): void => { if (event.pointerId === kept?.pointerId) kept = null }
  function onKey(event: KeyboardEvent): void {
    if (sheet.value !== name || event.key !== 'Escape') return
    sheet.value = null
    event.stopImmediatePropagation()
  }
  const all = [['pointerdown', onPress], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp], ['keydown', onKey]] as [string, EventListener][]
  onMounted(() => { for (const [type, listener] of all) window.addEventListener(type, listener, { capture: true }) })
  onBeforeUnmount(() => { for (const [type, listener] of all) window.removeEventListener(type, listener, { capture: true }) })
  return { open: computed(() => sheet.value === name), pulled, header }
}
</script>

<script setup lang="ts">
// A button with a sheet of what belongs to it: under the button, and on a phone from the edge of the screen. It stays open
// while it is used, and closes with a press anywhere else, with Escape, or with its button.
import Icon from './Icon.vue'

const props = defineProps<{ title: string; icon: 'eye' | 'info' | 'overview'; label?: string; help?: string; action: string }>()
const root = ref<HTMLElement | null>(null)
const { open, pulled, header } = useSheet(props.action, root)
</script>

<template>
  <div ref="root" class="popover">
    <button class="btn" :class="{ open, round: !label }" :aria-expanded="open" aria-haspopup="dialog" :aria-label="title" :title="help ?? title" :data-action="action" @click="toggleSheet(action)">
      <Icon :name="icon" /><span v-if="label" class="word">{{ label }}</span>
    </button>
    <div v-if="open" class="sheet" :style="pulled" role="dialog" :aria-label="title">
      <header class="pull" v-on="header"><b>{{ title }}</b><button class="btn round plain" aria-label="Close" @click="sheet = null"><Icon name="close" /></button></header>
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
.content { min-height: 0; padding: 8px 12px 11px; overflow-y: auto; scrollbar-width: thin; overscroll-behavior: contain; }
@media (pointer: coarse) { .popover > .btn.round:not(.open) { background: none; border-color: transparent; } }
@media (max-width: 760px), (max-height: 500px) {
  .popover > .btn { width: 44px; height: 44px; padding: 0; border-radius: 50%; }
  .popover > .btn:not(.open) { background: none; border-color: transparent; }
  .popover > .btn svg { width: 21px; height: 21px; }
  .btn .word { display: none; }
  /* Above the buttons of the step, which stay where they are. */
  .sheet { position: fixed; inset: auto env(safe-area-inset-right) calc(var(--actions) + var(--safe-bottom)) env(safe-area-inset-left); width: auto; max-height: calc(60dvh - var(--actions) - var(--safe-bottom));
    border-width: 1px 0 0; border-radius: 14px 14px 0 0; box-shadow: 0 -8px 26px #0007; animation: rise 0.18s ease-out; transition: transform 0.15s; }
  header { padding: 10px 6px 2px 14px; }
  .content { padding: 8px 14px 14px; }
}
@media (max-height: 500px) and (orientation: landscape) {
  .sheet { inset: var(--bar) env(safe-area-inset-right) 0 auto; width: min(300px, 50vw); max-height: none; padding-bottom: var(--safe-bottom); border-width: 0 0 0 1px; border-radius: 0; box-shadow: -8px 0 26px #0007; animation-name: slide; }
  header { padding: 0 0 0 14px; }
}
</style>
