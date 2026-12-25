// Dragging a view: from its tab, or from its name on a pane, onto the viewport. Dropped on the middle of a pane it takes
// that place, and near a side it splits the pane there.
import { reactive, shallowRef } from 'vue'
import { useViewStore } from '../store'
import type { Box, ViewName, Zone } from './layout'

const FAR = 5                // pixels before a press is a drag
const EDGE = 0.27            // of a pane: how wide its sides are

export const stage = shallowRef<HTMLElement | null>(null)
export const drag = reactive<{ view: ViewName | null; x: number; y: number; over: { target: ViewName; zone: Zone; box: Box } | null }>({ view: null, x: 0, y: 0, over: null })

const PART: Record<Zone, (b: Box) => Box> = {
  middle: b => b,
  left: b => ({ ...b, w: b.w / 2 }), right: b => ({ ...b, x: b.x + b.w / 2, w: b.w / 2 }),
  top: b => ({ ...b, h: b.h / 2 }), bottom: b => ({ ...b, y: b.y + b.h / 2, h: b.h / 2 }),
}

/** Follows a press on the handle of a view. `click`: it was let go where it was pressed. */
export function startDrag(event: PointerEvent, view: ViewName, click?: () => void): void {
  if (event.button !== 0) return
  event.preventDefault()
  const store = useViewStore(), x0 = event.clientX, y0 = event.clientY
  let moved = false

  function aim(x: number, y: number): void {
    drag.over = null
    const room = stage.value?.getBoundingClientRect()
    if (!room || x < room.left || y < room.top || x >= room.right || y >= room.bottom) return
    const px = (x - room.left) / room.width, py = (y - room.top) / room.height
    const pane = store.panes.find(p => px >= p.x && py >= p.y && px < p.x + p.w && py < p.y + p.h)
    if (!pane || pane.view === view) return
    const u = (px - pane.x) / pane.w, v = (py - pane.y) / pane.h
    const sides: [number, Zone][] = [[u, 'left'], [1 - u, 'right'], [v, 'top'], [1 - v, 'bottom']]
    const [near, side] = sides.sort((a, b) => a[0] - b[0])[0], zone = near < EDGE ? side : 'middle'
    drag.over = { target: pane.view, zone, box: PART[zone](pane) }
  }
  function move(e: PointerEvent): void {
    if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < FAR) return
    moved = true
    drag.view = view; drag.x = e.clientX; drag.y = e.clientY
    aim(e.clientX, e.clientY)
  }
  function end(drop: boolean): void {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', key, { capture: true })
    if (drop && drag.over) store.dock(view, drag.over.target, drag.over.zone)
    drag.view = drag.over = null
  }
  const up = (): void => { if (!moved) click?.(); end(moved) }
  const cancel = (): void => end(false)
  const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopImmediatePropagation(); end(false) } }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', key, { capture: true })
}
