<script setup lang="ts">
// Baking: which maps, how large, the pictures of the original, and what came out: a small picture of every map, which
// shows it on the model, and the files.
import { computed, nextTick, ref, watch } from 'vue'
import { DEFAULT_BAKE, MAP_KINDS } from '../../engine/bake/types'
import type { MapKind } from '../../engine/bake/types'
import { count } from '../format'
import { PICTURE_TYPES } from '../io/paint'
import { useAppStore } from '../store'
import type { Look } from '../store'
import NumberControl from './NumberControl.vue'

const store = useAppStore()
const SIZES = [512, 1024, 2048, 4096, 8192], THUMB = 76

type Flag = 'normal' | 'distance' | 'occlusion' | 'textures'
const FLAGS: { key: Flag; label: string; help: string }[] = [
  { key: 'normal', label: 'Normals', help: 'The way the surface of the original faces, for light to fall on. Tangent space, green up (OpenGL): what Blender, Unity and glTF use.' },
  { key: 'distance', label: 'Distance', help: 'How far the original is from the new mesh, along its normal: a height map for displacement. Saved with 16 bits.' },
  { key: 'occlusion', label: 'Ambient Occlusion', help: 'How much of the light from all around gets to each place of the original.' },
  { key: 'textures', label: 'Textures', help: 'The colours of the original, and its roughness, metalness and glow if it has them. Its normal map goes into the normals.' },
]
const LABELS: Record<MapKind, string> = {
  normal: 'Normals', distance: 'Distance', occlusion: 'Occlusion', color: 'Color', roughness: 'Roughness', metalness: 'Metalness', emissive: 'Glow',
}

const picker = ref<HTMLInputElement | null>(null)
function onPick(event: Event): void {
  const input = event.target as HTMLInputElement, files = [...(input.files ?? [])]
  input.value = ''
  if (files.length > 0) store.addPictures(files).catch((reason: unknown) => { store.error = reason instanceof Error ? reason.message : String(reason) })
}
const slots = computed(() => store.paint?.slots ?? [])
const missing = computed(() => slots.value.filter(slot => !slot.ready))
const textureNote = computed(() => {
  if (!store.source) return ''
  if (missing.value.length > 0) return 'The file only names these pictures, it does not hold them. Add them, or drop them on the window.'
  if (slots.value.length > 0) return ''
  if (!store.paint) return 'This model has no textures or colors.'
  if (store.hasTexturePlaces) return 'This model has texture coordinates but no pictures. You can add some.'
  return ''
})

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
const percent = (x: number): string => `${(100 * x).toFixed(x > 0 && x < 0.01 ? 2 : 0)}%`

const saving = ref(false)
async function save(): Promise<void> {
  saving.value = true
  try {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([await store.bakeFiles()], { type: 'application/zip' }))
    link.download = `${(store.source?.name ?? 'model').replace(/\.[^.]+$/, '')}_baked.zip`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  } catch (reason) {
    store.error = `The files could not be written: ${reason instanceof Error ? reason.message : String(reason)}`
  } finally { saving.value = false }
}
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
      <button class="btn primary save" data-action="save-bake" :disabled="saving || store.status !== 'done'"
        title="A ZIP with the mesh as GLB (maps inside) and as OBJ (quads), and every map as PNG." @click="save"
      >{{ saving ? 'Writing the Files…' : 'Download Mesh and Maps' }}</button>
      <dl>
        <div title="The pieces that the mesh was cut into to lie flat on the texture."><dt>Pieces</dt><dd class="num">{{ count(store.baked.charts) }}</dd></div>
        <div title="The share of the texture that the mesh covers."><dt>Texture Used</dt><dd class="num">{{ percent(store.baked.used) }}</dd></div>
        <div title="Texels for which no ray met the original, so that the nearest place of it was taken. If this is high, set a larger Ray Reach."><dt>Rays That Missed</dt><dd class="num">{{ percent(store.baked.missed) }}</dd></div>
        <div><dt>Time</dt><dd class="num">{{ (store.baked.ms / 1000).toFixed(1) }} s</dd></div>
      </dl>
    </section>

    <section class="group">
      <h3>Bake From the Original</h3>
      <p v-if="!store.mesh" class="dim note">Rebuild the mesh first. Then its maps can be baked here.</p>
      <label v-for="flag in FLAGS" :key="flag.key" class="check line" :title="flag.help">
        <input v-model="store.bakeSettings[flag.key]" type="checkbox" :data-bake="flag.key">{{ flag.label }}
      </label>
      <label class="row size" title="Texels along each side of the maps.">
        <span class="label">Map Size</span>
        <select v-model.number="store.bakeSettings.size" class="wide" data-bake="size"><option v-for="size in SIZES" :key="size" :value="size">{{ size }} × {{ size }}</option></select>
      </label>
      <button class="btn primary save" data-action="bake-here" :disabled="!store.mesh || store.status !== 'done'" @click="store.bakeQuietly()">
        {{ store.status === 'baking' ? `Baking… ${Math.round(store.progress.fraction * 100)}%` : store.baked ? 'Bake Again' : 'Bake Maps' }}
      </button>
    </section>

    <section class="group">
      <h3>Textures of the Original</h3>
      <ul v-if="slots.length > 0">
        <li v-for="(slot, at) in slots" :key="at" :class="{ warn: !slot.ready }" :title="slot.name"><span class="name">{{ slot.name }}</span><span>{{ slot.ready ? LABELS[slot.kind] : 'missing' }}</span></li>
      </ul>
      <p v-if="textureNote" class="dim note">{{ textureNote }}</p>
      <template v-if="store.paint && store.hasTexturePlaces">
        <button class="btn small" data-action="add-pictures" @click="picker?.click()">Add Pictures…</button>
        <input ref="picker" type="file" multiple hidden :accept="PICTURE_TYPES" data-role="pictures" @change="onPick">
      </template>
    </section>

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
.map:hover { background: #384050; }
.map.on { color: var(--text); border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.map canvas, .word { width: 100%; aspect-ratio: 1; border-radius: 2px; background: var(--field); }
.word { display: grid; place-items: center; font-weight: 600; }
.save { width: 100%; margin: 4px 0 6px; }
.line { display: flex; min-height: 22px; }
.size { grid-template-columns: 76px minmax(0, 1fr) 0; margin: 2px 0; }
.note { margin-bottom: 6px; line-height: 1.45; }
dl > div { display: flex; justify-content: space-between; gap: 8px; line-height: 20px; }
dt { color: var(--text-dim); }
ul { margin: 0 0 6px; padding: 0; list-style: none; }
li { display: flex; justify-content: space-between; gap: 8px; line-height: 19px; }
li .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.warn { color: var(--warn); }
</style>
