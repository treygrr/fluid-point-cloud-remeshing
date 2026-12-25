// A helper that bakes rows of the texture: it is sent the scene once, and then rows, one stretch after another.
import { Tracer, type BakeScene, type Strip } from '../engine/bake/trace'

export type ToHelper = { scene: BakeScene } | { rows: [number, number] }

let tracer: Tracer | null = null
self.onmessage = (event: MessageEvent<ToHelper>) => {
  const message = event.data
  if ('scene' in message) { tracer = new Tracer(message.scene); return }
  if (!tracer) return
  const strip = tracer.rows(message.rows[0], message.rows[1])
  self.postMessage(strip, { transfer: Object.values(strip).filter(part => ArrayBuffer.isView(part)).map(part => (part as Strip['chart']).buffer as ArrayBuffer) })
}
