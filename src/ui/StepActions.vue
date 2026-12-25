<script setup lang="ts">
// The buttons of the step: one that goes on, and what else can be done here. While something is made they make way for
// how far it is. On a phone the settings are opened here too: the new mesh has none.
import { computed } from 'vue'
import { chooseFiles, saveBake, saveObj } from './files'
import Icon from './Icon.vue'
import { sheet, toggleSheet } from './Popover.vue'
import { useAppStore } from './store'

/** The first leads on. The one that is lit is the one to press next, mostly the same. */
interface Action { label: string; act: string; go: () => void; off?: boolean; help?: string; lit?: boolean }
const store = useAppStore()
const busy = computed(() => store.status === 'running' || store.status === 'loading' || store.status === 'rebuilding' || store.status === 'baking')

const apply: Action = { label: 'Apply Loops', act: 'apply-loops', go: () => { void store.applyLoops() }, help: 'Lets the bubbles flow again, along the loops. Your brush strokes are made again after it.' }
const actions = computed<Action[]>(() => {
  const simulate = (label: string): Action => ({ label, act: 'run', go: store.simulate })
  switch (store.step) {
    case 'open': return store.source
      ? [{ label: 'Next: Fluid', act: 'next', go: () => store.goTo('fluid'), off: store.asking, help: store.asking ? 'Choose first whether symmetry is on.' : undefined }, { label: 'Open Another…', act: 'open', go: chooseFiles }]
      : [{ label: 'Open a Model…', act: 'open', go: chooseFiles }]
    // The two stay in their places when a setting is changed: that happens with the very press on one of them.
    case 'fluid': return !store.settled ? [simulate('Simulate')]
      : [{ label: 'Next: Face Topology', act: 'next', go: () => store.goTo('face'), lit: !store.stale }, { ...simulate('Simulate Again'), lit: store.stale }]
    case 'face': return store.loopsWaiting
      ? [apply, { label: 'Skip', act: 'next', go: () => (store.loops.length === 0 ? store.withoutLoops() : store.goTo('mesh')), help: 'Goes on with the bubbles as they are.' }]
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
    <button
      v-if="store.step !== 'mesh'" class="btn big settings" :class="{ open: sheet === 'settings' }" aria-label="Settings" :aria-expanded="sheet === 'settings'" data-action="settings"
      @click="toggleSheet('settings')"
    ><Icon name="settings" /></button>
    <template v-if="busy">
      <span class="making" role="status"><i :style="{ width: `${store.progress.fraction * 100}%` }" /><span>{{ store.progress.stage || 'Working' }}</span></span>
      <button v-if="store.status === 'running'" class="btn big" data-action="cancel" @click="store.cancel()">Cancel</button>
    </template>
    <button
      v-for="(a, i) in busy ? [] : actions" :key="a.act" class="btn big" :class="{ main: i === 0, primary: a.lit ?? i === 0 }" :data-action="a.act" :disabled="a.off || store.asking && a.act === 'next'"
      :title="a.help" @click="a.go()"
    >{{ a.label }}</button>
  </div>
</template>

<style scoped>
.actions { display: flex; gap: 7px; padding: 10px; background: var(--panel); }
.btn.main { flex: 1; }
.settings { display: none; }
.making { position: relative; display: grid; flex: 1; align-items: center; min-width: 0; height: 34px; padding: 0 11px; overflow: hidden; background: var(--field); border: 1px solid var(--line); border-radius: 5px; }
.making i { position: absolute; inset: 0 auto 0 0; background: #f0913a44; border-right: 2px solid var(--accent); transition: width 0.15s; }
.making span { position: relative; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (pointer: coarse) { .making { height: 44px; } }
@media (max-width: 760px), (max-height: 500px) {
  .actions { position: relative; z-index: 21; gap: 8px; padding: 8px; }
  .actions .btn { min-width: 0; height: 44px; line-height: 1.15; white-space: normal; text-wrap: balance; }
  .settings { display: inline-flex; flex: none; width: 44px; padding: 0; }
  .settings.open { background: #384050; border-color: var(--accent); }
  .settings svg { width: 24px; height: 24px; }
  .making { height: 44px; }
}
/* In the column on the right: the button that goes on is the lowest. */
@media (max-height: 500px) and (orientation: landscape) {
  .actions { z-index: auto; flex-wrap: wrap; }
  .making, .actions .btn { flex: 1 1 100px; }
  .actions .btn:not(.main) { order: -1; }
  .actions .settings { flex: none; order: 0; }
}
</style>
