<script setup lang="ts">
// What belongs to no single view: the file, what became of it, how long it took, what to look at, and the keys.
import { computed } from 'vue'
import { count, milliseconds, percent } from '../format'
import { useAppStore } from '../store'
import Facts from './Facts.vue'
import { NONE } from './results'
import type { ResultSection } from './results'

const store = useAppStore()
const loops = computed(() => {
  if (!store.applied) return 'None'
  const kinds = [...new Set(store.applied.map(l => l.part))]
  return kinds.map(part => part[0].toUpperCase() + part.slice(1)).join(', ')
})
const sections = computed<ResultSection[]>(() => {
  const { source, stats, mesh, baked, mirror } = store, run = stats && store.settled ? stats : null
  const times = [source?.prepareMs, run?.ms, mesh ? run?.msRebuild : undefined, baked?.ms]
  const said = (ms: number | undefined): string => ms === undefined ? NONE : milliseconds(ms), total = times.reduce<number>((sum, ms) => sum + (ms ?? 0), 0)
  return [
    { title: 'Project', lines: [
      { label: 'File', value: source?.name ?? NONE, help: source?.name },
      { label: 'Symmetry', value: !source ? NONE : mirror ? `On, across ${'XYZ'[mirror.axis]}` : 'Off' },
      { label: 'Face loops', value: loops.value },
      { label: 'Triangles before', value: source ? count(source.triangles) : NONE },
      { label: 'Quads after', value: mesh && run ? count(run.quads) : NONE },
      { label: 'Vertices kept', value: mesh && run && source ? percent(run.vertices / source.vertices) : NONE, help: 'The vertices of the new mesh, as a share of those of the model.' },
    ] },
    { title: 'Time', lines: [
      { label: 'Opening', value: said(times[0]) }, { label: 'Fluid', value: said(times[1]) }, { label: 'Mesh', value: said(times[2]) }, { label: 'Bake', value: said(times[3]) },
      { label: 'All together', value: total > 0 ? milliseconds(total) : NONE },
    ] },
  ]
})
/** What the user may want to look at again. */
const notes = computed(() => {
  const { stats, mesh, baked, paint } = store, out: string[] = []
  const missing = paint?.slots.filter(slot => !slot.ready).length ?? 0, kept = stats?.loops ?? 0
  // With symmetry an eye and an ear count once: they are laid on one side.
  const laid = store.applied ? (store.mirror ? store.applied.filter(l => l.twin === l.name || l.name.startsWith('Left')).length : store.applied.length) : 0
  if (missing > 0) out.push(`${missing === 1 ? 'A texture is' : `${missing} textures are`} missing from the file. Add ${missing === 1 ? 'it' : 'them'} in Open.`)
  if (store.settled && laid > kept) out.push(`${laid - kept === 1 ? 'One face loop was' : `${laid - kept} face loops were`} left out to keep the mesh clean. A higher density or symmetry can help.`)
  if (mesh && stats && stats.folded > 0) out.push(`${count(stats.folded)} ${stats.folded === 1 ? 'quad is' : 'quads are'} folded over.`)
  if (baked && baked.missed > 0.02) out.push(`${percent(baked.missed)} of the rays missed the model. A larger Ray Reach can help.`)
  return out
})
const KEYS = [['1 to 4', 'The views'], ['Home', 'The whole model'], ['G, R', 'Move, Relax'], ['[ ]', 'Brush smaller, larger'], ['Esc', 'Put the brush down'], ['Ctrl or Cmd + Z', 'Undo a stroke']]
</script>

<template>
  <div data-role="overview">
    <ul v-if="notes.length > 0" class="notes"><li v-for="note in notes" :key="note">{{ note }}</li></ul>
    <Facts :sections="sections" />
    <section class="keys">
      <h3>Keys</h3>
      <dl class="facts"><div v-for="[key, what] in KEYS" :key="key"><dt>{{ what }}</dt><dd>{{ key }}</dd></div></dl>
    </section>
  </div>
</template>

<style scoped>
.notes { display: grid; gap: 5px; margin: 0 0 11px; padding: 8px 10px; list-style: none; line-height: 1.45; background: #ffc2471c; border: 1px solid #ffc24766; border-radius: 5px; }
.keys { margin-top: 11px; }
h3 { margin-bottom: 2px; font-size: 12px; font-weight: 600; }
@media (pointer: coarse) { .keys { display: none; } }
</style>
