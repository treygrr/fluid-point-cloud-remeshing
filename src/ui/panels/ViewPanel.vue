<script setup lang="ts">
// What is drawn in each of the views, with a switch of its own. Which views are seen is up to the tabs (ViewTabs.vue).
// ViewMenu.vue drops it down from the bar of the viewport.
import { useViewStore } from '../store'
import type { ViewSettings } from '../store'

type Key = keyof ViewSettings
const view = useViewStore()

interface Switch { key: Key; label: string; help: string; needs?: Key }
interface Group { title: string; switches: Switch[] }
const GROUPS: Group[] = [
  { title: 'Base', switches: [
    { key: 'source', label: 'Faces', help: 'The faces of the original mesh.' },
    { key: 'sourcePaint', label: 'Textures', help: 'The textures and colors of the original mesh, if its file has any.', needs: 'source' },
    { key: 'sourceEdges', label: 'Edges', help: 'The edges of its triangles, in blue. Alone they are a wireframe.' },
    { key: 'sourceSmooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'loops', label: 'Face Loops', help: 'The loops of the face, on the model and under the fluid.' },
  ] },
  { title: 'Fluid', switches: [
    { key: 'spheres', label: 'Spheres', help: 'The spheres: orange while loose on their vertex, blue once they are in the film.' },
    { key: 'squares', label: 'Squares', help: 'The square that each sphere holds, flat on the surface.' },
    { key: 'anchors', label: 'Anchors', help: 'The four anchors of each sphere: the corners of its square.' },
    { key: 'links', label: 'Connections',
      help: 'A bar between every two spheres whose squares share a side. A sphere with a side that nothing is connected to is pink.' },
    { key: 'fluidBase', label: 'Base Under It', help: 'The model under the bubbles.' },
  ] },
  { title: 'Retopologized', switches: [
    { key: 'quads', label: 'Faces', help: 'The faces of the quads.' },
    { key: 'edges', label: 'Edges', help: 'The edges of the quads. Alone they are a wireframe.' },
    { key: 'smooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'meshBase', label: 'Base Behind It', help: 'The model behind the mesh: shows where the two differ.' },
  ] },
  { title: 'Baked', switches: [
    { key: 'bakedEdges', label: 'Edges', help: 'The edges of the quads over the baked maps.' },
  ] },
]
const idle = (item: Switch): boolean => item.needs !== undefined && !view.settings[item.needs]
</script>

<template>
  <div data-role="show">
    <div v-for="group in GROUPS" :key="group.title" class="part" role="group" :aria-label="group.title">
      <span class="title">{{ group.title }}</span>
      <div class="switches">
        <label
          v-for="item in group.switches" :key="item.key" class="check" :class="{ dim: idle(item) }" :title="item.help"
        >
          <input
            v-model="view.settings[item.key]" type="checkbox" :disabled="idle(item)" :data-show="item.key"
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
  padding-left: 8px; }
</style>
