// For the tests of the store and the brushes: a Worker that lives in the test's own thread and serves a session
// through the real message handling of the worker, so that the store talks to it as it talks to the engine. And a
// session that follows a script, for what must be seen in the middle of a run.
import { vi } from 'vitest'
import { emptySnapshot, ZERO_STATS } from '../../engine/defaults'
import type { PaintSurface, RunEvent, Session, Snapshot, SourceInfo, Stats, Stroke, VertexSet } from '../../engine/types'
import { serveSession } from '../../worker/engine.worker'
import type { FromWorker, ToWorker } from '../../worker/protocol'

export const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Asks again and again until `wanted` holds. */
export async function until(wanted: () => boolean, what: string, timeout = 10_000): Promise<void> {
  const end = Date.now() + timeout
  while (!wanted()) {
    if (Date.now() > end) throw new Error(`Waited ${timeout / 1000} s for ${what}.`)
    await wait(5)
  }
}

export interface FakeWorkers {
  /** Every message that the page sent to its newest worker, in order. */
  sent(): ToWorker[]
  /** The most paint requests that were on their way to one worker at one time. */
  paintsAtOnce(): number
}

/** Puts a Worker in place that serves `makeSession()`, one session per worker, with messages delivered later and
 *  really cloned and transferred. Also a localStorage that lasts as long as the test file. */
export function installFakeWorker(makeSession: () => Session): FakeWorkers {
  let sent: ToWorker[] = []
  let most = 0
  class FakeWorker {
    onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null
    onerror: ((event: ErrorEvent) => void) | null = null
    private readonly sent: ToWorker[] = sent = []
    private painting = new Set<number>()
    private readonly handle = serveSession(makeSession(), (message, transfer) => {
      const data = structuredClone(message, { transfer })
      setTimeout(() => {
        if (data.type === 'paint' || data.type === 'error') this.painting.delete(data.id)
        this.onmessage?.({ data } as MessageEvent<FromWorker>)
      })
    })

    postMessage(message: ToWorker, transfer: Transferable[]): void {
      const data = structuredClone(message, { transfer })
      this.sent.push(data)
      if (data.type === 'paint') most = Math.max(most, this.painting.add(data.id).size)
      setTimeout(() => this.handle(data))
    }

    terminate(): void {}
  }
  vi.stubGlobal('Worker', FakeWorker)
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => { kept.set(key, value) },
    removeItem: (key: string) => { kept.delete(key) },
    clear: () => kept.clear(),
  })
  return { sent: () => sent, paintsAtOnce: () => most }
}

export interface Scripted {
  session: Session
  /** What the session was asked, in order: `load <name>`, `run <number> with <strokes> strokes`, `paint <kind>
   *  <strokes>`, `vertices <filled|bare>`, `paintAt <vertex> <strokes>`. */
  log: string[]
  /** When each run began, ms. */
  began: number[]
  /** Per run: whether it was asked for as an incremental one (RunOptions). */
  incremental: boolean[]
  surface: PaintSurface
}

/** The cloud of a scripted run: one cube whose place says which run and which pass it is of. */
export const cubeOf = (run: number, pass: number) => new Float32Array([run, pass, 0])

/** The cloud of a scripted run with squares: which vertices its cubes start on, and where each comes to rest. The
 *  cubes from vertices 1 and 4 rest as mirror images of each other across x = 0, though their vertices are none;
 *  the one from vertex 2 rests on that plane; the one from vertex 3 rests where its image has no cube. Vertex 0
 *  has no cube. Vertices 3 and 4 are there with long gaps filled only. */
export const SQUARES: readonly { vertex: number; rest: [number, number, number] }[] = [
  { vertex: 1, rest: [0.6, 0.6, 0] }, { vertex: 2, rest: [0, 0.8, 0] }, { vertex: 3, rest: [0.4, 0.2, 0] },
  { vertex: 4, rest: [-0.6, 0.6, 0] },
]
export const SQUARE_SIDE = 0.3
/** Where the row lies that joining adds to the last snapshot of such a run: it is no cube. */
export const ADDED_AT = [0.5, -0.5, 0] as const

/** A session whose runs give snapshot 0, then one per round, `slow` ms apart, and a last one with a quad. A cancelled
 *  run ends with its cloud as it is, without quads. It paints the number of strokes of the kind on its first vertex
 *  and the number of all strokes on its second. Its vertices are the three of its surface, and with long gaps filled
 *  two more, which are mirror images of each other across x = 0; a vertex has the values that were last set on it,
 *  and else a tenth per stroke of the kind.
 *
 *  With `squares` its cloud is that of SQUARES: every cube starts on its vertex in snapshot 0 and goes to its place
 *  of rest in even steps, and the last snapshot has one row more that joining added. A vertex whose density was
 *  last set to -1 gets no cube. */
