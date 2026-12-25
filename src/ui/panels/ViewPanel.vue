<script setup lang="ts">
// What is drawn in a view, each part with a switch of its own: what the eye of the view opens.
import { useViewStore } from '../store'
import type { ViewSettings } from '../store'
import type { ViewName } from '../steps'

type Key = keyof ViewSettings
const props = defineProps<{ view: ViewName }>()
const view = useViewStore()

interface Switch { key: Key; label: string; help: string; needs?: Key }
const SWITCHES: Record<ViewName, Switch[]> = {
  base: [
    { key: 'source', label: 'Faces', help: 'The faces of the original mesh.' },
    { key: 'sourcePaint', label: 'Textures', help: 'The textures and colors of the original mesh, if its file has any.', needs: 'source' },
    { key: 'sourceEdges', label: 'Edges', help: 'The edges of its triangles, in blue. Alone they are a wireframe.' },
    { key: 'sourceSmooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'loops', label: 'Face Loops', help: 'The loops of the face, also on the fluid.' },
  ],
  fluid: [
    { key: 'spheres', label: 'Spheres', help: 'The spheres: orange while loose on their vertex, blue once they are in the film.' },
    { key: 'squares', label: 'Squares', help: 'The square that each sphere holds, flat on the surface.' },
    { key: 'anchors', label: 'Anchors', help: 'The four anchors of each sphere: the corners of its square.' },
    { key: 'links', label: 'Connections',
      help: 'A bar between every two spheres whose squares share a side. A sphere with a side that nothing is connected to is pink.' },
    { key: 'loops', label: 'Face Loops', help: 'The loops of the face, also on the base.' },
    { key: 'fluidBase', label: 'Base Under It', help: 'The model under the bubbles.' },
  ],
  mesh: [
    { key: 'quads', label: 'Faces', help: 'The faces of the quads.' },
    { key: 'edges', label: 'Edges', help: 'The edges of the quads. Alone they are a wireframe.' },
    { key: 'smooth', label: 'Smooth', help: 'Smooth shading. Hard edges stay hard.' },
    { key: 'meshBase', label: 'Base Behind It', help: 'The model behind the mesh: shows where the two differ.' },
  ],
  baked: [
    { key: 'bakedEdges', label: 'Edges', help: 'The edges of the quads over the baked maps.' },
    { key: 'smooth', label: 'Smooth', help: 'Smooth shading where no map is shown. Hard edges stay hard.' },
  ],
}
const idle = (item: Switch): boolean => item.needs !== undefined && !view.settings[item.needs]
</script>

<template>
  <div class="switches" data-role="show" :data-of="props.view">
    <label v-for="item in SWITCHES[props.view]" :key="item.key" class="check" :class="{ dim: idle(item) }" :title="item.help">
      <input v-model="view.settings[item.key]" type="checkbox" :disabled="idle(item)" :data-show="item.key">{{ item.label }}
    </label>
  </div>
</template>

<style scoped>
.switches { display: grid; grid-template-columns: 1fr 1fr; gap: 9px 14px; align-items: center; padding: 3px 0; }
</style>
