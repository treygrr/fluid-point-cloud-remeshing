// Bakes with several workers at once. Where the page may share memory between them, all read the one model; else each
// gets a copy, and there are only as many as their copies leave room for.
import type { Farm } from '../engine/bake/bake'
import type { BakeScene, Strip } from '../engine/bake/trace'
import type { ToHelper } from './bake.worker'

const MOST = 10, MOST_COPIES = 1.2e9

type Numbers = Float32Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array | Uint8ClampedArray

/** The same data with every array in shared memory. */
function shared<T>(value: T): T {
  if (ArrayBuffer.isView(value)) {
    const from = value as unknown as Numbers, kind = from.constructor as new (buffer: SharedArrayBuffer) => Numbers
    const to = new kind(new SharedArrayBuffer(from.byteLength))
    to.set(from)
    return to as unknown as T
  }
  if (Array.isArray(value)) return value.map(shared) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, shared(part)])) as T
  return value
}

function bytesOf(value: unknown): number {
  if (ArrayBuffer.isView(value)) return value.byteLength
  return value && typeof value === 'object' ? Object.values(value).reduce((n: number, part) => n + bytesOf(part), 0) : 0
}

export class WorkerFarm implements Farm {
  async trace(scene: BakeScene, rows: [number, number][], done: (strip: Strip) => void, cancelled: () => boolean): Promise<void> {
    const cores = Math.max(1, (navigator.hardwareConcurrency || 4) - 2), share = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true
    const count = Math.min(rows.length, MOST, cores, share ? Infinity : Math.max(1, Math.floor(MOST_COPIES / Math.max(1, bytesOf(scene)))))
    const sent = share ? shared(scene) : scene, workers: Worker[] = []
    let next = 0
    try {
      await Promise.all(Array.from({ length: count }, () => new Promise<void>((resolve, reject) => {
        const worker = new Worker(new URL('./bake.worker.ts', import.meta.url), { type: 'module' })
        workers.push(worker)
        const more = (): void => {
          if (cancelled() || next >= rows.length) resolve()
          else worker.postMessage({ rows: rows[next++] } satisfies ToHelper)
        }
        worker.onerror = event => reject(new Error(`The bake stopped: ${event.message || 'a worker could not start'}`))
        worker.onmessage = (event: MessageEvent<Strip>) => { done(event.data); more() }
        worker.postMessage({ scene: sent } satisfies ToHelper)
        more()
      })))
    } finally {
      for (const worker of workers) worker.terminate()
    }
  }
}
