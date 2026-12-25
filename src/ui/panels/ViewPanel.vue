<script setup lang="ts">
// What is drawn in the viewport, each with a switch of its own: the original mesh, the fluid on it, and the mesh that
// is rebuilt from the fluid. The heading of a part switches all of it, and keeps the switches below as they are.
// ViewMenu.vue drops it down from the bar of the viewport.
import { useViewStore } from '../store'
import type { ViewSettings } from '../store'

type Key = keyof ViewSettings
const view = useViewStore()

interface Switch { key: Key; label: string; help: string; needs?: Key }
interface Group { title: string; all?: Key; help?: string; switches: Switch[] }
const GROUPS: Group[] = [
  { title: 'Original Mesh', all: 'original', help: 'Shows or hides all of the mesh that was loaded.', switches: [
    { key: 'source', label: 'Faces', help: 'The faces of the original mesh.' },
    { key: 'sourcePaint', label: 'Textures', help: 'The textures and colors of the original mesh, if its file has any.', needs: 'source' },
    { key: 'sourceEdges', label: 'Edges', help: 'The edges of its triangles, in blue. Alone they are a wireframe.' },
    { key: 'sourceSmooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'loops', label: 'Face Loops', help: 'The loops around the eyes, the nose and the mouth, until the mesh is rebuilt.' },
  ] },
  { title: 'Fluid', all: 'fluid', help: 'Shows or hides all of the fluid.', switches: [
    { key: 'spheres', label: 'Spheres', help: 'The spheres: orange while loose on their vertex, blue once they are in the film.' },
    { key: 'squares', label: 'Squares', help: 'The square that each sphere holds, flat on the surface.' },
    { key: 'anchors', label: 'Anchors', help: 'The four anchors of each sphere: the corners of its square.' },
    { key: 'links', label: 'Connections',
      help: 'A bar between every two spheres whose squares share a side. A sphere with a side that nothing is connected to is pink.' },
    { key: 'fluidOnMesh', label: 'On Rebuilt Mesh',
      help: 'Keeps the fluid on the rebuilt mesh. Off: it shows until the mesh is rebuilt, and then makes way for it.' },
  ] },
  { title: 'Rebuilt Mesh', all: 'rebuilt', help: 'Shows or hides all of the mesh that was rebuilt from the fluid.', switches: [
    { key: 'quads', label: 'Faces', help: 'The faces of the quads.' },
    { key: 'edges', label: 'Edges', help: 'The edges of the quads. Alone they are a wireframe.' },
    { key: 'smooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'bakedEdges', label: 'On Baked Maps', help: 'Draws the edges of the quads also while the baked maps are shown.' },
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
