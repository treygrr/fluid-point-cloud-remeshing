// The pointer as a brush: turns presses and drags on the viewport into brush strokes on the fluid.
//
// A stroke starts with the left button on a sphere while a brush is chosen. Next to the fluid, with Alt held, and
// with the other buttons, the pointer moves the camera as it always does. Shift takes the other brush for a stroke.
import type { BrushEvent, BrushTool, Vec3 } from '../../engine/types'
import type { AppStore, BrushStore } from '../store'
import type { Pick } from './picking'
import type { Viewport } from './Viewport'

interface Stroke {
  tool: BrushTool
  start: Vec3                // where it began: the depth at which the moves of the pointer are measured
  point: Vec3; normal: Vec3  // where the brush is now
  radius: number
  x: number; y: number       // the pointer at the last move
}

/** Returns what takes the brush off again. */
export function attachBrush(host: HTMLElement, viewport: Viewport, app: AppStore, brush: BrushStore): () => void {
  let stroke: Stroke | null = null
  let first: BrushEvent | null = null     // the begin of the stroke, not sent yet
  let delta: Vec3 = [0, 0, 0]             // of Move: how far the brush went since the last event sent
  let moved = false                       // there is a drag to send
  let ended = false
  let sending = false
  let pointer = -1

  const active = (): boolean => brush.tool !== 'orbit' && app.canBrush
  const toolFor = (shift: boolean): BrushTool => ((brush.tool === 'move') !== shift ? 'move' : 'relax')
  const radiusAt = (pick: Pick): number => brush.size * viewport.pixelSize(pick.point)

  const event = (phase: BrushEvent['phase'], s: Stroke, by: Vec3 = [0, 0, 0]): BrushEvent => ({
    phase, tool: s.tool, point: s.point, normal: s.normal, delta: by, radius: s.radius, strength: brush.strength,
  })

  /** Sends what there is to send, one event at a time: the moves of the pointer that come in the meantime are
   *  added up and go as one. */
  async function flush(): Promise<void> {
    if (sending) return
    sending = true
    try {
      while (stroke) {
        if (first) {
          const begin = first
          first = null
          await app.brush(begin)
        } else if (moved) {
          const by = delta
          delta = [0, 0, 0]
          moved = false
          await app.brush(event('drag', stroke, by))
        } else if (ended) {
          const last = stroke
          stroke = null
          ended = false
          await app.brush(event('end', last))
        } else break
      }
    } catch {
      stroke = null                       // the fluid is gone: a new run, or another model
      first = null
      ended = moved = false
    } finally {
      sending = false
    }
  }

  function hover(e: PointerEvent): void {
    const pick = active() ? viewport.pick(e.clientX, e.clientY) : null
    if (pick) viewport.setRing(pick.point, pick.normal, radiusAt(pick), toolFor(e.shiftKey) === 'relax')
    else viewport.setRing(null)
  }

  function down(e: PointerEvent): void {
    if (stroke || e.button !== 0 || e.altKey || !active()) return
    const pick = viewport.pick(e.clientX, e.clientY)
    if (!pick) return
    // Before the camera sees the press: this listener is asked first.
    viewport.orbit = false
    pointer = e.pointerId
    viewport.canvas.setPointerCapture(pointer)
    stroke = {
      tool: toolFor(e.shiftKey), start: pick.point, point: pick.point, normal: pick.normal, radius: radiusAt(pick),
      x: e.clientX, y: e.clientY,
    }
    delta = [0, 0, 0]
    moved = ended = false
    first = event('begin', stroke)
    viewport.setRing(stroke.point, stroke.normal, stroke.radius, stroke.tool === 'relax')
    void flush()
  }

  function move(e: PointerEvent): void {
    if (!stroke) { hover(e); return }
    if (e.pointerId !== pointer) return
    const by = viewport.shift(e.clientX - stroke.x, e.clientY - stroke.y, stroke.start)
    stroke.x = e.clientX; stroke.y = e.clientY
    delta = [delta[0] + by[0], delta[1] + by[1], delta[2] + by[2]]
    const pick = viewport.pick(e.clientX, e.clientY)
    if (pick) { stroke.point = pick.point; stroke.normal = pick.normal }
    if (stroke.tool === 'move' || pick) moved = true
    if (pick) viewport.setRing(pick.point, pick.normal, stroke.radius, stroke.tool === 'relax')
    void flush()
  }

  function up(e: PointerEvent): void {
    if (!stroke || e.pointerId !== pointer) return
    ended = true
    viewport.orbit = true
    if (viewport.canvas.hasPointerCapture(pointer)) viewport.canvas.releasePointerCapture(pointer)
    void flush()
  }

  const leave = (): void => { if (!stroke) viewport.setRing(null) }

  host.addEventListener('pointerdown', down, { capture: true })
  host.addEventListener('pointermove', move)
  host.addEventListener('pointerup', up)
  host.addEventListener('pointercancel', up)
  host.addEventListener('pointerleave', leave)
  return () => {
    host.removeEventListener('pointerdown', down, { capture: true })
    host.removeEventListener('pointermove', move)
    host.removeEventListener('pointerup', up)
    host.removeEventListener('pointercancel', up)
    host.removeEventListener('pointerleave', leave)
    viewport.orbit = true
    viewport.setRing(null)
  }
}