export function scriptedSession(rounds = 3, slow = 0, squares = false): Scripted {
  const log: string[] = [], began: number[] = [], incremental: boolean[] = []
  let current: { mesh: Snapshot; stats: Stats } | null = null
  let model: string | null = null
  let runs = 0
  const surface: PaintSurface = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const session: Session = {
    async loadSource(input) {
      log.push(`load ${input.name}`)
      model = input.name
      current = null
      return {
        name: input.name, triangles: input.indices.length / 3, vertices: input.positions.length / 3,
        bboxMin: [-1, -1, -1], bboxMax: [1, 1, 1], diagonal: Math.sqrt(12), area: 24,
        closed: true, boundaryEdges: 0, components: 1, prepareMs: 0,
      } satisfies SourceInfo
    },
    async *run(params, guides, signal, options): AsyncGenerator<RunEvent> {
      const run = ++runs
      began.push(performance.now())
      incremental.push(options?.incremental === true)
      log.push(`run ${run} with ${guides.strokes.length} strokes`)
      yield { kind: 'progress', stage: 'Settling', fraction: 0 }
      for (let pass = 0; pass <= rounds; pass++) {
        const cancelled = signal?.cancelled === true, final = pass === rounds || cancelled
        const mesh = squares ? squaresOf(params.fillGaps, guides.strokes, pass / rounds, final && !cancelled)
          : emptySnapshot(cubeOf(run, pass), new Float32Array([0, 0, 1]))
        if (final && !cancelled) mesh.quads = new Uint32Array([0, 0, 0, 0])
        const stats: Stats = {
          ...ZERO_STATS, points: squares ? mesh.kinds.filter(kind => kind !== 4).length : 1, passes: pass,
          quads: mesh.quads.length / 4, stopped: cancelled ? 'cancelled' : 'settled',
        }
        current = { mesh, stats }
        yield { kind: 'snapshot', pass, final, mesh, stats }
        if (final) return
        if (slow) await wait(slow)
      }
    },
    current: () => current,
    exportObj: () => 'v 0 0 0\n',
    paintSurface: () => model === null ? null : surface,
    paint(kind, guides) {
      log.push(`paint ${kind} ${guides.strokes.length}`)
      if (model === null) return null
      const ofKind = guides.strokes.filter(stroke => stroke.kind === kind).length
      return { kind, values: new Float32Array([ofKind, guides.strokes.length, 0]), directions: new Float32Array(0) }
    },
    vertices(params) {
      log.push(`vertices ${params.fillGaps ? 'filled' : 'bare'}`)
      return model === null ? null : verticesOf(params.fillGaps)
    },
    paintAt(params, guides, point) {
      if (model === null) return null
      const { positions } = verticesOf(params.fillGaps)
      let vertex = 0, least = Infinity
      for (let v = 0; v < positions.length / 3; v++) {
        const d = Math.hypot(positions[v * 3] - point[0], positions[v * 3 + 1] - point[1], positions[v * 3 + 2] - point[2])
        if (d < least) { least = d; vertex = v }
      }
      log.push(`paintAt ${vertex} ${guides.strokes.length}`)
      const here = (kind: string) => guides.strokes.filter(stroke => stroke.single && stroke.kind === kind
        && [0, 1, 2].every(k => stroke.points[k] === positions[vertex * 3 + k])).at(-1)
      const painted = (kind: string): number => guides.strokes.filter(stroke => !stroke.single && stroke.kind === kind).length / 10
      const density = here('density'), magnetism = here('magnetism'), direction = here('direction')
      const toward = direction && direction.points.length >= 6 ? [0, 1, 2].map(k => direction.points[3 + k] - direction.points[k]) : null
      const length = toward ? Math.hypot(toward[0], toward[1], toward[2]) : 0
      return {
        vertex,
        density: density ? density.amount : painted('density'),
        magnetism: magnetism ? magnetism.amount : painted('magnetism'),
        firmness: direction ? (length > 0 ? direction.amount : 0) : painted('direction'),
        direction: toward && length > 0 && direction!.amount > 0
          ? [toward[0] / length, toward[1] / length, toward[2] / length]
          : !direction && painted('direction') > 0 ? [1, 0, 0] : [0, 0, 0],
        set: { density: !!density, magnetism: !!magnetism, direction: !!direction },
      }
    },
    dispose() {},
  }
  /** The cloud with squares, `part` of the way from its vertices to its rest; `joined` adds the row of joining. */
  function squaresOf(filled: boolean, strokes: readonly Stroke[], part: number, joined: boolean): Snapshot {
    const { positions } = verticesOf(filled), count = positions.length / 3
    const taken = (v: number): boolean => strokes.filter(stroke => stroke.single && stroke.kind === 'density'
      && [0, 1, 2].every(k => stroke.points[k] === positions[v * 3 + k])).at(-1)?.amount === -1
    const cubes = SQUARES.filter(cube => cube.vertex < count && !taken(cube.vertex))
    const points = cubes.flatMap(({ vertex, rest }) => rest.map((x, k) => positions[vertex * 3 + k] + (x - positions[vertex * 3 + k]) * part))
    const rows = cubes.length + (joined ? 1 : 0)
    if (joined) points.push(...ADDED_AT)
    return {
      points: new Float32Array(points), normals: new Float32Array(Array.from({ length: rows }, () => [0, 0, 1]).flat()),
      sizes: new Float32Array(rows).fill(SQUARE_SIDE), axes: new Float32Array(Array.from({ length: rows }, () => [1, 0, 0]).flat()),
      kinds: new Uint8Array(rows).fill(0).map((kind, row) => (row >= cubes.length ? 4 : kind)), quads: new Uint32Array(0),
    }
  }
  function verticesOf(filled: boolean): VertexSet {
    const extra = filled ? [0.25, 0.25, 0, -0.25, 0.25, 0] : []
    return {
      positions: new Float32Array([...surface.positions, ...extra]),
      normals: new Float32Array([...surface.normals, ...(filled ? [0, 0, 1, 0, 0, 1] : [])]),
      spacing: new Float32Array(filled ? [0.5, 0.5, 0.5, 0.5, 0.5] : [1, 1, 1]),
      modelVertices: 3,
    }
  }
  return { session, log, began, incremental, surface }
}
