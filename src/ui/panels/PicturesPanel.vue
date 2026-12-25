<script setup lang="ts">
// The textures of the original: which there are, and adding those that its file only names.
import { computed, ref } from 'vue'
import type { MapKind } from '../../engine/bake/types'
import { PICTURE_TYPES } from '../io/paint'
import { useAppStore } from '../store'
import { MAP_LABELS } from './results'

const store = useAppStore()
const TOUCH = matchMedia('(pointer: coarse)').matches
const picker = ref<HTMLInputElement | null>(null)
function onPick(event: Event): void {
  const input = event.target as HTMLInputElement, files = [...(input.files ?? [])]
  input.value = ''
  if (files.length > 0) store.addPictures(files).catch((reason: unknown) => { store.error = reason instanceof Error ? reason.message : String(reason) })
}
const slots = computed(() => store.paint?.slots ?? [])
const note = computed(() => {
  if (slots.value.some(slot => !slot.ready)) return `The file only names these pictures, it does not hold them. Add them${TOUCH ? '.' : ', or drop them on the window.'}`
  if (slots.value.length > 0) return ''
  if (!store.paint) return 'This model has no textures or colors.'
  return store.hasTexturePlaces ? 'This model has texture coordinates but no pictures. You can add some.' : ''
})
const labelOf = (kind: string): string => MAP_LABELS[kind as MapKind]
</script>

<template>
  <section class="group">
    <h3>Textures</h3>
    <ul v-if="slots.length > 0">
      <li v-for="(slot, at) in slots" :key="at" :class="{ warn: !slot.ready }" :title="slot.name"><span class="name">{{ slot.name }}</span><span>{{ slot.ready ? labelOf(slot.kind) : 'missing' }}</span></li>
    </ul>
    <p v-if="note" class="dim note">{{ note }}</p>
    <template v-if="store.paint && store.hasTexturePlaces">
      <button class="btn small" data-action="add-pictures" @click="picker?.click()">Add Pictures…</button>
      <input ref="picker" type="file" multiple hidden :accept="PICTURE_TYPES" data-role="pictures" @change="onPick">
    </template>
  </section>
</template>

<style scoped>
.note { margin-bottom: 6px; line-height: 1.45; }
ul { margin: 0 0 6px; padding: 0; list-style: none; }
li { display: flex; justify-content: space-between; gap: 8px; line-height: 19px; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.warn { color: var(--warn); }
</style>
