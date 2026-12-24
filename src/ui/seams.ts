// The state of the seam tools (docs/DESIGN.md, section 1, item 15): the line in the hand, the loop that is being
// changed, and every line as the viewport draws it. The lines themselves are strokes of the app's store, so undo,
// clear and the mirrors are the same as for paint. The tools are in tools/seam.ts.
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import type { Ring, Stroke, Vec3 } from '../engine/types'
import { useAppStore } from './store'
import { activeTool } from './tools/registry'
import type { RingShape } from './tools/ring'
import { imagesOf, mirrorPoint } from './tools/symmetry'

export type LineToolId = 'seam' | 'loop' | 'flow'
export interface LineToolInfo { id: LineToolId; label: string; shortcut: string; colour: string; icon: string; line: string }

/** The one place that says what the seam tools are called, their keys and their colours. */
export const LINE_TOOLS: Record<LineToolId, LineToolInfo> = {
  seam: {
    id: 'seam', label: 'Seam', shortcut: 'e', colour: '#22d3ee', icon: 'M4 19c4-1 4-6 8-7s4-6 8-7M7 14l3 4M12 9l3 4',
    line: 'Draw a line: it snaps to the edges of the quads. A row of points locks onto it, and no quad crosses it. End where you began to close it. Hold Ctrl, Cmd or Alt and drag over a line to erase it.',
  },
  loop: {
    id: 'loop', label: 'Loop Seam', shortcut: 'l', colour: '#22d3ee',
    icon: 'M3 12c0-2.8 4-5 9-5s9 2.2 9 5-4 5-9 5-9-2.2-9-5zM12 5v4M12 15v4',
    line: 'Click a spot: a ring wraps around the model there. X and Y turn it. Drag a handle to reshape it, click on the ring to add a handle. Hold Ctrl, Cmd or Alt to take a handle or a ring away.',
  },
  flow: {
    id: 'flow', label: 'Flow', shortcut: 'w', colour: '#a3e635', icon: 'M3 8c4-4 7 4 11 0 2-2 4-2 7-1M3 16c4-4 7 4 11 0 2-2 4-2 7-1',
    line: 'Draw a curve: the rows of quads bend to run along it, and go back to normal further out. Hold Ctrl, Cmd or Alt and drag over a curve to erase it.',
  },
}
export const lineToolOf = (id: string): LineToolInfo | null =>
  Object.values(LINE_TOOLS).find(tool => tool.id === id) ?? null
/** The tool that made a line. */
export const lineIdOf = (stroke: Stroke): LineToolId | null =>
  stroke.kind === 'flow' ? 'flow' : stroke.kind !== 'seam' ? null : stroke.ring ? 'loop' : 'seam'

/** How far a flow reaches, percent of the size of the model. */
export const FLOW_REACH = { min: 1, max: 40, initial: 10, step: 0.5 }

/** A line as it is drawn. `closed` lines come back to their first point. */
export interface LineShown {
  points: readonly number[]
  closed: boolean
  colour: string
  look: 'plain' | 'hand' | 'image' | 'preview'
}
/** What makes a ring on the model that is loaded: the viewport, once it is there. */
export type Shaper = (ring: Ring) => RingShape | null

