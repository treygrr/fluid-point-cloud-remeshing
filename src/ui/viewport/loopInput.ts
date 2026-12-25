// The pointer on the loops of a face. A press on one of their points takes it, and it goes over the model with the pointer.
// While a part is to be placed, a press on the model lays a ring there instead: as large as usual, or as far as the
// pointer is drawn out. Next to the model, with Alt held, and with two fingers, the pointer moves the camera.
import { watch } from 'vue'
import type { Vec3 } from '../../engine/types'
import type { FaceLoop } from '../face/outlines'
import { startRing } from '../face/ring'
import type { Ring } from '../face/ring'
import type { AppStore } from '../store'
import { toCamera } from './brushInput'
import { meanSide } from './spheres'
import type { Viewport } from './Viewport'

const REACH = { mouse: 14, finger: 24 }, DRAWN = 6      // pixels of the window

/** Returns what takes it off again. */
export function attachLoops(host: HTMLElement, viewport: Viewport, app: AppStore, active: () => boolean): () => void {
  let held: { name: string; at: number; moved: boolean } | null = null, pointer = -1, frame = 0, last: PointerEvent | null = null
  let ring: { on: Ring; place: Vec3; x: number; y: number; drawn: boolean; laid: FaceLoop[] } | null = null

  function down(e: PointerEvent): void {
    if ((held || ring) && e.pointerId !== pointer) handOver()
    if (held || ring || !e.isPrimary || e.button !== 0 || e.altKey || !(app.placing ? app.status === 'done' : active())) return
    const place = viewport.pickModel(e.clientX, e.clientY)
    if (!place) return
    if (app.placing) startLaying(e, place)
    else {
      const mouse = e.pointerType === 'mouse', near = viewport.loops.near(place, (mouse ? REACH.mouse : REACH.finger) * viewport.pixelSize(place), !mouse)
      held = near && { ...near, moved: false }
    }
    if (!held && !ring) return
    // Before the camera sees the press: this listener is asked first.
    viewport.orbit = false
    last = e
    pointer = e.pointerId
    viewport.canvas.setPointerCapture(pointer)
  }
  function startLaying(e: PointerEvent, place: Vec3): void {
    const { camera, canvas } = viewport, { sourceMesh: mesh, source: info, mirror, loops, fluid } = app
    if (!app.placing || !mesh || !info) return
    const m = camera.matrixWorld.elements, view = viewport.pixelSize(place) * Math.min(canvas.clientWidth, canvas.clientHeight)
    const on = startRing(app.placing, { place, eye: camera.position.toArray(), up: [m[4], m[5], m[6]], view }, { mesh, info, mirror, loops, side: fluid ? meanSide(fluid.sizes) : 0 })
    if (!on) return
    ring = { on, place, x: e.clientX, y: e.clientY, drawn: false, laid: on.loops(on.usual) }
    show(ring.laid)
  }
  /** Shows loops that are not laid yet, in the place of those that they will replace. */
  function show(laid: readonly FaceLoop[]): void {
    viewport.setLoops([...app.loopsUsed.filter(l => !laid.some(n => n.name === l.name)), ...laid], true)
  }

  function follow(): void {
    frame = 0
    if (!last) return
    if (ring) {
      const dx = last.clientX - ring.x, dy = last.clientY - ring.y
      if (!ring.drawn && Math.hypot(dx, dy) < DRAWN) return
      ring.drawn = true
      ring.laid = ring.on.loops(ring.on.sizeAt(viewport.shift(dx, dy, ring.place)))
      show(ring.laid)
      return
    }
    const place = held && viewport.pickModel(last.clientX, last.clientY)
    if (!held || !place) return
    const { name, at } = held
    if (!held.moved) app.noteLoops()
    held.moved = true
    app.moveLoopPoint(name, at, place)
  }
  function move(e: PointerEvent): void {
    if ((!held && !ring) || e.pointerId !== pointer) return
    last = e
    frame ||= requestAnimationFrame(follow)
  }
  function letGo(): void {
    cancelAnimationFrame(frame)
    frame = 0
    held = ring = last = null
    viewport.orbit = true
    if (viewport.canvas.hasPointerCapture(pointer)) viewport.canvas.releasePointerCapture(pointer)
  }
  function up(e: PointerEvent): void {
    if ((!held && !ring) || e.pointerId !== pointer) return
    if (frame) { cancelAnimationFrame(frame); follow() }
    const laid = ring?.laid
    if (laid && e.type === 'pointercancel') return drop()
    letGo()
    if (laid && laid.length > 0) app.layLoops(laid)
  }
  /** Lets go of a ring without laying it. */
  function drop(): void {
    letGo()
    viewport.setLoops(app.loopsUsed, active())
  }
  /** Two fingers move the camera: it gets the first one too, and what that one did is taken back. */
  function handOver(): void {
    const first = last!
    if (held?.moved) app.forgetDrag()
    drop()
    toCamera(viewport.canvas, first)
  }
  const stop = watch(() => app.placing, part => {
    viewport.canvas.style.cursor = part ? 'crosshair' : ''
    if (ring) drop()
  }, { immediate: true })

  host.addEventListener('pointerdown', down, { capture: true })
  host.addEventListener('pointermove', move)
  host.addEventListener('pointerup', up)
  host.addEventListener('pointercancel', up)
  return () => {
    stop()
    cancelAnimationFrame(frame)
    host.removeEventListener('pointerdown', down, { capture: true })
    host.removeEventListener('pointermove', move)
    host.removeEventListener('pointerup', up)
    host.removeEventListener('pointercancel', up)
  }
}
