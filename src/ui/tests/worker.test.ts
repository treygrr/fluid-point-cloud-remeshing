// The worker's message handling and the client, joined in one thread: no browser, a fake session.
import { describe, expect, it } from 'vitest'
import { emptySnapshot, makeParams, ZERO_STATS } from '../../engine/defaults'
import { createSession } from '../../engine/pipeline'
import { blobSmall } from '../../engine/testmeshes'
import type { PaintSurface, PaintValues, RunEvent, Session, Snapshot, SourceInfo, Stats, Stroke } from '../../engine/types'
import { EngineClient } from '../../worker/client'
import type { WorkerPort } from '../../worker/client'
import { serveSession } from '../../worker/engine.worker'
import type { FromWorker } from '../../worker/protocol'

/** One cube, and one quad so that every array of a snapshot holds something. */
const mesh = (pass: number): Snapshot => ({
  ...emptySnapshot(new Float32Array([pass, 0, 0]), new Float32Array([0, 0, 1])), quads: new Uint32Array([0, 0, 0, 0]),
})
const stats = (passes: number): Stats => ({ ...ZERO_STATS, passes })
const NO_GUIDES = { strokes: [] }
const strokes = (count: number): Stroke[] => Array.from({ length: count }, (_, i) => (
  { id: `s${i}`, kind: 'density' as const, points: [i, 0, 0], radius: 2, amount: 1 }))
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Counts its passes; `stubborn` keeps going after a cancel; `slow` is the time a pass takes, in ms. What it paints
 *  is the number of strokes it was given; `brokenPaint` makes the next paint request fail. */
function fakeSession(passes: number, stubborn = false, slow = 0) {
  const log: string[] = []
  let current: { mesh: Snapshot; stats: Stats } | null = null
  let inside = 0
  const surface: PaintSurface = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const state = { model: true, brokenPaint: false }
  const session: Session = {
    async loadSource(input, onProgress) {
      log.push(`load ${input.name}`)
      onProgress?.('Cleaning', 0.5)
      if (input.indices.length === 0) throw new Error('The model has no triangles.')
      return { name: input.name, triangles: input.indices.length / 3 } as SourceInfo
    },
    async *run(params, guides, signal): AsyncGenerator<RunEvent> {
      expect(++inside).toBe(1)                      // never two runs at once
      try {
        yield { kind: 'progress', stage: `${guides.strokes.length} strokes`, fraction: 0 }
        for (let pass = 1; pass <= passes; pass++) {
          const final = pass === passes || (!stubborn && signal?.cancelled === true)
          current = { mesh: mesh(pass), stats: stats(pass) }
          log.push(`run ${params.density} pass ${pass}`)
          yield { kind: 'snapshot', pass, final, ...current }
          if (final) return
          if (slow) await wait(slow)
        }
      } finally { inside-- }
    },
    current: () => current,
    exportObj: () => 'v 0 0 0\n',
    paintSurface: () => state.model ? surface : null,
    paint(kind, guides) {
      log.push(`paint ${kind} ${guides.strokes.length}${inside ? ' during a run' : ''}`)
      if (state.brokenPaint) {
        state.brokenPaint = false
        throw new Error('The paint ran out.')
      }
      if (!state.model) return null
      return { kind, values: new Float32Array([guides.strokes.length, 0, 0]), directions: new Float32Array(0) }
    },
    vertices(params) {
      log.push(`vertices ${params.gapLength}${inside ? ' during a run' : ''}`)
      if (!state.model) return null
      return { positions: surface.positions, normals: surface.normals, spacing: new Float32Array([1, 2, 3]), modelVertices: 2 }
    },
    paintAt(params, guides, point) {
      log.push(`paintAt ${point.join(' ')} ${guides.strokes.length}${inside ? ' during a run' : ''}`)
      if (!state.model) return null
      return {
        vertex: 1, density: params.density / 100, magnetism: guides.strokes.length, firmness: 0.5, direction: [0, 1, 0],
        set: { density: true, magnetism: false, direction: false },
      }
    },
    dispose() {},
  }
  return { session, log, surface, state }
}

