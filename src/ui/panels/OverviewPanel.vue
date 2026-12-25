<script setup lang="ts">
// What belongs to no single view: the file, what became of it, how long it took, what to look at, and the keys.
import { computed } from 'vue'
import { PARTS } from '../face/outlines'
import { count, milliseconds, percent } from '../format'
import { useAppStore } from '../store'
import SourceLink from '../SourceLink.vue'
import Facts from './Facts.vue'
import { NONE } from './results'
import type { ResultSection } from './results'

const store = useAppStore()
/** The loops that the squares go along, and those that there was no room for. With symmetry one of a pair stands for both. */
const loops = computed(() => {
  const names = new Set(store.stats?.loopNames ?? []), all = store.settled ? store.applied ?? [] : []
  const kept = all.filter(l => names.has(l.name) || (store.mirror && names.has(l.twin)))
  const said = (list: typeof all): string[] => PARTS.flatMap(({ part, all: both, pair }) => {
    const own = list.filter(l => l.part === part)
    return own.length === 0 ? [] : [pair && own.length === 1 ? own[0].name : both]
  })
  return { kept: said(kept), missing: said(all.filter(l => !kept.includes(l))) }
})
const sections = computed<ResultSection[]>(() => {
  const { source, stats, mesh, baked, mirror } = store, run = stats && store.settled ? stats : null
  const times = [source?.prepareMs, run?.ms, mesh ? run?.msRebuild : undefined, baked?.ms]
  const said = (ms: number | undefined): string => ms === undefined ? NONE : milliseconds(ms), total = times.reduce<number>((sum, ms) => sum + (ms ?? 0), 0)
  return [
    { title: 'Project', lines: [
      { label: 'File', value: source?.name ?? NONE, help: source?.name },
      { label: 'Symmetry', value: !source ? NONE : mirror ? `On, across ${'XYZ'[mirror.axis]}` : 'Off' },
      { label: 'Face loops', value: loops.value.kept.join(', ') || 'None' },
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
  const missing = paint?.slots.filter(slot => !slot.ready).length ?? 0, left = loops.value.missing, closed = store.source?.closed === true
  if (missing > 0) out.push(`${missing === 1 ? 'A texture is' : `${missing} textures are`} missing from the file. Add ${missing === 1 ? 'it' : 'them'} in Open.`)
  if (left.length > 0) out.push(`There was no room for all face loops: ${left.join(', ')} left out. A higher density${store.mirror ? '' : ', or symmetry,'} can help.`)
  if (mesh && stats && stats.folded > 0) out.push(`${count(stats.folded)} ${stats.folded === 1 ? 'quad is' : 'quads are'} folded over.`)
  if (mesh && stats && closed && stats.open > 0) out.push(`The new mesh has a hole: ${count(stats.open)} edges with only one quad. Another density can help.`)
  if (mesh && stats && stats.crowded > 0) out.push(`${count(stats.crowded)} ${stats.crowded === 1 ? 'edge is' : 'edges are'} shared by more than two quads. Another density can help.`)
  if (mesh && stats && stats.loops > 0 && stats.regular < 0.95) out.push(`The squares do not close cleanly along the face loops: ${percent(stats.regular)} regular. Another density can help.`)
  if (baked && baked.missed > 0.02) out.push(`${percent(baked.missed)} of the rays missed the model. A larger Ray Reach can help.`)
  return out
})
const KEYS = [['1 to 4', 'The views'], ['Home', 'The whole model'], ['G, R', 'Move, Relax'], ['[ ]', 'Brush smaller, larger'], ['Esc', 'Put the brush down'], ['Ctrl or Cmd + Z', 'Undo']]
</script>

<template>
  <div data-role="overview">
    <ul v-if="notes.length > 0" class="notes"><li v-for="note in notes" :key="note">{{ note }}</li></ul>
    <Facts :sections="sections" />
    <section class="keys">
      <h3>Keys</h3>
      <dl class="facts"><div v-for="[key, what] in KEYS" :key="key"><dt>{{ what }}</dt><dd>{{ key }}</dd></div></dl>
    </section>
    <SourceLink class="code" label="Source Code on GitHub" />
  </div>
</template>

<style scoped>
.notes { display: grid; gap: 5px; margin: 0 0 11px; padding: 8px 10px; list-style: none; line-height: 1.45; background: #ffc2471c; border: 1px solid #ffc24766; border-radius: 5px; }
.keys { margin-top: 11px; }
h3 { margin-bottom: 2px; font-size: 12px; font-weight: 600; }
@media (pointer: coarse) { .keys { display: none; } }
/* Only where the bar has no room for it. */
.code { display: none; }
@media (max-width: 359px) { .code { display: flex; width: 100%; margin-top: 12px; } }
</style>
