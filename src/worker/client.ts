// The page's side of the protocol: starts the worker, pairs replies with requests (docs/DESIGN.md, section 3).
import type {
  Guides, PaintAt, PaintKind, PaintSurface, PaintValues, Params, RunOptions, Snapshot, SourceInfo, SourceInput, Stats,
  Stroke, Vec3, VertexSet,
} from '../engine/types'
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

/** A request for paint that waits for the one in flight, and everyone who waits for its answer. */
interface WaitingPaint {
  kind: PaintKind
  strokes: Stroke[]
  answer: Promise<PaintValues | null>
  resolve(values: PaintValues | null): void
  reject(error: Error): void
}

/** Plain copies: a reactive proxy cannot be sent to a worker. A field of a stroke that is itself an object or an
 *  array needs its own copy here. */
function plainStrokes(guides: Guides): Stroke[] {
  return guides.strokes.map(stroke => {
    const plain: Stroke = { ...stroke, points: Array.from(stroke.points) }
    if (stroke.mirror) plain.mirror = [stroke.mirror[0], stroke.mirror[1], stroke.mirror[2]]
    return plain
  })
}

export class EngineClient {
  private readonly port: WorkerPort
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  private activeRun: { id: number; cancelled: boolean; supersede: () => void } | null = null
  private paintInFlight = false
  private paintWaiting: WaitingPaint | null = null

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
      this.paintWaiting?.reject(error)
      this.paintWaiting = null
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
      [input.positions.buffer, input.indices.buffer],
    )
  }

  /** Resolves with the final stats, or with null when a later run or load took its place, or when it was cancelled
   *  before it had a result. After it is superseded, no handler is called any more. With `options.incremental` the
   *  run may build on the last one that came to its end (RunOptions). */
  run(params: Params, guides: Guides, handlers: RunHandlers = {}, options: RunOptions = {}): Promise<Stats | null> {
    this.activeRun?.supersede()
    // Plain copies: a reactive proxy cannot be sent to a worker. A field of Params that is itself an object or an
    // array needs its own copy here.
    const plainParams: Params = { ...params }
    const strokes = plainStrokes(guides)
    // The mirror planes of a symmetric cloud travel with the run that they are for.
    const planes = guides.mirror
    const plainGuides: Guides = planes ? { strokes, mirror: [planes[0], planes[1], planes[2]] } : { strokes }
    const id = this.nextId
    let superseded: (() => void) | undefined
    const result = this.request<Stats | null>(
      () => (options.incremental
        ? { type: 'run', id, params: plainParams, guides: plainGuides, incremental: true }
        : { type: 'run', id, params: plainParams, guides: plainGuides }),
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

  /** The surface that paint is shown on; null when no model is loaded. It is answered at once, also during a run. */
  paintSurface(): Promise<PaintSurface | null> {
    return this.request<PaintSurface | null>(
      id => ({ type: 'paintSurface', id }),
      (message, resolve) => {
        if (message.type !== 'paintSurface') return false
        resolve(message.surface)
        return true
      },
    )
  }

  /** What the strokes of `kind` paint, per vertex of the paint surface. It is answered at once, also during a run.
   *  At most one request is in flight. A call made meanwhile waits, and only the newest one that waits is sent: a
   *  call that it overtook resolves with what the newest gives. */
  paint(kind: PaintKind, guides: Guides): Promise<PaintValues | null> {
    const strokes = plainStrokes(guides)
    if (!this.paintInFlight) return this.sendPaint(kind, strokes)
    if (!this.paintWaiting) {
      let resolve!: WaitingPaint['resolve'], reject!: WaitingPaint['reject']
      const answer = new Promise<PaintValues | null>((yes, no) => { resolve = yes; reject = no })
      this.paintWaiting = { kind, strokes, answer, resolve, reject }
    } else {
      this.paintWaiting.kind = kind
      this.paintWaiting.strokes = strokes
    }
    return this.paintWaiting.answer
  }

  private sendPaint(kind: PaintKind, strokes: Stroke[]): Promise<PaintValues | null> {
    this.paintInFlight = true
    return this.request<PaintValues | null>(
      id => ({ type: 'paint', id, kind, guides: { strokes } }),
      (message, resolve) => {
        if (message.type !== 'paint') return false
        resolve(message.values)
        return true
      },
    ).finally(() => {
      this.paintInFlight = false
      const next = this.paintWaiting
      if (!next) return
      this.paintWaiting = null
      this.sendPaint(next.kind, next.strokes).then(next.resolve, next.reject)
    })
  }

  /** The vertices that the cloud may start on with these settings; null when no model is loaded. Answered at once,
   *  also during a run. */
  vertices(params: Params): Promise<VertexSet | null> {
    const plainParams: Params = { ...params }
    return this.request<VertexSet | null>(
      id => ({ type: 'vertices', id, params: plainParams }),
      (message, resolve) => {
        if (message.type !== 'vertices') return false
        resolve(message.vertices)
        return true
      },
    )
  }

  /** The values of the vertex nearest to `point` for the three brushes. Answered at once, also during a run. */
  paintAt(params: Params, guides: Guides, point: Vec3): Promise<PaintAt | null> {
    const plainParams: Params = { ...params }, strokes = plainStrokes(guides)
    const at: Vec3 = [point[0], point[1], point[2]]
    return this.request<PaintAt | null>(
      id => ({ type: 'paintAt', id, params: plainParams, guides: { strokes }, point: at }),
      (message, resolve) => {
        if (message.type !== 'paintAt') return false
        resolve(message.values)
        return true
      },
    )
  }

  // An interactive edit goes here as a method of its own: one small message, and a patch back.

  dispose(): void {
    this.port.terminate()
    const requests = [...this.pending.values()]
    this.pending.clear()
    const error = new Error('The engine was shut down.')
    for (const request of requests) request.reject(error)
    this.paintWaiting?.reject(error)
    this.paintWaiting = null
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
