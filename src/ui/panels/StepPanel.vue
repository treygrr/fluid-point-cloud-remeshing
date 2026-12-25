<script setup lang="ts">
// What the step that is worked on is set with.
import { computed } from 'vue'
import type { Component } from 'vue'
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
</script>

<template>
  <aside class="panel" :aria-label="info.label" data-role="panel" :data-panel="store.step">
    <header><h2>{{ info.label }}</h2><p class="dim">{{ info.says }}</p></header>
    <component :is="PANELS[store.step]" />
  </aside>
</template>

<style scoped>
.panel { min-height: 0; overflow-y: auto; scrollbar-gutter: stable; scrollbar-width: thin; background: var(--panel); }
header { padding: 12px 10px 11px; border-bottom: 1px solid var(--line); line-height: 1.45; }
h2 { margin-bottom: 3px; font-size: 15px; font-weight: 600; }
</style>
