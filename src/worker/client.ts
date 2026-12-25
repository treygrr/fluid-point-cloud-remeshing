// The page's side of the protocol: starts the worker, pairs replies with requests (docs/DESIGN.md, section 3).
import type { Baked, BakeSettings, Material, Picture } from '../engine/bake/types'
import type { BrushEvent, Brushed, Loop, Mirror, Params, Snapshot, SourceInfo, SourceInput, Stats } from '../engine/types'
import { buffersOf } from './protocol'
import type { FromWorker, ToWorker } from './protocol'

export type ProgressHandler = (stage: string, fraction: number) => void

export interface RunHandlers {
  onProgress?: ProgressHandler
  onSnapshot?: (pass: number, final: boolean, mesh: Snapshot, stats: Stats) => void
}

/** The part of Worker that the client uses. */
export interface WorkerPort {
  postMessage(message: ToWorker, transfer: Transferable[]): void
  terminate(): void
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

interface Pending {
  onMessage(message: FromWorker): boolean        // true when the request is answered
  reject(error: Error): void
}

/** A plain copy: what the page holds may be reactive, and that cannot be sent to a worker. */
const plainEvent = (event: BrushEvent): BrushEvent => ({ ...event, point: [...event.point], normal: [...event.normal], delta: [...event.delta] })

export class EngineClient {
  private readonly port: WorkerPort
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  private activeRun: { id: number; cancelled: boolean; supersede: () => void } | null = null

  constructor(port?: WorkerPort) {
    this.port = port ?? new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' })
    this.port.onmessage = event => {
      const message = event.data
      const request = this.pending.get(message.id)
      if (!request) return                         // an answer to a run that was superseded
      if (message.type === 'error') {
        this.pending.delete(message.id)
        request.reject(new Error(message.message))
      } else if (request.onMessage(message)) {
        this.pending.delete(message.id)
      }
    }
    this.port.onerror = event => {
      const error = new Error(`The engine stopped working: ${event.message || 'the worker could not start'}`)
      const requests = [...this.pending.values()]
      this.pending.clear()
      for (const request of requests) request.reject(error)
    }
  }

  /** Transfers the buffers of `input`: they are empty afterwards. Ends the run in flight. */
  loadSource(input: SourceInput, onProgress?: ProgressHandler): Promise<SourceInfo> {
    this.activeRun?.supersede()
    return this.request<SourceInfo>(
      id => ({ type: 'loadSource', id, input }),
      (message, resolve) => {
        if (message.type === 'progress') onProgress?.(message.stage, message.fraction)
        if (message.type !== 'sourceReady') return false
        resolve(message.info)
        return true
      },
      buffersOf(input),
    )
  }

  /** Makes the model the same on both sides of a plane, or as it was loaded (null). Ends the run in flight. */
  setSymmetry(mirror: Mirror | null, onProgress?: ProgressHandler): Promise<{ info: SourceInfo; shape: SourceInput }> {
    this.activeRun?.supersede()
    return this.request<{ info: SourceInfo; shape: SourceInput }>(
      id => ({ type: 'symmetry', id, mirror: mirror && { ...mirror } }),
      (message, resolve) => {
        if (message.type === 'progress') onProgress?.(message.stage, message.fraction)
        if (message.type !== 'symmetric') return false
        resolve({ info: message.info, shape: message.shape })
        return true
      },
    )
  }

  /** The lines that the squares go along from the next run on. */
  setLoops(loops: Loop[]): Promise<void> {
    return this.request<void>(id => ({ type: 'loops', id, loops }), (message, resolve) => {
      if (message.type !== 'looped') return false
      resolve()
      return true
    })
  }

  /** Resolves with the final stats, or with null when a later run or load took its place, or when it was cancelled
   *  before it had a result. After it is superseded, no handler is called any more. */
  run(params: Params, handlers: RunHandlers = {}): Promise<Stats | null> {
    this.activeRun?.supersede()
    const plainParams: Params = { ...params }          // a reactive proxy cannot be sent to a worker
    const id = this.nextId
    let superseded: (() => void) | undefined
    const result = this.request<Stats | null>(
      () => ({ type: 'run', id, params: plainParams }),
      (message, resolve) => {
        if (message.type === 'progress') handlers.onProgress?.(message.stage, message.fraction)
        if (message.type !== 'snapshot') return false
        handlers.onSnapshot?.(message.pass, message.final, message.mesh, message.stats)
        if (message.final) resolve(message.stats)
        return message.final
      },
      [],
      resolve => { superseded = () => resolve(null) },
    )
    const active = { id, cancelled: false, supersede: () => { this.pending.delete(id); superseded?.() } }
    this.activeRun = active
    return result
      .catch((error: Error) => {
        if (active.cancelled) return null          // cancelled before it had a result
        throw error
      })
      .finally(() => { if (this.activeRun === active) this.activeRun = null })
  }

