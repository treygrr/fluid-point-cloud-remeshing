<script setup lang="ts">
// The point edit: one point of the cloud is selected, by a click on its square, and its values for the three brushes
// are shown and set (docs/DESIGN.md, section 1, item 12). A slider shows what it would give while it is dragged, and
// sets it when it is let go.
import { computed, reactive, watch } from 'vue'
import type { PointKind } from '../store'
import { count } from '../format'
import { useAppStore } from '../store'
import { BRUSHES as TOOLS } from '../tools/brush'
import { POINT_TOOL, pointTool } from '../tools/point'
import { activateTool } from '../tools/registry'
import { POINT_LINES } from './brushes'

const store = useAppStore()

type Field = 'density' | 'magnetism' | 'firmness' | 'angle'
interface Row { field: Field; kind: PointKind; label: string; min: number; max: number; unit: string }
const ROWS: readonly Row[] = [
  { field: 'density', kind: 'density', label: 'Density', min: -100, max: 100, unit: '%' },
  { field: 'magnetism', kind: 'magnetism', label: TOOLS.magnetism.label, min: -100, max: 100, unit: '%' },
  { field: 'firmness', kind: 'direction', label: TOOLS.direction.label, min: 0, max: 100, unit: '%' },
  { field: 'angle', kind: 'direction', label: 'Angle', min: 0, max: 90, unit: '°' },
]

/** What the engine says the point has, in the units of the panel: percent, and degrees. */
const read = computed<Record<Field, number>>(() => {
  const values = store.pointValues
  const percent = (x: number): number => Math.round(x * 1000) / 10
  return {
    density: values ? percent(values.density) : 0, magnetism: values ? percent(values.magnetism) : 0,
    firmness: values ? percent(values.firmness) : 0, angle: Math.round(store.pointAngle * 10) / 10,
  }
})
/** What the controls show: what the point has, or what a slider that is being dragged says. */
const shown = reactive<Record<Field, number>>({ density: 0, magnetism: 0, firmness: 0, angle: 0 })
const text = reactive<Record<Field, string>>({ density: '0', magnetism: '0', firmness: '0', angle: '0' })
let dragged: Field | null = null
/** What was typed and set last, until the engine has read it back: Enter and the change that follows it in the
 *  browser are one entry, and set one step. */
let typed: { field: Field; value: number; vertex: number } | null = null
function showRead(): void {
  typed = null
  for (const row of ROWS) {
    if (row.field === dragged) continue
    shown[row.field] = read.value[row.field]
    text[row.field] = String(shown[row.field])
  }
}
watch([read, () => store.point], showRead, { immediate: true })

const on = computed(() => store.pointMode)
const isSet = (kind: PointKind): boolean => store.pointValues?.set[kind] ?? false
const line = computed(() => !on.value ? POINT_LINES.off : store.point ? POINT_LINES[store.pointKind]
  : store.snapshot ? POINT_LINES.none : POINT_LINES.noCloud)

/** The value of a field as the store takes it. Turning the angle of a point that has no direction gives it one
 *  that holds fully. */
function valuesFor(field: Field): { kind: PointKind; amount: number; angle: number } {
  if (field === 'density' || field === 'magnetism') return { kind: field, amount: shown[field] / 100, angle: 0 }
  if (field === 'angle' && shown.firmness === 0) { shown.firmness = 100; text.firmness = '100' }
  return { kind: 'direction', amount: shown.firmness / 100, angle: shown.angle }
}
function limited(row: Row, value: number): number {
  return Math.min(row.max, Math.max(row.min, Math.round(value * 10) / 10))
}
function onSlide(row: Row, event: Event): void {
  dragged = row.field
  shown[row.field] = limited(row, Number((event.target as HTMLInputElement).value))
  text[row.field] = String(shown[row.field])
  const { kind, amount, angle } = valuesFor(row.field)
  store.draftPoint(kind, amount, angle)
}
function commit(row: Row): void {
  dragged = null
  const { kind, amount, angle } = valuesFor(row.field)
  store.setPoint(kind, amount, angle)
}
function onType(row: Row): void {
  const value = Number(text[row.field].trim().replace(',', '.'))
  if (text[row.field].trim() === '' || !Number.isFinite(value)) { showRead(); return }
  const next = limited(row, value), vertex = store.point?.vertex ?? -1
  const again = typed !== null && typed.field === row.field && typed.value === next && typed.vertex === vertex
  if (next === shown[row.field] && (isSet(row.kind) || again)) { text[row.field] = String(next); return }
  shown[row.field] = next
  text[row.field] = String(next)
  commit(row)
  typed = { field: row.field, value: next, vertex }
}
/** Enter sets what was typed and leaves the field: the keys are those of the model again, Ctrl+Z among them. */
function onEnter(row: Row, event: Event): void {
  onType(row)
  ;(event.target as HTMLInputElement).blur()
}
function reset(kind: PointKind): void {
  dragged = null
  store.resetPoint(kind)
}

const starts = computed(() => store.pointStarts)
</script>