export const useSeamStore = defineStore('seams', () => {
  const app = useAppStore()
  const tool = computed(() => lineToolOf(activeTool.value.id))
  const reach = ref(FLOW_REACH.initial)
  function setReach(value: number): void {
    if (Number.isFinite(value)) reach.value = Math.min(FLOW_REACH.max, Math.max(FLOW_REACH.min, value))
  }

  /** The line that is being drawn, or the loop under the pointer before the click. */
  const hand = shallowRef<Stroke | null>(null)
  const preview = shallowRef<Stroke | null>(null)
  /** A loop while a handle or the angle is dragged: drawn in place of the one with its name, and part of no run. */
  const draft = shallowRef<Stroke | null>(null)
  /** The names of the lines that the eraser has touched: gone from view, and from the list on release. */
  const erased = shallowRef<ReadonlySet<string>>(new Set())
  const selectedId = ref<string | null>(null)
  const shaper = shallowRef<Shaper | null>(null)
  /** The turn of the next loop: 0 runs across the view, along the quads there; 90 the other way. */
  const nextTurn = ref(0)

  const lines = computed(() => app.strokes.filter(stroke => lineIdOf(stroke) !== null))
  const counts = computed(() => {
    const out: Record<LineToolId, number> = { seam: 0, loop: 0, flow: 0 }
    for (const line of lines.value) out[lineIdOf(line)!]++
    return out
  })
  /** The loop that is being changed. */
  const selected = computed<(Stroke & { ring: Ring }) | null>(() => {
    const stroke = lines.value.find(line => line.id === selectedId.value)
    if (!stroke?.ring) return null
    return (draft.value?.id === stroke.id ? draft.value : stroke) as Stroke & { ring: Ring }
  })
  const turn = computed(() => selected.value?.ring.turn ?? nextTurn.value)
  /** The places of the handles of that loop. */
  const handles = computed<Vec3[]>(() => {
    const loop = selected.value
    return loop && tool.value?.id === 'loop' ? shaper.value?.(loop.ring)?.handles ?? [] : []
  })

  /** Every line as it is drawn, with its images in the mirrors. */
  const shown = computed<LineShown[]>(() => {
    const out: LineShown[] = []
    const put = (stroke: Stroke, look: LineShown['look']): void => {
      if (stroke.points.length < 6) return
      const colour = LINE_TOOLS[lineIdOf(stroke) ?? 'seam'].colour, closed = !!stroke.closed
      imagesOf(stroke.mirror).forEach((signs, image) => {
        const points: number[] = []
        for (let k = 0; k < stroke.points.length; k += 3) {
          points.push(...mirrorPoint([stroke.points[k], stroke.points[k + 1], stroke.points[k + 2]], signs, stroke.mirror))
        }
        out.push({ points, closed, colour, look: image === 0 || look === 'preview' ? look : 'image' })
      })
    }
    for (const line of lines.value) {
      if (erased.value.has(line.id)) continue
      const chosen = tool.value?.id === 'loop' && line.id === selectedId.value
      put(draft.value?.id === line.id ? draft.value : line, chosen ? 'hand' : 'plain')
    }
    if (hand.value) put(hand.value, 'hand')
    if (preview.value) put(preview.value, 'preview')
    return out
  })

  function replace(stroke: Stroke): void {
    app.setStrokes(app.strokes.map(line => (line.id === stroke.id ? stroke : line)))
  }
  function remove(ids: ReadonlySet<string>): void {
    const next = app.strokes.filter(line => !ids.has(line.id))
    if (next.length < app.strokes.length) app.setStrokes(next)
  }
  /** Takes away the lines of one tool. */
  function clear(id: LineToolId): void {
    remove(new Set(lines.value.filter(line => lineIdOf(line) === id).map(line => line.id)))
  }

  /** A loop with another ring; null when the model is not cut there. */
  function shaped(stroke: Stroke, ring: Ring): Stroke | null {
    const shape = shaper.value?.(ring)
    return shape ? { ...stroke, ring, closed: shape.closed, points: shape.points.flat() } : null
  }
  /** Changes the selected loop as it is seen; commit() makes it one step of undo and part of the run. */
  function change(ring: Partial<Ring>): void {
    const loop = selected.value, next = loop && shaped(loop, { ...loop.ring, ...ring })
    if (next) draft.value = next
  }
  function commit(): void {
    const next = draft.value
    draft.value = null
    if (next && lines.value.some(line => line.id === next.id)) replace(next)
  }
  function drop(): void {
    hand.value = preview.value = draft.value = null
    if (erased.value.size) erased.value = new Set()
  }

  // An angle that is dragged is shown at once and run when it rests.
  let rest: ReturnType<typeof setTimeout> | undefined
  function setTurn(degrees: number, atOnce = true): void {
    if (!Number.isFinite(degrees)) return
    nextTurn.value = degrees
    if (!selected.value) return
    change({ turn: degrees })
    clearTimeout(rest)
    if (atOnce) commit()
    else rest = setTimeout(commit, 250)
  }
  watch(selectedId, (_, before) => {
    if (draft.value && draft.value.id === before) { clearTimeout(rest); commit() }
  }, { flush: 'sync' })
  // The lines of a model that is left go with it.
  watch(() => app.source, () => { clearTimeout(rest); drop(); selectedId.value = null }, { flush: 'sync' })

  return {
    tool, reach, setReach, hand, preview, draft, erased, selectedId, selected, shaper, nextTurn, turn, lines, counts, handles,
    shown, remove, clear, shaped, change, commit, drop, setTurn,
  }
})
export type SeamStore = ReturnType<typeof useSeamStore>
