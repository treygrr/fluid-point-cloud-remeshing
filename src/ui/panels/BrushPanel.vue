<script setup lang="ts">
// The brushes: which one is in the hand, how wide and how strong it is, the mirrors of the symmetry, the steps back
// and forth over what was painted, and a line that says what the selected brush does.
import { computed } from 'vue'
import { useAppStore } from '../store'
import { BRUSHES, BRUSH_RADIUS, BRUSH_STRENGTH, MIRRORS, brushLine, brushOf, setCounts, strokeCounts } from './brushes'
import NumberControl from './NumberControl.vue'

const store = useAppStore()

const counts = computed(() => strokeCounts(store.strokes))
/** Strokes and values set on vertices together: what Clear takes away. */
const all = computed(() => {
  const set = setCounts(store.strokes)
  return { density: counts.value.density + set.density, magnetism: counts.value.magnetism + set.magnetism,
    direction: counts.value.direction + set.direction }
})
const selected = computed(() => brushOf(store.tool))
const line = computed(() => brushLine(store.tool, store.pointMode))

/** What a brush has painted; nothing is said of a brush that has painted nothing. */
const strokesText = (n: number): string => n === 0 ? '' : n === 1 ? '1 stroke' : `${n} strokes`

// The strength is shown in percent; the store keeps it as a part of 1.
const strength = computed(() => Number((store.brush.strength * 100).toPrecision(6)))
</script>

<template>
  <details class="group" open data-role="brushes">
    <summary>Brushes</summary>
    <div class="brushes" role="toolbar" aria-label="Brushes">
      <button
        v-for="brush in BRUSHES" :key="brush.kind" class="brush" :class="{ selected: store.tool === brush.kind }"
        :style="{ '--brush': brush.color }" :aria-pressed="store.tool === brush.kind" :data-brush="brush.kind"
        :title="`${brush.label} (${brush.key.toUpperCase()}). Click again, or Esc, to put it down.`"
        @click="store.setTool(store.tool === brush.kind ? null : brush.kind)"
      >
        <i class="swatch" />
        <span class="name">{{ brush.label }}</span>
        <span class="strokes num">{{ strokesText(counts[brush.kind]) }}</span>
        <kbd>{{ brush.key.toUpperCase() }}</kbd>
      </button>
    </div>
    <p class="line" :class="{ dim: !selected }" data-role="brush-line">{{ line }}</p>

    <NumberControl
      label="Radius" :min="BRUSH_RADIUS.min" :max="BRUSH_RADIUS.max" :step="BRUSH_RADIUS.step" unit="% size" log
      :reset-to="BRUSH_RADIUS.initial" data-brush-setting="radius"
      help="How wide the brush is, in percent of the size of the model. On a large flat face the paint cannot be finer than about 1%."
      :model-value="store.brush.radius" @update:model-value="store.setBrush({ radius: $event })"
    />
    <NumberControl
      label="Strength" :min="BRUSH_STRENGTH.min * 100" :max="BRUSH_STRENGTH.max * 100" :step="BRUSH_STRENGTH.step * 100"
      unit="%" :reset-to="BRUSH_STRENGTH.initial * 100" data-brush-setting="strength"
      help="How much one stroke lays on or takes away. 100 paints fully in one stroke."
      :model-value="strength" @update:model-value="store.setBrush({ strength: $event / 100 })"
    />
    <div class="row" title="Symmetry: every stroke, and every value set on a vertex, is also laid on its mirror image.">
      <span class="label">Symmetry</span>
      <span class="wide mirrors" role="group" aria-label="Symmetry">
        <button
          v-for="mirror in MIRRORS" :key="mirror.axis" class="btn small" :class="{ on: store.symmetry[mirror.axis] }"
          :aria-pressed="store.symmetry[mirror.axis]" :data-symmetry="mirror.axis" :title="mirror.help"
          @click="store.setSymmetry({ [mirror.axis]: !store.symmetry[mirror.axis] })"
        >{{ mirror.label }}</button>
      </span>
    </div>

    <div class="steps">
      <button
        class="btn small" data-action="undo" :disabled="!store.canUndo" title="Back to the paint before the last change"
        @click="store.undo()"
      >Undo</button>
      <button
        class="btn small" data-action="redo" :disabled="!store.canRedo" title="Forward again" @click="store.redo()"
      >Redo</button>
      <span class="gap" />
      <button
        v-if="selected" class="btn small" data-action="clear" :disabled="all[selected.kind] === 0"
        :title="`Takes away everything painted with ${selected.label}, and what is set of it on single vertices`"
        @click="store.clearStrokes(selected.kind)"
      >Clear {{ selected.label }}</button>
      <button
        class="btn small" data-action="clear-all" :disabled="store.strokes.length === 0"
        title="Takes away everything painted, with every brush, and every value set on a vertex"
        @click="store.clearStrokes()"
      >Clear All</button>
    </div>
  </details>
</template>

<style scoped>
.brushes { display: grid; gap: 3px; }
.brush { display: grid; grid-template-columns: 12px minmax(0, 1fr) auto 18px; align-items: center; gap: 7px;
  height: 26px; padding: 0 7px; text-align: left; background: var(--panel-raised); border: 1px solid var(--line);
  border-radius: 4px; cursor: pointer; }
.brush:hover { background: #384050; }
.swatch { width: 12px; height: 12px; background: var(--brush); border-radius: 3px; }
.strokes { color: var(--text-dim); font-size: 11px; }
kbd { font: inherit; font-size: 10px; text-align: center; color: var(--text-dim); border: 1px solid var(--line);
  border-radius: 3px; }
/* The brush in the hand: its own colour all around, and a wash of it behind. */
.brush.selected { border-color: var(--brush); box-shadow: inset 3px 0 0 var(--brush);
  background: color-mix(in srgb, var(--brush) 20%, var(--panel-raised)); font-weight: 600; }
.brush.selected .strokes { color: var(--text); font-weight: 400; }
/* Room for the longest of the lines, so that the controls below stay where they are. */
.line { min-height: 64px; margin: 6px 0 4px; line-height: 16px; white-space: normal; user-select: text;
  -webkit-user-select: text; }
.mirrors { display: flex; gap: 4px; }
.mirrors .btn { min-width: 30px; font-weight: 600; }
.steps { display: flex; align-items: center; gap: 5px; margin-top: 6px; }
.gap { flex: 1; }
</style>
