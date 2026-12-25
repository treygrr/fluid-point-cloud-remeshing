// The pointer as a brush: turns presses and drags on the viewport into brush strokes on the fluid.
//
// A stroke starts with the left button on a sphere while a brush is chosen. Next to the fluid, with Alt held, and
// with the other buttons, the pointer moves the camera as it always does. Shift takes the other brush for a stroke.
//
// One finger, or a pen, is a brush in the same way. Two always move the camera: so the first is kept back until it is
// clear that it stays alone, and given to the camera when a second one comes.
import type { BrushEvent, BrushTool, Vec3 } from '../../engine/types'
import type { AppStore, BrushStore } from '../store'
import type { Pick } from './picking'
import type { Viewport } from './Viewport'

/** A finger paints once it has gone this many pixels of the window, and has been down for this many ms. */
const SLOP = 6, ALONE = 80
/** A stroke that a second finger ends this soon, in ms, was the beginning of a pinch: it is taken back. */
const YOUNG = 350

interface Stroke {
  tool: BrushTool
  start: Vec3                // where it began: the depth at which the moves of the pointer are measured
  point: Vec3; normal: Vec3  // where the brush is now
  radius: number
  x: number; y: number       // the pointer at the last move
  since: number              // when the pointer came down
}

/** Gives the camera a finger that was kept from it, from where it is now. It has no button, so nothing else takes it. */
export function toCamera(canvas: HTMLElement, { pointerId, clientX, clientY }: { pointerId: number; clientX: number; clientY: number }): void {
  canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId, clientX, clientY, pointerType: 'touch', button: -1, bubbles: true }))
}

/** Returns what takes the brush off again. */
export function attachBrush(host: HTMLElement, viewport: Viewport, app: AppStore, brush: BrushStore): () => void {
  let stroke: Stroke | null = null
  let first: BrushEvent | null = null     // the begin of the stroke, not sent yet
  let delta: Vec3 = [0, 0, 0]             // of Move: how far the brush went since the last event sent
  let moved = false                       // there is a drag to send
  let ended = false
  let back = false                        // the stroke is taken back when it is over
  let sending = false
  let pointer = -1
  const fingers = new Set<number>()       // that are down on the view, pens too
  let kept: { down: PointerEvent; now: PointerEvent; pick: Pick } | null = null     // the first of them, until it paints

  const active = (): boolean => brush.tool !== 'orbit' && app.canBrush
  const toolFor = (shift: boolean): BrushTool => ((brush.tool === 'move') !== shift ? 'move' : 'relax')
  const radiusAt = (pick: Pick): number => brush.size * viewport.pixelSize(pick.point)
  const ringAt = (e: PointerEvent, pick: Pick): void => viewport.setRing(pick.point, pick.normal, radiusAt(pick), toolFor(e.shiftKey) === 'relax')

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
          const taken = back
          ended = back = false
          await app.brush(event('end', last))
          if (taken) app.undo()
        } else break
      }
    } catch {
      stroke = null                       // the fluid is gone: a new run, or another model
      first = null
      ended = moved = false
      viewport.orbit = true
    } finally {
      sending = false
    }
  }

  function hover(e: PointerEvent): void {
    if (e.pointerType === 'touch' || (e.pointerType === 'pen' && e.buttons !== 0)) return
    const pick = active() ? viewport.pick(e.clientX, e.clientY) : null
    if (pick) ringAt(e, pick)
    else viewport.setRing(null)
  }

  function begin(e: PointerEvent, pick: Pick): void {
    // Before the camera sees the press: this listener is asked first.
    viewport.orbit = false
    pointer = e.pointerId
    stroke = {
      tool: toolFor(e.shiftKey), start: pick.point, point: pick.point, normal: pick.normal, radius: radiusAt(pick),
      x: e.clientX, y: e.clientY, since: e.timeStamp,
    }
    delta = [0, 0, 0]
    moved = ended = back = false
    first = event('begin', stroke)
    ringAt(e, pick)
    void flush()
  }

  /** The stroke is over: what of it is not sent yet still goes. */
  function finish(): void {
    ended = true
    viewport.orbit = true
    void flush()
  }

  function down(e: PointerEvent): void {
    const touch = e.pointerType !== 'mouse'
    if (touch) {
      if (e.isPrimary) fingers.clear()
      fingers.add(e.pointerId)
      if (fingers.size > 1) { together(e); return }
    }
    if (stroke || e.button !== 0 || e.altKey || !active()) return
    const pick = viewport.pick(e.clientX, e.clientY)
    if (!pick) return
    viewport.canvas.setPointerCapture(e.pointerId)
    if (!touch) { begin(e, pick); return }
    e.stopPropagation()
    kept = { down: e, now: e, pick }
    ringAt(e, pick)
  }

  /** A second finger came: the first goes to the camera with it, whether it has begun to paint or not. */
  function together(e: PointerEvent): void {
    const one = kept
    kept = null
    if (one) toCamera(viewport.canvas, one.now)
    else if (stroke && pointer >= 0) {
      const { x, y, since } = stroke, pointerId = pointer
      back = e.timeStamp - since < YOUNG
      pointer = -1
      finish()
      toCamera(viewport.canvas, { pointerId, clientX: x, clientY: y })
    }
    viewport.setRing(null)
  }

  function move(e: PointerEvent): void {
    if (kept && e.pointerId === kept.down.pointerId) {
      kept.now = e
      const { down: start, pick } = kept
      if (e.timeStamp - start.timeStamp < ALONE || Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < SLOP) return
      kept = null
      begin(start, pick)
    }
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
    fingers.delete(e.pointerId)
    const one = kept
    if (one && e.pointerId === one.down.pointerId) {
      kept = null
      const still = Math.hypot(e.clientX - one.down.clientX, e.clientY - one.down.clientY) < SLOP
      // A quick stroke, or a tap: that relaxes what is under it, and moves nothing.
      if (e.type === 'pointerup' && active() && !(still && toolFor(e.shiftKey) === 'move')) {
        begin(one.down, one.pick)
        if (!still) move(e)
      } else viewport.setRing(null)
    }
    if (!stroke || e.pointerId !== pointer) return
    if (viewport.canvas.hasPointerCapture(pointer)) viewport.canvas.releasePointerCapture(pointer)
    finish()
    if (e.pointerType === 'mouse') return
    pointer = -1
    viewport.setRing(null)                                      // nothing hovers there now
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
