<script setup lang="ts">
// What the step that is worked on is set with: beside the view, and on a phone a sheet that the button of the settings opens.
import { computed, ref, watch } from 'vue'
import type { Component } from 'vue'
import Icon from '../Icon.vue'
import { sheet, useSheet } from '../Popover.vue'
import { infoOf } from '../steps'
import type { Step } from '../steps'
import { useAppStore } from '../store'
import BakePanel from './BakePanel.vue'
import FacePanel from './FacePanel.vue'
import FluidPanel from './FluidPanel.vue'
import MeshPanel from './MeshPanel.vue'
import OpenPanel from './OpenPanel.vue'

const store = useAppStore()
const PANELS: Record<Step, Component> = { open: OpenPanel, fluid: FluidPanel, face: FacePanel, mesh: MeshPanel, bake: BakePanel }
const info = computed(() => infoOf(store.step))
const root = ref<HTMLElement | null>(null)
const { open, pulled, header } = useSheet('settings', root)
watch(() => [store.step, store.asking], () => { if (open.value) sheet.value = null })
</script>

<template>
  <aside ref="root" class="panel" :class="{ open }" :style="pulled" :aria-label="info.label" data-role="panel" :data-panel="store.step">
    <header class="pull" v-on="header"><h2>{{ info.label }}</h2><button class="btn round plain" aria-label="Close" @click="sheet = null"><Icon name="close" /></button></header>
    <p class="dim says">{{ info.says }}</p>
    <component :is="PANELS[store.step]" />
  </aside>
</template>

<style scoped>
.panel { min-height: 0; overflow-y: auto; scrollbar-gutter: stable; scrollbar-width: thin; background: var(--panel); }
header { display: flex; align-items: center; justify-content: space-between; padding: 12px 10px 3px; line-height: 1.45; }
header .btn { display: none; }
h2 { font-size: 15px; font-weight: 600; }
.says { padding: 0 10px 11px; line-height: 1.45; border-bottom: 1px solid var(--line); }
@media (max-width: 760px), (max-height: 500px) {
  .panel { display: none; scrollbar-gutter: auto; overscroll-behavior: contain; }
  /* It lies over the edge of the view with its round corners. */
  .panel.open { display: block; z-index: 20; max-height: calc(60dvh - var(--actions) - var(--safe-bottom)); margin-top: -14px; border-top: 1px solid var(--line); border-radius: 14px 14px 0 0; box-shadow: 0 -8px 26px #0007; animation: rise 0.18s ease-out; transition: transform 0.15s; }
  header { position: sticky; top: 0; z-index: 1; padding: 10px 6px 0 10px; background: var(--panel); }
  header .btn { display: inline-flex; }
}
@media (max-height: 500px) and (orientation: landscape) {
  .panel.open { width: min(300px, 50vw); max-height: none; margin: 0; border-width: 0 0 0 1px; border-style: solid; border-color: var(--line); border-radius: 0; box-shadow: none; animation-name: slide; }
  header { padding: 0 0 0 10px; }
}
</style>
