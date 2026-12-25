// Dragging the points of the loops of a face: a press on a point takes it, and it goes over the model with the pointer.
import type { AppStore } from '../store'
import type { Viewport } from './Viewport'

const REACH = 14                 // pixels of the window

/** Returns what takes it off again. */
export function attachLoops(host: HTMLElement, viewport: Viewport, app: AppStore, active: () => boolean): () => void {
  let held: { name: string; at: number } | null = null, pointer = -1, frame = 0, last: PointerEvent | null = null

  function down(e: PointerEvent): void {
    if (held || e.button !== 0 || e.altKey || !active()) return
    const place = viewport.pickModel(e.clientX, e.clientY)
    held = place && viewport.loops.near(place, REACH * viewport.pixelSize(place))
    if (!held) return
    // Before the camera sees the press: this listener is asked first.
    viewport.orbit = false
    pointer = e.pointerId
    viewport.canvas.setPointerCapture(pointer)
  }
  function follow(): void {
    frame = 0
    const place = held && last ? viewport.pickModel(last.clientX, last.clientY) : null
    if (held && place) app.moveLoopPoint(held.name, held.at, place)
  }
  function move(e: PointerEvent): void {
    if (!held || e.pointerId !== pointer) return
    last = e
    frame ||= requestAnimationFrame(follow)
  }
  function up(e: PointerEvent): void {
    if (!held || e.pointerId !== pointer) return
    held = last = null
    viewport.orbit = true
    if (viewport.canvas.hasPointerCapture(pointer)) viewport.canvas.releasePointerCapture(pointer)
  }

  host.addEventListener('pointerdown', down, { capture: true })
  host.addEventListener('pointermove', move)
  host.addEventListener('pointerup', up)
  host.addEventListener('pointercancel', up)
  return () => {
    cancelAnimationFrame(frame)
    host.removeEventListener('pointerdown', down, { capture: true })
    host.removeEventListener('pointermove', move)
    host.removeEventListener('pointerup', up)
    host.removeEventListener('pointercancel', up)
  }
}