  /** Asks the run in flight to stop. It still answers, with what it has. */
  cancel(): void {
    if (!this.activeRun) return
    this.activeRun.cancelled = true
    this.port.postMessage({ type: 'cancel', id: this.activeRun.id }, [])
  }

  exportObj(): Promise<string> {
    return this.request<string>(
      id => ({ type: 'exportObj', id }),
      (message, resolve) => {
        if (message.type !== 'obj') return false
        resolve(message.text)
        return true
      },
    )
  }

  /** What the model is painted with. Transfers the pixels of the pictures. */
  setPaint(materials: Material[], pictures: { at: number; picture: Picture }[]): Promise<void> {
    return this.request<void>(
      id => ({ type: 'paint', id, materials, pictures }),
      (message, resolve) => {
        if (message.type !== 'painted') return false
        resolve()
        return true
      },
      pictures.map(({ picture }) => picture.pixels.buffer as ArrayBuffer),
    )
  }

  /** Bakes what the original has onto the rebuilt mesh. */
  bake(settings: BakeSettings, onProgress?: ProgressHandler): Promise<Baked> {
    return this.request<Baked>(
      id => ({ type: 'bake', id, settings: { ...settings } }),
      (message, resolve) => {
        if (message.type === 'progress') onProgress?.(message.stage, message.fraction)
        if (message.type !== 'baked') return false
        resolve(message.baked)
        return true
      },
    )
  }

  /** The last bake as files, in one ZIP. */
  bakeFiles(): Promise<Uint8Array<ArrayBuffer>> {
    return this.request<Uint8Array<ArrayBuffer>>(
      id => ({ type: 'bakeFiles', id }),
      (message, resolve) => {
        if (message.type !== 'files') return false
        resolve(message.zip)
        return true
      },
    )
  }

  /** Rebuilds the model from the fluid of the last run that came to rest: the mesh of quads, and the stats with its
   *  figures. */
  rebuild(): Promise<{ mesh: Snapshot; stats: Stats }> {
    return this.request<{ mesh: Snapshot; stats: Stats }>(
      id => ({ type: 'rebuild', id }),
      (message, resolve) => {
        if (message.type !== 'rebuilt') return false
        resolve({ mesh: message.mesh, stats: message.stats })
        return true
      },
    )
  }

  /** One event of a brush stroke on the fluid at rest: resolves with the fluid after it. */
  brush(event: BrushEvent): Promise<Brushed> {
    return this.brushed(id => ({ type: 'brush', id, event: plainEvent(event) }))
  }

  /** Strokes that were made on another fluid of this model, once more on this one. */
  replay(events: readonly BrushEvent[]): Promise<Brushed> {
    return this.brushed(id => ({ type: 'replay', id, events: events.map(plainEvent) }))
  }

  /** Keeps the fluid at rest, with its strokes, while others are simulated. */
  setAside(): Promise<void> {
    return this.request<void>(id => ({ type: 'setAside', id }), (message, resolve) => {
      if (message.type !== 'kept') return false
      resolve()
      return true
    })
  }

  /** The last fluid that was set aside is the fluid again, or the first. */
  bringBack(first: boolean): Promise<Brushed & { stats: Stats }> {
    return this.request<Brushed & { stats: Stats }>(id => ({ type: 'bringBack', id, first }), (message, resolve) => {
      if (message.type !== 'broughtBack') return false
      resolve({ mesh: message.mesh, stats: message.stats, undo: message.undo, redo: message.redo })
      return true
    })
  }

  /** Takes the last stroke back (-1) or does it again (1). */
  history(step: -1 | 1): Promise<Brushed> {
    return this.brushed(id => ({ type: 'history', id, step }))
  }

  private brushed(build: (id: number) => ToWorker): Promise<Brushed> {
    return this.request<Brushed>(build, (message, resolve) => {
      if (message.type !== 'brushed') return false
      resolve({ mesh: message.mesh, undo: message.undo, redo: message.redo, connected: message.connected })
      return true
    })
  }

  dispose(): void {
    this.port.terminate()
    const requests = [...this.pending.values()]
    this.pending.clear()
    const error = new Error('The engine was shut down.')
    for (const request of requests) request.reject(error)
  }

  private request<T>(
    build: (id: number) => ToWorker,
    onMessage: (message: FromWorker, resolve: (value: T) => void) => boolean,
    transfer: Transferable[] = [],
    onStart?: (resolve: (value: T) => void) => void,
  ): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { onMessage: message => onMessage(message, resolve), reject })
      onStart?.(resolve)
      this.port.postMessage(build(id), transfer)
    })
  }
}
