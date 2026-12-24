<script setup lang="ts">
// Seams and flow: the three tools for lines on the model, and the settings of the one in the hand.
import { computed } from 'vue'
import { FLOW_REACH, LINE_TOOLS, useSeamStore } from '../seams'
import type { LineToolId } from '../seams'
import { useAppStore } from '../store'
import { activateTool } from '../tools/registry'
import NumberControl from './NumberControl.vue'

const store = useAppStore()
const seams = useSeamStore()
const tools = Object.values(LINE_TOOLS)
const line = computed(() => seams.tool?.line ?? 'Lines on the model that the rows of quads follow. Pick one to draw it.')

const NAMES: Record<LineToolId, [string, string]> = { seam: ['line', 'lines'], loop: ['ring', 'rings'], flow: ['curve', 'curves'] }
const countText = (id: LineToolId): string => {
  const n = seams.counts[id]
  return n === 0 ? '' : `${n} ${NAMES[id][n === 1 ? 0 : 1]}`
}
const clearLabel = computed(() => (seams.tool ? `Clear ${{ seam: 'Seams', loop: 'Loops', flow: 'Flow' }[seams.tool.id]}` : ''))
</script>

<template>
  <details class="group" open data-role="seams">
    <summary>Seams and Flow</summary>
    <div class="tools" role="toolbar" aria-label="Seams and Flow">
      <button
        v-for="tool in tools" :key="tool.id" class="brush" :class="{ selected: seams.tool?.id === tool.id }"
        :style="{ '--brush': tool.colour }" :aria-pressed="seams.tool?.id === tool.id" :data-line-tool="tool.id"
        :title="`${tool.label} (${tool.shortcut.toUpperCase()}). Click again, or Esc, to put it down.`"
        @click="activateTool(seams.tool?.id === tool.id ? 'orbit' : tool.id)"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="tool.icon" /></svg>
        <span class="name">{{ tool.label }}</span>
        <span class="count num">{{ countText(tool.id) }}</span>
        <kbd>{{ tool.shortcut.toUpperCase() }}</kbd>
      </button>
    </div>
    <p class="line" :class="{ dim: !seams.tool }" data-role="seam-line">{{ line }}</p>

    <template v-if="seams.tool?.id === 'loop'">
      <div class="row" title="X and Y are the two ways that the quads run at the spot you click.">
        <span class="label">Turn</span>
        <span class="wide turns">
          <button class="btn small" :class="{ on: seams.turn === 0 }" data-turn="x" @click="seams.setTurn(0)">X</button>
          <button class="btn small" :class="{ on: seams.turn === 90 }" data-turn="y" @click="seams.setTurn(90)">Y</button>
        </span>
      </div>
      <NumberControl
        label="Angle" :min="-90" :max="90" :step="1" unit="°" :reset-to="0" data-seam-setting="angle"
        help="Any angle between X, which is 0, and Y, which is 90."
        :model-value="seams.turn" @update:model-value="seams.setTurn($event, false)"
      />
    </template>
    <NumberControl
      v-if="seams.tool?.id === 'flow'" label="Reach" :min="FLOW_REACH.min" :max="FLOW_REACH.max" :step="FLOW_REACH.step"
      unit="% size" log :reset-to="FLOW_REACH.initial" data-seam-setting="reach"
      help="How far from the next curve the rows still bend, in percent of the size of the model."
      :model-value="seams.reach" @update:model-value="seams.setReach($event)"
    />

    <div v-if="seams.tool" class="steps">
      <button class="btn small" :disabled="!store.canUndo" title="Back to before the last change" @click="store.undo()">Undo</button>
      <button class="btn small" :disabled="!store.canRedo" title="Forward again" @click="store.redo()">Redo</button>
      <span class="gap" />
      <button
        v-if="seams.selected" class="btn small" data-action="delete-loop" title="Takes this ring away (Delete)"
        @click="seams.remove(new Set([seams.selected.id]))"
      >Delete Ring</button>
      <button
        class="btn small" data-action="clear-lines" :disabled="seams.counts[seams.tool.id] === 0"
        @click="seams.clear(seams.tool.id)"
      >{{ clearLabel }}</button>
    </div>
  </details>
</template>

<style scoped>
.tools { display: grid; gap: 3px; }
.brush { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto 18px; align-items: center; gap: 7px;
  height: 26px; padding: 0 7px; text-align: left; background: var(--panel-raised); border: 1px solid var(--line);
  border-radius: 4px; cursor: pointer; }
.brush:hover { background: #384050; }
.brush svg { width: 16px; height: 16px; fill: none; stroke: var(--brush); stroke-width: 2; stroke-linecap: round;
  stroke-linejoin: round; }
.count { color: var(--text-dim); font-size: 11px; }
kbd { font: inherit; font-size: 10px; text-align: center; color: var(--text-dim); border: 1px solid var(--line);
  border-radius: 3px; }
.brush.selected { border-color: var(--brush); box-shadow: inset 3px 0 0 var(--brush);
  background: color-mix(in srgb, var(--brush) 20%, var(--panel-raised)); font-weight: 600; }
.brush.selected .count { color: var(--text); font-weight: 400; }
.line { margin: 6px 0 4px; line-height: 16px; white-space: normal; user-select: text; -webkit-user-select: text; }
.turns { display: flex; gap: 4px; }
.turns .btn { min-width: 34px; font-weight: 600; }
.steps { display: flex; align-items: center; gap: 5px; margin-top: 6px; }
.gap { flex: 1; }
</style>
