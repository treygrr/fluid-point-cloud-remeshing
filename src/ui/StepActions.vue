<script setup lang="ts">
// The buttons of the step: one that goes on, and what else can be done here. While something is made they make way for
// how far it is.
import { computed } from 'vue'
import { chooseFiles, saveBake, saveObj } from './files'
import { useAppStore } from './store'

interface Action { label: string; act: string; go: () => void; off?: boolean; help?: string }
const store = useAppStore()
const busy = computed(() => store.status === 'running' || store.status === 'loading' || store.status === 'rebuilding' || store.status === 'baking')

const apply: Action = { label: 'Apply Loops', act: 'apply-loops', go: () => { void store.applyLoops() }, help: 'Lets the bubbles flow again, along the loops. Your brush strokes are made again after it.' }
const actions = computed<Action[]>(() => {
  const simulate = (label: string): Action => ({ label, act: 'run', go: store.simulate })
  switch (store.step) {
    case 'open': return store.source
      ? [{ label: 'Next: Fluid', act: 'next', go: () => store.goTo('fluid'), off: store.asking, help: store.asking ? 'Choose first whether symmetry is on.' : undefined }, { label: 'Open Another…', act: 'open', go: chooseFiles }]
      : [{ label: 'Open a Model…', act: 'open', go: chooseFiles }]
    case 'fluid': return !store.settled ? [simulate('Simulate')]
      : store.stale ? [simulate('Simulate'), { label: 'Next', act: 'next', go: () => store.goTo('face'), help: 'Goes on with the bubbles as they are.' }]
        : [{ label: 'Next: Face Topology', act: 'next', go: () => store.goTo('face') }, simulate('Simulate Again')]
    case 'face': return store.loopsWaiting
      ? [apply, { label: 'Skip', act: 'next', go: () => store.goTo('mesh'), help: 'Goes on with the bubbles as they are.' }]
      : [{ label: 'Next: Mesh', act: 'next', go: () => store.goTo('mesh'), off: !store.canGo('mesh') }]
    case 'mesh': return store.mesh
      ? [{ label: 'Next: Bake', act: 'next', go: () => store.goTo('bake') }, { label: 'Export OBJ', act: 'export', go: () => { void saveObj(store) } }]
      : [{ label: 'Build the Mesh', act: 'rebuild', go: store.rebuildQuietly }]
    case 'bake': return store.baked
      ? [{ label: 'Download All', act: 'save-bake', go: () => { void saveBake(store) }, help: 'A ZIP with the mesh as GLB (maps inside) and as OBJ (quads), and every map as PNG.' }, { label: 'Bake Again', act: 'bake', go: store.bakeQuietly }]
      : [{ label: 'Bake Maps', act: 'bake', go: store.bakeQuietly }, { label: 'Export OBJ', act: 'export', go: () => { void saveObj(store) } }]
  }
  return []
})
</script>

<template>
  <div class="actions" data-role="actions">
    <template v-if="busy">
      <span class="making" role="status"><i :style="{ width: `${store.progress.fraction * 100}%` }" /><span>{{ store.progress.stage || 'Working' }}</span></span>
      <button v-if="store.status === 'running'" class="btn big" data-action="cancel" @click="store.cancel()">Cancel</button>
    </template>
    <button
      v-for="(a, i) in busy ? [] : actions" :key="a.act" class="btn big" :class="{ primary: i === 0 }" :data-action="a.act" :disabled="a.off || store.asking && a.act === 'next'"
      :title="a.help" @click="a.go()"
    >{{ a.label }}</button>
  </div>
</template>

<style scoped>
.actions { display: flex; gap: 7px; padding: 10px; background: var(--panel); }
.btn.primary { flex: 1; }
.making { position: relative; display: grid; flex: 1; align-items: center; min-width: 0; height: 34px; padding: 0 11px; overflow: hidden; background: var(--field); border: 1px solid var(--line); border-radius: 5px; }
.making i { position: absolute; inset: 0 auto 0 0; background: #f0913a44; border-right: 2px solid var(--accent); transition: width 0.15s; }
.making span { position: relative; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