<template>
  <details class="group" open data-role="point">
    <summary>Point Edit</summary>
    <button
      class="tool" :class="{ selected: on }" :aria-pressed="on" data-point="tool"
      :title="`${pointTool.label} Edit (${pointTool.shortcut.toUpperCase()}). Click again, or Esc, to put it down.`"
      @click="activateTool(on ? 'orbit' : POINT_TOOL)"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="pointTool.icon" /></svg>
      <span class="name">Select a Point</span>
      <kbd>{{ pointTool.shortcut.toUpperCase() }}</kbd>
    </button>

    <template v-if="on && store.point">
      <p class="which" data-point="vertex">
        <b v-if="starts !== false" data-point="starts" class="starts yes">Point</b>
        <b v-else data-point="starts" class="starts">No point</b>
        <span class="num">starts on vertex {{ count(store.point.vertex + 1) }}{{ starts === false ? ' in this run' : '' }}</span>
        <span class="dim">{{ store.point.filled ? 'filled into a long gap' : 'of the model' }}</span>
        <span v-if="store.pointMirrored.length" class="dim" data-point="mirrored">
          + {{ store.pointMirrored.length === 1 ? 'its mirror image' : `${store.pointMirrored.length} mirror images` }}
        </span>
      </p>
      <div v-for="row in ROWS" :key="row.field" class="value" :class="{ shown: store.pointKind === row.kind }">
        <button
          v-if="row.field !== 'angle'" class="name" :style="{ '--brush': TOOLS[row.kind].colour }"
          :aria-pressed="store.pointKind === row.kind" :data-point-show="row.kind"
          :title="`Shows ${row.label} on the model`" @click="store.showPointKind(row.kind)"
        ><i class="swatch" />{{ row.label }}</button>
        <span v-else class="name sub">{{ row.label }}</span>
        <input
          type="range" :min="row.min" :max="row.max" step="1" :value="shown[row.field]" :aria-label="row.label"
          :data-point-slider="row.field" tabindex="-1" @input="onSlide(row, $event)" @change="commit(row)"
        >
        <span class="field box">
          <input
            v-model="text[row.field]" class="num" type="text" inputmode="decimal" :aria-label="row.label"
            :data-point-value="row.field" @change="onType(row)" @keydown.enter="onEnter(row, $event)"
          >
          <span class="dim">{{ row.unit }}</span>
        </span>
        <button
          v-if="row.field !== 'angle'" class="btn small" :disabled="!isSet(row.kind)" :data-point-reset="row.kind"
          title="Lets go of what is set on this point: it has what is painted there again" @click="reset(row.kind)"
        >Reset</button>
        <span v-else />
        <i v-if="row.field !== 'angle'" class="pin" :class="{ set: isSet(row.kind) }" :data-point-set="row.kind" :title="isSet(row.kind) ? 'Set on this point' : 'As painted'" />
      </div>
    </template>
    <p class="line" :class="{ dim: !on }" data-role="point-line">{{ line }}</p>
  </details>
</template>

<style scoped>
.tool { display: grid; grid-template-columns: 16px minmax(0, 1fr) 18px; align-items: center; gap: 7px; width: 100%;
  height: 26px; padding: 0 7px; text-align: left; background: var(--panel-raised); border: 1px solid var(--line);
  border-radius: 4px; cursor: pointer; }
.tool:hover { background: #384050; }
.tool svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round;
  stroke-linejoin: round; }
.tool.selected { border-color: #ffd84a; box-shadow: inset 3px 0 0 #ffd84a;
  background: color-mix(in srgb, #ffd84a 16%, var(--panel-raised)); font-weight: 600; }
kbd { font: inherit; font-size: 10px; font-weight: 400; text-align: center; color: var(--text-dim);
  border: 1px solid var(--line); border-radius: 3px; }
.which { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; margin: 7px 0 3px; user-select: text;
  -webkit-user-select: text; }
.starts { color: var(--text-dim); }
.starts.yes { color: var(--good); }
.value { position: relative; display: grid; grid-template-columns: 92px minmax(0, 1fr) 62px 48px; align-items: center;
  gap: 6px; min-height: 26px; }
.name { display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 5px; overflow: hidden;
  white-space: nowrap; text-align: left; background: none; border: 1px solid transparent; border-radius: 4px; }
button.name { cursor: pointer; }
button.name:hover { background: var(--panel-raised); }
.value.shown button.name { border-color: var(--brush); background: color-mix(in srgb, var(--brush) 16%, transparent); }
.name.sub { padding-left: 23px; color: var(--text-dim); }
.swatch { flex: none; width: 10px; height: 10px; background: var(--brush); border-radius: 3px; }
.box { display: flex; align-items: center; gap: 3px; }
.box:focus-within { border-color: var(--accent); }
.box input { flex: 1; width: 0; min-width: 0; padding: 0; background: none; border: 0; outline: 0; text-align: right; }
.box span { font-size: 11px; }
/* A small light at the left of a value that is set on the point itself. */
.pin { position: absolute; left: -7px; top: 10px; width: 5px; height: 5px; border-radius: 50%; }
.pin.set { background: #ffd84a; }
.line { min-height: 48px; margin: 6px 0 0; line-height: 16px; white-space: normal; user-select: text;
  -webkit-user-select: text; }
</style>
