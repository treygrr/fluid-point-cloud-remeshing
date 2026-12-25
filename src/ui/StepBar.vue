<script setup lang="ts">
// The way from a model to a baked mesh, as a bar: which step is worked on, which are done, and the way back to them.
import { computed } from 'vue'
import OverviewPanel from './panels/OverviewPanel.vue'
import Icon from './Icon.vue'
import Popover from './Popover.vue'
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
        :disabled="i !== now && !store.canGo(s.step)" :data-step="s.step" :title="s.says" @click="store.goTo(s.step)"
      ><i><Icon v-if="i < now" name="check" /><template v-else>{{ i + 1 }}</template></i><span class="word">{{ s.label }}</span></button>
    </nav>
    <Popover title="Overview" label="Overview" icon="overview" action="overview" help="The model, what became of it, and how long it took."><OverviewPanel /></Popover>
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
.step:hover:not(:disabled, .on) { color: var(--text); background: var(--panel-raised); }
.step:disabled { cursor: default; }
.step:disabled:not(.done) { opacity: 0.55; }
.step.done { color: var(--text); }
.step.done i { color: var(--accent); border-color: var(--accent); }
.step.on { color: var(--text); font-weight: 600; background: var(--panel-raised); }
.step.on i { color: var(--accent-text); background: var(--accent); border-color: var(--accent); }
</style>
