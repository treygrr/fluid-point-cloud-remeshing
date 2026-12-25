// The Web Worker: owns a Session and speaks the protocol of protocol.ts.
//
// Requests are answered one after another, in the order they came. A new `run` or `loadSource` cancels the run in
// flight. Every `run` is answered by a final snapshot or by an error, also when it was cancelled. Whatever changes the
// mesh cancels the bake in flight, which is then answered by an error.
import type { Farm } from '../engine/bake/bake'
import { createSession } from '../engine/pipeline'
import type { Session, Snapshot } from '../engine/types'
import { WorkerFarm } from './farm'
import { buffersOf } from './protocol'
import type { FromWorker, ToWorker } from './protocol'

type Post = (message: FromWorker, transfer: Transferable[]) => void
type RunRequest = Extract<ToWorker, { type: 'run' }>

const RUN_CANCELLED = 'The run was cancelled.'

/** The session keeps using its buffers, so copies are sent. Every array of Snapshot is named here: a new one does
 *  not compile until it is copied too. */
function copyOf(source: Snapshot): { mesh: Snapshot; buffers: ArrayBufferLike[] } {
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
  if (source.anchors) {
    mesh.anchors = source.anchors.slice()
    buffers.push(mesh.anchors.buffer)
  }
  if (source.links) {
    mesh.links = source.links.slice()
    buffers.push(mesh.links.buffer)
  }
  if (source.open) {
    mesh.open = source.open.slice()
    buffers.push(mesh.open.buffer)
  }
  return { mesh, buffers }
}

/** The worker's logic without the worker, so that it can be tested in Node. Returns the message handler. */
export function serveSession(session: Session, post: Post, farm?: Farm): (message: ToWorker) => void {
  let queue: Promise<void> = Promise.resolve()
  let latest: { id: number; signal: { cancelled: boolean } } | null = null

  let baking: { cancelled: boolean } | null = null

  const cancelRun = (): void => { if (latest) latest.signal.cancelled = true }

  function enqueue(id: number, work: () => void | Promise<void>): void {
    queue = queue.then(work).catch((error: unknown) => {
      post({ type: 'error', id, message: error instanceof Error ? error.message : String(error) }, [])
    })
  }

  async function run({ id, params }: RunRequest, signal: { cancelled: boolean }): Promise<void> {
    if (signal.cancelled) throw new Error(RUN_CANCELLED)
    for await (const event of session.run(params, signal)) {
      if (event.kind === 'progress') {
        post({ type: 'progress', id, stage: event.stage, fraction: event.fraction }, [])
      } else {
        const { mesh, buffers } = copyOf(event.mesh)
        post({ type: 'snapshot', id, pass: event.pass, final: event.final, mesh, stats: event.stats }, buffers as Transferable[])
        if (event.final) return
        // The session has had its chance to finish by itself; one that goes on after a cancel is cut off here.
        if (signal.cancelled) break
      }
      await turn()
    }
    const current = session.current()
    if (!current) throw new Error(RUN_CANCELLED)
    const { mesh, buffers } = copyOf(current.fluid)
    post({ type: 'snapshot', id, pass: current.stats.rounds, final: true, mesh, stats: { ...current.stats, stopped: 'cancelled' } },
      buffers as Transferable[])
  }

  return message => {
    const { id } = message
    if (baking && message.type !== 'bakeFiles' && message.type !== 'exportObj') baking.cancelled = true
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
      case 'symmetry':
        cancelRun()
        enqueue(id, async () => {
          const { info, shape } = await session.setSymmetry(message.mirror, (stage, fraction) => {
            post({ type: 'progress', id, stage, fraction }, [])
          })
          post({ type: 'symmetric', id, info, shape }, buffersOf(shape))
        })
        break
      case 'loops':
        enqueue(id, () => {
          session.setLoops(message.loops)
          post({ type: 'looped', id }, [])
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
      case 'rebuild':
        enqueue(id, async () => {
          const built = await session.rebuild()
          const { mesh, buffers } = copyOf(built.mesh)
          post({ type: 'rebuilt', id, mesh, stats: built.stats }, buffers as Transferable[])
        })
        break
      case 'brush':
      case 'history':
        enqueue(id, () => {
          const out = message.type === 'brush' ? session.brush(message.event) : session.history(message.step)
          const { mesh, buffers } = copyOf(out.mesh)
          post({ type: 'brushed', id, mesh, undo: out.undo, redo: out.redo, connected: out.connected }, buffers as Transferable[])
        })
        break
      case 'replay':
        enqueue(id, () => {
          const out = session.replay(message.events)
          if (!out) throw new Error('There are no strokes to make again.')
          const { mesh, buffers } = copyOf(out.mesh)
          post({ type: 'brushed', id, mesh, undo: out.undo, redo: out.redo, connected: out.connected }, buffers as Transferable[])
        })
        break
      case 'setAside':
        enqueue(id, () => {
          session.setAside()
          post({ type: 'kept', id }, [])
        })
        break
      case 'bringBack':
        enqueue(id, () => {
          const out = session.bringBack(message.first), { mesh, buffers } = copyOf(out.mesh)
          post({ type: 'broughtBack', id, mesh, stats: out.stats, undo: out.undo, redo: out.redo }, buffers as Transferable[])
        })
        break
      case 'paint':
        enqueue(id, () => {
          session.setPaint(message.materials, message.pictures)
          post({ type: 'painted', id }, [])
        })
        break
      case 'bake': {
        const signal = baking = { cancelled: false }
        enqueue(id, async () => {
          const onProgress = (stage: string, fraction: number): void => post({ type: 'progress', id, stage, fraction }, [])
          const baked = await session.bake(message.settings, { farm, onProgress, signal })
          // The mesh stays with the session, which writes files from it; the maps are made for the page alone.
          post({ type: 'baked', id, baked }, Object.values(baked.maps).map(map => map.buffer as ArrayBuffer))
        })
        break
      }
      case 'bakeFiles':
        enqueue(id, async () => {
          const zip = await session.bakeFiles()
          post({ type: 'files', id, zip }, [zip.buffer])
        })
        break
      case 'exportObj':
        enqueue(id, () => post({ type: 'obj', id, text: session.exportObj() }, []))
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
  const handle = serveSession(createSession(), (message, transfer) => self.postMessage(message, { transfer }), new WorkerFarm())
  self.onmessage = (event: MessageEvent<ToWorker>) => handle(event.data)
}
