// The session as the worker uses it: what it streams, what it keeps between runs, and the errors a user can cause.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../src/engine/defaults'
import { parseObj } from '../../src/engine/io/obj'
import { createSession, MAX_PASSES } from '../../src/engine/pipeline'
import { blobSmall, cube } from '../../src/engine/testmeshes'
import type { Params, RunEvent, Session } from '../../src/engine/types'

type SnapshotEvent = Extract<RunEvent, { kind: 'snapshot' }>

async function eventsOf(session: Session, partial: Partial<Params> = {}): Promise<RunEvent[]> {
  const all: RunEvent[] = []
  for await (const event of session.run(makeParams(partial), { strokes: [] })) all.push(event)
  return all
}
const snapshots = (events: RunEvent[]): SnapshotEvent[] => events.filter(e => e.kind === 'snapshot')

describe('the session', () => {
  it('does not run without a model', async () => {
    const session = createSession()
    await expect(eventsOf(session)).rejects.toThrow('No model is loaded.')
    expect(session.current()).toBeNull()
    expect(session.exportObj()).toBe('')
  })

  it('says what is wrong with a model it cannot use, and has none afterwards', async () => {
    const session = createSession()
    await session.loadSource(cube(2))
    const flat = { name: 'flat', positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]), indices: new Uint32Array([0, 1, 2]) }
    await expect(session.loadSource(flat)).rejects.toThrow('no usable triangles')
    await expect(eventsOf(session)).rejects.toThrow('No model is loaded.')
  })

  it('reports the model, and how far preparing it is', async () => {
    const session = createSession(), stages: string[] = []
    const info = await session.loadSource(blobSmall(), stage => stages.push(stage))
    expect(info).toMatchObject({ name: 'blob', triangles: 5120, vertices: 2562, closed: true, components: 1 })
    expect(stages[0]).toBe('Cleaning')
    expect(stages.at(-1)).toBe('Ready')
  })

  it('streams the start of the cloud, the cloud after every round, and at last the cloud at rest with its quads', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    const events = await eventsOf(session)
    expect(events[0]).toEqual({ kind: 'progress', stage: 'Reading the Surface', fraction: 0 })
    const seen = snapshots(events), last = seen.at(-1)!
    expect(seen.length).toBeGreaterThan(2)
    // The round in which the cloud comes to rest shows in the last snapshot only.
    expect(seen.map(e => e.pass)).toEqual(seen.map((_, i) => i))
    expect(seen.map(e => e.final)).toEqual(seen.map((_, i) => i === seen.length - 1))
    expect(events.at(-1)).toBe(last)
    for (const { mesh, stats, pass, final } of seen) {
      expect(stats.points).toBe(769)
      expect(stats.candidates).toBe(2562)
      expect(stats.passes).toBe(pass)
      // Before the last snapshot a row is a cube. The last one has the vertices that joining added behind them.
      const rows = final ? stats.vertices : 769
      expect(final ? rows >= 769 : stats.vertices === 0).toBe(true)
      expect([mesh.points.length, mesh.normals.length, mesh.axes.length]).toEqual([rows * 3, rows * 3, rows * 3])
      expect([mesh.sizes.length, mesh.kinds.length]).toEqual([rows, rows])
      expect(mesh.quads.length).toBe(stats.quads * 4)
      expect(stats.quads > 0).toBe(final)
    }
    expect(last.stats.stopped).toBe('settled')
    expect(last.stats.added).toBe(last.stats.vertices - 769)
    expect(last.stats.passes).toBeLessThanOrEqual(MAX_PASSES)
    expect(last.stats.ms).toBeGreaterThanOrEqual(seen[0].stats.ms)
    expect(session.current()).toEqual({ mesh: last.mesh, stats: last.stats })
    // Progress stays between 0 and 1 and never goes back.
    const fractions = events.flatMap(e => (e.kind === 'progress' ? [e.fraction] : []))
    for (const [i, fraction] of fractions.entries()) expect(fraction >= (fractions[i - 1] ?? 0) && fraction <= 1).toBe(true)
  })

  it('gives every snapshot its own arrays', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    const seen = snapshots(await eventsOf(session))
    const buffers = new Set(seen.flatMap(({ mesh }) =>
      [mesh.points, mesh.normals, mesh.sizes, mesh.axes, mesh.kinds].map(array => array.buffer)))
    expect(buffers.size).toBe(seen.length * 5)
  })

  it('keeps the model between runs, and forgets the result when another model comes', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    const thin = snapshots(await eventsOf(session, { density: 10 })).at(-1)!
    const dense = snapshots(await eventsOf(session, { density: 100 })).at(-1)!
    expect(thin.stats.points).toBe(256)
    expect(dense.stats.points).toBe(2562)
    expect(session.current()?.stats.points).toBe(2562)
    await session.loadSource(cube(4))
    expect(session.current()).toBeNull()
    expect(session.exportObj()).toBe('')
    // At 100% there is a point on every vertex: the 98 of the cube, and with its long gaps filled 4,514.
    const bare = snapshots(await eventsOf(session, { density: 100, fillGaps: false })).at(-1)!.stats
    expect([bare.points, bare.candidates, bare.filled]).toEqual([98, 98, 0])
    const filled = snapshots(await eventsOf(session, { density: 100 })).at(-1)!.stats
    expect([filled.points, filled.candidates, filled.filled]).toEqual([4514, 4514, 4416])
  })

  it('exports the result as an OBJ file: a vertex per row and a face of four per quad', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    const { mesh, stats } = snapshots(await eventsOf(session)).at(-1)!
    const text = session.exportObj()
    expect(text.match(/^v /gm)).toHaveLength(stats.vertices)
    const faces = text.match(/^f .*$/gm)!
    expect(faces).toHaveLength(stats.quads)
    expect(faces.flatMap(line => line.split(' ').slice(1).map(id => Number(id) - 1))).toEqual([...mesh.quads])
    expect(parseObj(text).positions).toEqual(mesh.points)
  })

  it('exports a run that was cancelled as its cloud: vertices and no faces', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    const signal = { cancelled: false }
    for await (const event of session.run(makeParams(), { strokes: [] }, signal)) {
      if (event.kind === 'snapshot' && event.pass === 3) signal.cancelled = true
    }
    expect(session.current()!.stats).toMatchObject({ stopped: 'cancelled', points: 769, quads: 0, vertices: 0 })
    const text = session.exportObj()
    expect(text.match(/^v /gm)).toHaveLength(769)
    expect(text.match(/^f /gm)).toBeNull()
  })

  it('lets go of everything when it is disposed of', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    await eventsOf(session)
    session.dispose()
    expect(session.current()).toBeNull()
    await expect(eventsOf(session)).rejects.toThrow('No model is loaded.')
  })
})
