<script setup lang="ts">
// What is drawn in the viewport, each with a switch of its own: the original mesh, the fluid mesh, and what lies over
// both. The heading of a mesh switches all of it, and keeps the switches below as they are. ViewMenu.vue drops it down
// from the bar of the viewport.
import { useViewStore } from '../store'
import type { ViewSettings } from '../store'

type Key = keyof ViewSettings
const view = useViewStore()

interface Switch { key: Key; label: string; help: string; needs?: Key }
interface Group { title: string; all?: Key; help?: string; switches: Switch[] }
const GROUPS: Group[] = [
  { title: 'Original Mesh', all: 'original', help: 'Shows or hides all of the mesh that was loaded.', switches: [
    { key: 'source', label: 'Faces', help: 'The faces of the original mesh.' },
    { key: 'sourceEdges', label: 'Edges', help: 'The edges of its triangles, in blue. Alone they are a wireframe.' },
    { key: 'sourceSmooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
  ] },
  { title: 'Fluid Mesh', all: 'fluid', help: 'Shows or hides all of the cloud and the mesh that it becomes.', switches: [
    { key: 'quads', label: 'Faces', help: 'The faces of the quads.' },
    { key: 'edges', label: 'Edges', help: 'The edges of the quads. Alone they are a wireframe.' },
    { key: 'smooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'kept', label: 'Last Result', help: 'The mesh before, dimmed, while a new run is on its way.' },
    { key: 'cloud', label: 'Cubes', help: 'The cubes of the cloud. Point Edit always shows them.' },
    { key: 'cubesWhenDone', label: 'Cubes When Done', needs: 'cloud',
      help: 'Keeps the cubes on the finished mesh. Off: they show while the cloud settles, and then make way for the mesh.' },
  ] },
  { title: 'Over Both', switches: [
    { key: 'paint', label: 'Paint', help: 'What is painted with the selected brush, in its colour.' },
    { key: 'seams', label: 'Seams and Flow', help: 'The lines that are drawn with Seam, Loop Seam and Flow.' },
    { key: 'mirror', label: 'Mirror Planes', help: 'The planes of the symmetry, while a brush, Point Edit or a seam tool is in use.' },
  ] },
]
const idle = (group: Group, item: Switch): boolean =>
  (group.all !== undefined && !view.settings[group.all]) || (item.needs !== undefined && !view.settings[item.needs])
</script>

<template>
  <div data-role="show">
    <div v-for="group in GROUPS" :key="group.title" class="part" role="group" :aria-label="group.title">
      <label v-if="group.all" class="check title" :title="group.help">
        <input v-model="view.settings[group.all]" type="checkbox" :data-show="group.all">{{ group.title }}
      </label>
      <span v-else class="title">{{ group.title }}</span>
      <div class="switches">
        <label
          v-for="item in group.switches" :key="item.key" class="check" :class="{ dim: idle(group, item) }" :title="item.help"
        >
          <input
            v-model="view.settings[item.key]" type="checkbox" :disabled="idle(group, item)" :data-show="item.key"
          >{{ item.label }}
        </label>
      </div>
    </div>
  </div>
</template>

<style scoped>
.part + .part { margin-top: 7px; padding-top: 6px; border-top: 1px solid var(--line); }
.title { font-weight: 600; }
.switches { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 14px; align-items: center; margin-top: 3px;
  padding-left: 19px; }
</style>
