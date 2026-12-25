<script setup lang="ts">
// Baking: which maps, how large, the pictures of the original, and what came out: a small picture of every map, which
// shows it on the model.
import { computed, nextTick, watch } from 'vue'
import { DEFAULT_BAKE, MAP_KINDS } from '../../engine/bake/types'
import type { MapKind } from '../../engine/bake/types'
import { useAppStore } from '../store'
import type { Look } from '../store'
import NumberControl from './NumberControl.vue'
import PicturesPanel from './PicturesPanel.vue'
import { MAP_LABELS as LABELS } from './results'

const store = useAppStore()
const SIZES = [512, 1024, 2048, 4096, 8192], THUMB = 76

type Flag = 'normal' | 'distance' | 'occlusion' | 'textures'
const FLAGS: { key: Flag; label: string; help: string }[] = [
  { key: 'normal', label: 'Normals', help: 'The way the surface of the original faces, for light to fall on. Tangent space, green up (OpenGL): what Blender, Unity and glTF use.' },
  { key: 'distance', label: 'Distance', help: 'How far the original is from the new mesh, along its normal: a height map for displacement. Saved with 16 bits.' },
  { key: 'occlusion', label: 'Ambient Occlusion', help: 'How much of the light from all around gets to each place of the original.' },
  { key: 'textures', label: 'Textures', help: 'The colours of the original, and its roughness, metalness and glow if it has them. Its normal map goes into the normals.' },
]
const maps = computed(() => MAP_KINDS.filter(kind => store.baked?.maps[kind]))
const canvases = new Map<MapKind, HTMLCanvasElement>()
const keep = (kind: MapKind, element: unknown): void => { if (element instanceof HTMLCanvasElement) canvases.set(kind, element); else canvases.delete(kind) }

/** Draws every map small: each pixel is the mean of a few of the many texels under it. */
function drawThumbs(): void {
  const { baked } = store
  if (!baked) return
  for (const [kind, canvas] of canvases) {
    const map = baked.maps[kind], context = canvas.getContext('2d')
    if (!map || !context) continue
    const side = canvas.width, image = context.createImageData(side, side), each = map.length / baked.size ** 2, step = baked.size / side
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) for (let k = 0; k < 3; k++) {
      let sum = 0
      for (let s = 0; s < 9; s++) {
        const tx = Math.floor((x + ((s % 3) + 0.5) / 3) * step), ty = Math.floor((y + (((s / 3) | 0) + 0.5) / 3) * step)
        sum += map[(ty * baked.size + tx) * each + (each === 4 ? k : 0)]
      }
      image.data[(y * side + x) * 4 + k] = sum / 9
      image.data[(y * side + x) * 4 + 3] = 255
    }
    context.putImageData(image, 0, 0)
  }
}
watch(() => store.baked, () => nextTick(drawThumbs), { immediate: true })

const show = (look: Look): void => { store.look = look }
</script>

<template>
  <div data-role="bake">
    <section v-if="store.baked" class="group">
      <h3>Baked Maps</h3>
      <div class="maps" role="group" aria-label="Shown on the model">
        <button class="map" :class="{ on: store.look === 'all' }" :aria-pressed="store.look === 'all'" data-look="all" title="The new mesh with all of its maps." @click="show('all')"><span class="word">All</span>Together</button>
        <button
          v-for="kind in maps" :key="kind" class="map" :class="{ on: store.look === kind }" :aria-pressed="store.look === kind" :data-look="kind"
          :title="`Shows only this map on the model.`" @click="show(kind)"
        ><canvas :ref="element => keep(kind, element)" :width="THUMB * 2" :height="THUMB * 2" />{{ LABELS[kind] }}</button>
        <button class="map" :class="{ on: store.look === 'plain' }" :aria-pressed="store.look === 'plain'" data-look="plain" title="The new mesh without any map." @click="show('plain')"><span class="word">Off</span>Plain Mesh</button>
      </div>
    </section>

    <section class="group">
      <h3>Maps to Bake</h3>
      <div class="flags">
        <label v-for="flag in FLAGS" :key="flag.key" class="check line" :title="flag.help">
          <input v-model="store.bakeSettings[flag.key]" type="checkbox" :data-bake="flag.key">{{ flag.label }}
        </label>
      </div>
      <label class="row size" title="Texels along each side of the maps.">
        <span class="label">Map Size</span>
        <select v-model.number="store.bakeSettings.size" class="wide" data-bake="size"><option v-for="size in SIZES" :key="size" :value="size">{{ size }} × {{ size }}</option></select>
      </label>
    </section>

    <PicturesPanel />

    <details class="group">
      <summary>Fine Tuning</summary>
      <NumberControl v-model="store.bakeSettings.rays" label="Occlusion Rays" :min="4" :max="128" :step="1" log integer :reset-to="DEFAULT_BAKE.rays" help="Rays per texel. More are smoother and slower." />
      <NumberControl v-model="store.bakeSettings.occlusionReach" label="Occlusion Reach" unit="%" :min="0.5" :max="100" :step="0.5" log :reset-to="DEFAULT_BAKE.occlusionReach" help="How far something darkens what is near it, as a part of the size of the model." />
      <NumberControl v-model="store.bakeSettings.reach" label="Ray Reach" unit="%" :min="0" :max="10" :step="0.1" :reset-to="DEFAULT_BAKE.reach" help="How far from the new mesh the original is looked for, as a part of the size of the model. 0 finds it out by itself." />
    </details>
  </div>
</template>

<style scoped>
.maps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; margin-bottom: 8px; }
.map { display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 3px 3px 4px; color: var(--text-dim); background: var(--panel-raised);
  border: 1px solid var(--line); border-radius: 4px; cursor: pointer; }
@media (hover: hover) { .map:hover { background: #384050; } }
.map.on { color: var(--text); border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.map canvas, .word { width: 100%; aspect-ratio: 1; border-radius: 2px; background: var(--field); }
.word { display: grid; place-items: center; font-weight: 600; }
.line { display: flex; min-height: 22px; }
.size { margin: 4px 0; }
@media (pointer: coarse) {
  .flags { display: grid; grid-template-columns: repeat(auto-fit, minmax(158px, 1fr)); gap: 0 12px; }
  .line { min-height: 44px; }
}
/* One row that can be moved sideways: above it the model shows the map. */
@media (max-width: 760px), (max-height: 500px) {
  .maps { display: flex; margin: 0 -10px 4px; padding: 1px 10px 4px; overflow-x: auto; scrollbar-width: none; overscroll-behavior: contain auto; }
  .map { flex: 0 0 78px; font-size: 12px; }
}
</style>
