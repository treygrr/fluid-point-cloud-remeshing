<script setup lang="ts">
// The way from a model to a baked mesh, as a bar: which step is worked on, which are done, and the way back to them.
import { computed } from 'vue'
import OverviewPanel from './panels/OverviewPanel.vue'
import Icon from './Icon.vue'
import Popover from './Popover.vue'
import SourceLink from './SourceLink.vue'
import { STEPS, at } from './steps'
import { useAppStore } from './store'

const store = useAppStore()
const now = computed(() => at(store.step))
</script>

<template>
  <header class="bar">
    <nav class="steps" aria-label="Steps">
      <button
        v-for="(s, i) in STEPS" :key="s.step" class="step" :class="{ on: i === now, done: i < now }" :aria-current="i === now ? 'step' : undefined"
        :disabled="i !== now && !store.canGo(s.step)" :data-step="s.step" :title="s.says" :aria-label="s.label" @click="store.goTo(s.step)"
      ><i><Icon v-if="i < now" name="check" /><template v-else>{{ i + 1 }}</template></i><span class="word">{{ s.label }}</span></button>
    </nav>
    <Popover title="Overview" label="Overview" icon="overview" action="overview" help="The model, what became of it, and how long it took."><OverviewPanel /></Popover>
    <SourceLink class="code" />
  </header>
</template>

<style scoped>
.bar { display: flex; align-items: center; gap: 12px; padding: 0 12px; background: var(--panel); border-bottom: 1px solid var(--line); }
.steps { display: flex; flex: 1; align-items: center; min-width: 0; }
.step { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 12px 0 6px; color: var(--text-dim); white-space: nowrap; background: none; border: 0; border-radius: 17px; cursor: pointer; }
.step + .step { margin-left: 22px; position: relative; }
.step + .step::before { content: ''; position: absolute; right: 100%; width: 18px; height: 1px; margin-right: 2px; background: var(--line); }
.step i { display: grid; place-items: center; width: 24px; height: 24px; font-style: normal; font-weight: 600; border: 1px solid var(--line); border-radius: 50%; }
.step i svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; }
@media (hover: hover) { .step:hover:not(:disabled, .on) { color: var(--text); background: var(--panel-raised); } }
.step:disabled { cursor: default; }
.step:disabled:not(.done) { opacity: 0.55; }
.step.done { color: var(--text); }
.step.done i { color: var(--accent); border-color: var(--accent); }
.step.on { color: var(--text); font-weight: 600; background: var(--panel-raised); }
.step.on i { color: var(--accent-text); background: var(--accent); border-color: var(--accent); }
@media (pointer: coarse) { .step { height: 44px; border-radius: 22px; } }
/* A phone: circles, and the name of the step that is worked on. Upright it is under its circle. */
@media (max-width: 760px) {
  .bar { gap: 6px; padding: 0 8px; }
  .code { margin-left: -6px; }
  .step { justify-content: center; min-width: 44px; padding: 0 6px; }
  .step.on { background: none; }
  .step:not(.on) .word { display: none; }
  .step + .step { margin-left: 14px; }
  .step + .step::before { width: 10px; }
  .step i { width: 28px; height: 28px; }
}
@media (max-width: 760px) and (orientation: portrait), (max-width: 760px) and (min-height: 501px) {
  .step { position: relative; flex: 1; height: 54px; padding: 0 0 14px; }
  .step + .step { margin-left: 0; }
  .step + .step::before { right: calc(50% + 19px); left: calc(19px - 50%); top: 19.5px; width: auto; margin: 0; }
  .step .word { position: absolute; bottom: 4px; font-size: 12px; }
}
/* No room beside five steps: it is in the Overview. */
@media (max-width: 359px) { .code { display: none; } }
</style>