/** A client on a server in the same thread, with messages delivered later and really cloned and transferred. */
function connect(session: Session): EngineClient {
  const port: WorkerPort = { onmessage: null, onerror: null, terminate() {}, postMessage(message, transfer) {
    const data = structuredClone(message, { transfer })
    setTimeout(() => handle(data))
  } }
  const handle = serveSession(session, (message, transfer) => {
    const data = structuredClone(message, { transfer })
    setTimeout(() => port.onmessage?.({ data } as MessageEvent<FromWorker>))
  })
  return new EngineClient(port)
}

describe('worker and client', () => {
  it('streams every pass, and leaves the buffers of the session alone', async () => {
    const { session } = fakeSession(4)
    const seen: number[] = [], stages: string[] = []
    const stroke = { id: 'a', kind: 'density' as const, points: [0, 0, 0, 1, 0, 0], radius: 2, amount: 1 }
    const final = await connect(session).run(makeParams(), { strokes: [stroke] }, {
      onSnapshot: (_pass, _final, m) => seen.push(m.points[0]),
      onProgress: stage => stages.push(stage),
    })
    expect(seen).toEqual([1, 2, 3, 4])
    expect(stages).toEqual(['1 strokes'])                  // the guides arrive with the run
    expect(final?.passes).toBe(4)
    expect(session.current()?.mesh.points.length).toBe(3)
    expect(session.current()?.mesh.normals.length).toBe(3)
  })

  it('sends all six arrays of a snapshot, as copies', async () => {
    const { session } = fakeSession(2)
    const seen: Snapshot[] = []
    await connect(session).run(makeParams(), NO_GUIDES, { onSnapshot: (_pass, _final, m) => seen.push(m) })
    expect(seen).toEqual([mesh(1), mesh(2)])
    // A buffer that was transferred is empty where it came from: the session still has all of its own.
    expect(session.current()?.mesh).toEqual(mesh(2))
  })

  it('a new run takes the place of the one before', async () => {
    const { session, log } = fakeSession(1000, false, 1)
    const client = connect(session)
    let oldCalls = 0
    const first = client.run(makeParams({ density: 1 }), NO_GUIDES, { onSnapshot: () => oldCalls++ })
    await new Promise(resolve => setTimeout(resolve, 30))
    const second = client.run(makeParams({ density: 2 }), NO_GUIDES)
    const callsThen = oldCalls
    expect(callsThen).toBeGreaterThan(0)
    expect(await first).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(oldCalls).toBe(callsThen)
    expect(log.filter(l => l.startsWith('run 1 ')).length).toBeLessThan(100)
    client.cancel()
    expect((await second)?.passes).toBeLessThan(1000)
    client.dispose()
  })

  it('cuts off a session that ignores cancel, and marks the result', async () => {
    const { session } = fakeSession(100000, true)
    const client = connect(session)
    const running = client.run(makeParams(), NO_GUIDES)
    setTimeout(() => client.cancel(), 20)
    expect((await running)?.stopped).toBe('cancelled')
  })

  it('a new model ends the run in flight', async () => {
    const { session, log } = fakeSession(1000, false, 1)
    const client = connect(session)
    const running = client.run(makeParams(), NO_GUIDES)
    await new Promise(resolve => setTimeout(resolve, 30))
    const loading = client.loadSource({ name: 'next', positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) })
    expect(await running).toBeNull()
    expect((await loading).name).toBe('next')
    expect(log.at(-1)).toBe('load next')
    expect(log.length).toBeLessThan(200)
  })

  it('reports errors, and goes on afterwards', async () => {
    const { session } = fakeSession(1)
    const client = connect(session)
    const input = { name: 'x', positions: new Float32Array(9), indices: new Uint32Array(0) }
    await expect(client.loadSource(input)).rejects.toThrow('no triangles')
    const good = { name: 'y', positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }
    const stages: string[] = []
    expect(await client.loadSource(good, stage => stages.push(stage))).toEqual({ name: 'y', triangles: 1 })
    expect(stages).toEqual(['Cleaning'])
    expect(good.positions.length).toBe(0)                  // transferred
    expect(await client.exportObj()).toBe('v 0 0 0\n')
  })

  it('answers a paint request between two snapshots of a slow run', async () => {
    const { session, log } = fakeSession(40, false, 10)
    const client = connect(session), order: string[] = []
    let asked = 0, answered = 0
    let painted: ReturnType<EngineClient['paint']> | undefined
    const final = await client.run(makeParams(), NO_GUIDES, {
      onSnapshot(pass) {
        order.push(`snapshot ${pass}`)
        if (pass !== 3) return
        asked = performance.now()
        painted = client.paint('density', { strokes: strokes(2) })
        void painted.then(() => { answered = performance.now(); order.push('paint') })
      },
    })
    expect(final?.passes).toBe(40)
    expect(await painted).toEqual({ kind: 'density', values: new Float32Array([2, 0, 0]), directions: new Float32Array(0) })
    // The session was asked in the middle of its run, and the answer came back between two of its snapshots.
    expect(log).toContain('paint density 2 during a run')
    const at = order.indexOf('paint')
    expect(at).toBeGreaterThan(order.indexOf('snapshot 3'))
    expect(order[at - 1]).toMatch(/^snapshot /)
    expect(order[at + 1]).toMatch(/^snapshot /)
    expect(order.at(-1)).toBe('snapshot 40')
    expect(answered - asked).toBeLessThan(1000)
  })

  it('answers a request for the paint surface in the middle of a run, and the run can still be cancelled', async () => {
    const { session, log, surface } = fakeSession(100000, false, 2)
    const client = connect(session), order: string[] = []
    let surfaced: Promise<PaintSurface | null> | undefined
    const final = await client.run(makeParams(), NO_GUIDES, {
      onSnapshot(pass) {
        order.push(`snapshot ${pass}`)
        if (pass !== 2) return
        surfaced = client.paintSurface()
        void surfaced.then(() => {
          order.push('surface')
          // Paint after it, and when that is answered too the run is told to stop.
          void client.paint('direction', { strokes: strokes(1) }).then(() => {
            order.push('paint')
            client.cancel()
          })
        })
      },
    })
    expect(await surfaced).toEqual(surface)
    expect(log).toContain('paint direction 1 during a run')
    const [atSurface, atPaint] = [order.indexOf('surface'), order.indexOf('paint')]
    expect(atSurface).toBeGreaterThan(order.indexOf('snapshot 2'))
    expect(atPaint).toBeGreaterThan(atSurface)
    // The run was still going when each answer came, and the cancel ended it long before its last pass.
    expect(order[atPaint + 1]).toMatch(/^snapshot /)
    expect(order.at(-1)).toBe(`snapshot ${final?.passes}`)
    expect(final?.passes).toBeLessThan(1000)
  })

  it('with the engine itself: every snapshot arrives with all six arrays, and paint is answered before the run ends', async () => {
    const client = connect(createSession())
    const info = await client.loadSource(blobSmall())
    const order: string[] = [], seen: Snapshot[] = []
    let surface: PaintSurface | null = null, values: PaintValues | null = null, asked = false
    const stats = await client.run(makeParams(), NO_GUIDES, {
      onProgress() {
        if (asked) return
        asked = true
        void client.paintSurface().then(got => { surface = got; order.push('surface') })
        void client.paint('magnetism', { strokes: strokes(1) }).then(got => { values = got; order.push('paint') })
      },
      onSnapshot(_pass, final, mesh) {
        order.push(final ? 'final' : 'snapshot')
        seen.push(mesh)
      },
    })
    expect(order.at(-1)).toBe('final')
    expect(order.indexOf('surface')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('paint')).toBeGreaterThanOrEqual(0)
    expect(order.filter(o => o === 'final')).toHaveLength(1)

    expect(stats?.points).toBe(769)
    expect(seen.length).toBeGreaterThanOrEqual(2)
    for (const mesh of seen) {
      const rows = mesh.points.length / 3
      expect(rows).toBeGreaterThanOrEqual(769)
      expect([mesh.normals.length, mesh.sizes.length, mesh.axes.length, mesh.kinds.length])
        .toEqual([rows * 3, rows, rows * 3, rows])
      expect(mesh.quads.length % 4).toBe(0)
      expect(mesh.sizes.subarray(0, 769).every(size => size > 0)).toBe(true)
      for (let i = 0; i < 769; i++) {
        expect(Math.hypot(mesh.axes[i * 3], mesh.axes[i * 3 + 1], mesh.axes[i * 3 + 2])).toBeCloseTo(1, 5)
      }
    }
    // The surface holds the model's vertices at least, and the paint has a value for each of its vertices.
    const vertices = surface!.positions.length / 3
    expect(vertices).toBeGreaterThanOrEqual(info.vertices)
    expect(surface!.normals).toHaveLength(vertices * 3)
    expect(surface!.indices.length).toBeGreaterThanOrEqual(info.triangles * 3)
    expect(values!.kind).toBe('magnetism')
    expect(values!.values).toHaveLength(vertices)
    // The engine still has its own surface: a second request gets the same.
    expect(await client.paintSurface()).toEqual(surface)
    client.dispose()
  })

  it('answers for the vertices and for the values of one in the middle of a run', async () => {
    const { session, log } = fakeSession(40, false, 10)
    const client = connect(session), order: string[] = []
    let vertices: ReturnType<EngineClient['vertices']> | undefined
    let values: ReturnType<EngineClient['paintAt']> | undefined
    const final = await client.run(makeParams({ density: 40 }), NO_GUIDES, {
      onSnapshot(pass) {
        order.push(`snapshot ${pass}`)
        if (pass !== 3) return
        vertices = client.vertices(makeParams({ gapLength: 7 }))
        values = client.paintAt(makeParams({ density: 25 }), { strokes: strokes(3) }, [1, 2, 3])
        void vertices.then(() => order.push('vertices'))
        void values.then(() => order.push('values'))
      },
    })
    expect(final?.passes).toBe(40)
    expect(log).toContain('vertices 7 during a run')
    expect(log).toContain('paintAt 1 2 3 3 during a run')
    expect(await vertices).toEqual({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      spacing: new Float32Array([1, 2, 3]), modelVertices: 2,
    })
    expect(await values).toEqual({
      vertex: 1, density: 0.25, magnetism: 3, firmness: 0.5, direction: [0, 1, 0],
      set: { density: true, magnetism: false, direction: false },
    })
    for (const what of ['vertices', 'values']) {
      const at = order.indexOf(what)
      expect(at, what).toBeGreaterThan(order.indexOf('snapshot 3'))
      expect(at, what).toBeLessThan(order.indexOf('snapshot 40'))
    }
  })

  it('gives the vertices as copies: those of the session stay whole, and nothing without a model', async () => {
    const { session, surface, state } = fakeSession(1)
    const client = connect(session)
    const first = await client.vertices(makeParams())
    expect(first?.positions).toEqual(surface.positions)
    expect(first?.positions).not.toBe(surface.positions)
    expect(surface.positions.length).toBe(9)              // not taken away from the session
    expect(surface.normals.length).toBe(9)
    expect((await client.vertices(makeParams()))?.spacing).toEqual(new Float32Array([1, 2, 3]))
    expect(await client.paintAt(makeParams(), NO_GUIDES, [0, 0, 0])).toMatchObject({ vertex: 1 })
    state.model = false
    expect(await client.vertices(makeParams())).toBeNull()
    expect(await client.paintAt(makeParams(), NO_GUIDES, [0, 0, 0])).toBeNull()
  })

  it('sends the mirror and the mark of a set value with a stroke, and no more', async () => {
    const seen: Stroke[][] = []
    const { session } = fakeSession(1)
    const paint = session.paint.bind(session)
    session.paint = (kind, guides) => { seen.push(guides.strokes); return paint(kind, guides) }
    const client = connect(session)
    await client.paint('density', { strokes: [
      { id: 'a', kind: 'density', points: [0, 0, 0], radius: 4, amount: 1, mirror: [0.5, null, null] },
      { id: 'b', kind: 'magnetism', points: [1, 0, 0], radius: 0, amount: -1, single: true },
      { id: 'c', kind: 'direction', points: [0, 0, 0, 1, 0, 0], radius: 4, amount: 1 },
    ] })
    expect(seen[0]).toEqual([
      { id: 'a', kind: 'density', points: [0, 0, 0], radius: 4, amount: 1, mirror: [0.5, null, null] },
      { id: 'b', kind: 'magnetism', points: [1, 0, 0], radius: 0, amount: -1, single: true },
      { id: 'c', kind: 'direction', points: [0, 0, 0, 1, 0, 0], radius: 4, amount: 1 },
    ])
  })

  it('gives the paint surface as a copy, and nothing without a model', async () => {
    const { session, surface, state } = fakeSession(1)
    const client = connect(session)
    const got = await client.paintSurface()
    expect(got).toEqual(surface)
    expect(got?.positions).not.toBe(surface.positions)
    expect([surface.positions.length, surface.normals.length, surface.indices.length]).toEqual([9, 9, 3])   // not transferred
    state.model = false
    expect(await client.paintSurface()).toBeNull()
    expect(await client.paint('direction', NO_GUIDES)).toBeNull()
  })

  it('keeps one paint request in flight, and of those that wait only the newest', async () => {
    const { session, log } = fakeSession(1)
    const client = connect(session)
    const answers = await Promise.all([1, 2, 3, 4, 5].map(count => client.paint('magnetism', { strokes: strokes(count) })))
    expect(log).toEqual(['paint magnetism 1', 'paint magnetism 5'])
    // The calls that were overtaken get what the newest one got.
    expect(answers.map(a => a?.values[0])).toEqual([1, 5, 5, 5, 5])
    expect((await client.paint('density', { strokes: strokes(3) }))?.values[0]).toBe(3)
    expect(log.at(-1)).toBe('paint density 3')
  })

  it('reports a paint request that failed, and still sends the one that waited', async () => {
    const { session, state } = fakeSession(1)
    const client = connect(session)
    state.brokenPaint = true
    const first = client.paint('density', { strokes: strokes(1) }), second = client.paint('density', { strokes: strokes(2) })
    await expect(first).rejects.toThrow('The paint ran out.')
    expect((await second)?.values[0]).toBe(2)
  })

  it('fails what is waiting when the worker breaks or is shut down', async () => {
    const port: WorkerPort = { onmessage: null, onerror: null, terminate() {}, postMessage() {} }
    const client = new EngineClient(port)
    const waiting = client.exportObj()
    port.onerror?.({ message: 'out of memory' } as ErrorEvent)
    await expect(waiting).rejects.toThrow('The engine stopped working: out of memory')
    const later = client.exportObj()
    const painting = client.paint('density', NO_GUIDES), next = client.paint('density', NO_GUIDES)
    client.dispose()
    await expect(later).rejects.toThrow('shut down')
    await expect(painting).rejects.toThrow('shut down')
    await expect(next).rejects.toThrow('shut down')              // it waited for the one in flight, and was never sent
  })
})
