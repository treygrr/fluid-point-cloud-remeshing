// The Web Worker: owns a Session and speaks the protocol of protocol.ts (docs/DESIGN.md, section 3).
//
// Requests are answered one after another, in the order they came. A new `run` or `loadSource` cancels the run in
// flight. Every `run` is answered by a final snapshot or by an error, also when it was cancelled.
// The requests about paint and about single vertices do not wait in that line: they are answered at once, also in the
// middle of a run, so that a brush shows what it paints while the engine is busy.
import { createSession } from '../engine/pipeline'
import type {
  Guides, PaintKind, PaintSurface, PaintValues, Params, Session, Snapshot, Stats, VertexSet,
} from '../engine/types'
import type { FromWorker, ToWorker } from './protocol'

type Post = (message: FromWorker, transfer: Transferable[]) => void
type RunRequest = Extract<ToWorker, { type: 'run' }>

const RUN_CANCELLED = 'The run was cancelled.'

/** The worker's logic without the worker, so that it can be tested in Node. Returns the message handler. */
export function serveSession(session: Session, post: Post): (message: ToWorker) => void {
  let queue: Promise<void> = Promise.resolve()
  let latest: { id: number; signal: { cancelled: boolean } } | null = null

  const cancelRun = (): void => { if (latest) latest.signal.cancelled = true }

  function enqueue(id: number, work: () => void | Promise<void>): void {
    queue = queue.then(work).catch((error: unknown) => {
      post({ type: 'error', id, message: error instanceof Error ? error.message : String(error) }, [])
    })
  }

  async function run({ id, params, guides, incremental }: RunRequest, signal: { cancelled: boolean }): Promise<void> {
    if (signal.cancelled) throw new Error(RUN_CANCELLED)
    for await (const event of session.run(params, guides, signal, incremental ? { incremental: true } : undefined)) {
      if (event.kind === 'progress') {
        post({ type: 'progress', id, stage: event.stage, fraction: event.fraction }, [])
      } else {
        postSnapshot(id, event.pass, event.final, event.mesh, event.stats)
        if (event.final) return
        // The session has had its chance to finish by itself; one that goes on after a cancel is cut off here.
        if (signal.cancelled) break
      }
      await turn()
    }
    const current = session.current()
    if (!current) throw new Error(RUN_CANCELLED)
    postSnapshot(id, current.stats.passes, true, current.mesh, { ...current.stats, stopped: 'cancelled' })
  }

  /** The session keeps using its buffers, so copies are transferred. Every array of Snapshot is named here: a new
   *  one does not compile until it is copied too. */
  function postSnapshot(id: number, pass: number, final: boolean, source: Snapshot, stats: Stats): void {
    const mesh: Snapshot = {
      points: source.points.slice(),
      normals: source.normals.slice(),
      sizes: source.sizes.slice(),
      axes: source.axes.slice(),
      kinds: source.kinds.slice(),
      quads: source.quads.slice(),
    }
    const buffers = [
      mesh.points.buffer, mesh.normals.buffer, mesh.sizes.buffer, mesh.axes.buffer, mesh.kinds.buffer, mesh.quads.buffer,
    ]
    if (source.starts) {
      mesh.starts = source.starts.slice()
      buffers.push(mesh.starts.buffer)
    }
    post({ type: 'snapshot', id, pass, final, mesh, stats }, buffers)
  }

  /** Answers a request without the queue. The session keeps the surface and may keep the values, so copies go out. */
  function answerNow(id: number, work: () => void): void {
    try {
      work()
    } catch (error) {
      post({ type: 'error', id, message: error instanceof Error ? error.message : String(error) }, [])
    }
  }

  function postPaintSurface(id: number): void {
    const held = session.paintSurface()
    if (!held) { post({ type: 'paintSurface', id, surface: null }, []); return }
    const surface: PaintSurface = {
      positions: held.positions.slice(), normals: held.normals.slice(), indices: held.indices.slice(),
    }
    post({ type: 'paintSurface', id, surface }, [surface.positions.buffer, surface.normals.buffer, surface.indices.buffer])
  }

  function postPaint(id: number, kind: PaintKind, guides: Guides): void {
    const held = session.paint(kind, guides)
    if (!held) { post({ type: 'paint', id, values: null }, []); return }
    const values: PaintValues = { kind: held.kind, values: held.values.slice(), directions: held.directions.slice() }
    post({ type: 'paint', id, values }, [values.values.buffer, values.directions.buffer])
  }

  /** The session keeps its vertices for the runs, so copies go out. */
  function postVertices(id: number, params: Params): void {
    const held = session.vertices(params)
    if (!held) { post({ type: 'vertices', id, vertices: null }, []); return }
    const vertices: VertexSet = {
      positions: held.positions.slice(), normals: held.normals.slice(), spacing: held.spacing.slice(),
      modelVertices: held.modelVertices,
    }
    post({ type: 'vertices', id, vertices }, [vertices.positions.buffer, vertices.normals.buffer, vertices.spacing.buffer])
  }

  return message => {
    const { id } = message
    switch (message.type) {
      case 'loadSource':
        cancelRun()
        enqueue(id, async () => {
          const info = await session.loadSource(message.input, (stage, fraction) => {
            post({ type: 'progress', id, stage, fraction }, [])
          })
          post({ type: 'sourceReady', id, info }, [])
        })
        break
      case 'run': {
        cancelRun()
        const signal = { cancelled: false }
        latest = { id, signal }
        enqueue(id, () => run(message, signal))
        break
      }
      case 'cancel':
        if (latest?.id === id) cancelRun()
        break
      case 'exportObj':
        enqueue(id, () => post({ type: 'obj', id, text: session.exportObj() }, []))
        break
      case 'paintSurface':
        answerNow(id, () => postPaintSurface(id))
        break
      case 'paint':
        answerNow(id, () => postPaint(id, message.kind, message.guides))
        break
      case 'vertices':
        answerNow(id, () => postVertices(id, message.params))
        break
      case 'paintAt':
        answerNow(id, () => {
          post({ type: 'paintAt', id, values: session.paintAt(message.params, message.guides, message.point) }, [])
        })
        break
    }
  }
}

/** Gives the event loop a turn, so that messages sent in the meantime are seen. The turn is a message to itself and
 *  not a timer: a timer of no length still waits 4 ms from the fifth in a row on, and a run has a hundred events and
 *  more, so that a short run waited longer than it worked. */
function turn(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise(resolve => setTimeout(resolve, 0))
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(null)
  })
}

if ('WorkerGlobalScope' in globalThis) {
  const handle = serveSession(createSession(), (message, transfer) => self.postMessage(message, { transfer }))
  self.onmessage = (event: MessageEvent<ToWorker>) => handle(event.data)
}
