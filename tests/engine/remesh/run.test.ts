// The run as a whole (docs/DESIGN.md, section 2.12): what it reports on its way, where it listens for a cancel, what
// its last snapshot is, and the figures that are measured from that snapshot.
import { describe, expect, it } from 'vitest'
import { emptySnapshot, makeParams } from '../../../src/engine/defaults'
import { createSession, MAX_PASSES, STAGES } from '../../../src/engine/pipeline'
import { contextOf } from '../../../src/engine/remesh/context'
import { KIND } from '../../../src/engine/remesh/contract'
import { measureQuads } from '../../../src/engine/remesh/measure'
import { prepareSource } from '../../../src/engine/source'
import { blobSmall, cube, tube } from '../../../src/engine/testmeshes'
import type { Params, RunEvent, Session, Snapshot, SourceInput, Stats } from '../../../src/engine/types'
import { AWKWARD } from './awkward'

type SnapshotEvent = Extract<RunEvent, { kind: 'snapshot' }>
const NONE = { strokes: [] }
const NAMES = STAGES.map(([name]) => name)

async function opened(input: SourceInput): Promise<Session> {
  const session = createSession()
  await session.loadSource(input)
  return session
}
/** A run to its end. `cancelOn` is asked after every event; the run is cancelled from the first yes on. */
async function eventsOf(session: Session, partial: Partial<Params> = {}, cancelOn?: (event: RunEvent, nth: number) => boolean): Promise<RunEvent[]> {
  const events: RunEvent[] = [], signal = { cancelled: false }
  for await (const event of session.run(makeParams(partial), NONE, signal)) {
    events.push(event)
    if (cancelOn?.(event, events.length - 1)) signal.cancelled = true
  }
  return events
}
const snapshots = (events: RunEvent[]): SnapshotEvent[] => events.filter(e => e.kind === 'snapshot')
/** What the events are, in short: the name of a stage, or the pass of a snapshot. */
const told = (events: RunEvent[]): (string | number)[] => events.map(e => (e.kind === 'progress' ? e.stage : e.pass))
/** The same without repeats that follow each other. */
const inShort = (events: RunEvent[]): (string | number)[] => told(events).filter((what, i, all) => what !== all[i - 1])

describe('what a run reports', () => {
  it('names its stages in their order, then a snapshot per round, then the joining, and the result last', async () => {
    const session = await opened(tube(8)), events = await eventsOf(session)
    const passes = snapshots(events).at(-1)!.pass
    expect(inShort(events)).toEqual([
      'Reading the Surface', 'Finding Long Gaps', 'Ordering the Vertices', 'Reading the Paint', 'Laying Directions',
      0, 'Planning Rows',
      ...Array.from({ length: passes }, (_, pass) => (pass === 0 ? ['Settling'] : [pass, 'Settling'])).flat(),
      'Joining into Quads', passes,
    ])
    expect(NAMES).toEqual([
      'Reading the Surface', 'Finding Long Gaps', 'Ordering the Vertices', 'Reading the Paint', 'Laying Directions',
      'Planning Rows', 'Settling', 'Joining into Quads',
    ])
    expect(events.at(-1)).toMatchObject({ kind: 'snapshot', final: true })
    expect(snapshots(events).filter(e => e.final)).toHaveLength(1)
  })

  it('does not report again what the session still holds', async () => {
    const session = await opened(blobSmall())
    expect(told(await eventsOf(session))[0]).toBe('Reading the Surface')
    // The same settings: the first thing is the start of the cloud.
    expect(inShort(await eventsOf(session)).slice(0, 3)).toEqual([0, 'Planning Rows', 'Settling'])
    // Another density: nothing of the model is read again.
    expect(inShort(await eventsOf(session, { density: 60 })).slice(0, 2)).toEqual([0, 'Planning Rows'])
    // Other long gaps: the surface stays, the vertices to stand on are made again.
    const bare = inShort(await eventsOf(session, { fillGaps: false }))
    expect(bare.slice(0, bare.indexOf(0))).not.toContain('Reading the Surface')
    expect(bare.slice(0, bare.indexOf(0))).toContain('Finding Long Gaps')
  })

  it('counts its progress from 0 to 1 and never back, each stage within its part', async () => {
    const session = await opened(blobSmall())
    for (const events of [await eventsOf(session), await eventsOf(session, { density: 100 })]) {
      let before = 0
      for (const event of events) {
        if (event.kind !== 'progress') continue
        const at = NAMES.indexOf(event.stage)
        expect(at).toBeGreaterThanOrEqual(0)
        expect(event.fraction).toBeGreaterThanOrEqual(before)
        expect(event.fraction).toBeGreaterThanOrEqual(STAGES[at][1])
        expect(event.fraction).toBeLessThanOrEqual(at + 1 < STAGES.length ? STAGES[at + 1][1] : 1)
        before = event.fraction
      }
      expect(before).toBeGreaterThanOrEqual(0.9)
      expect(before).toBeLessThan(1)
    }
  })

  it('times its four parts, which together are the time of the run less what the caller took', async () => {
    const session = await opened(blobSmall())
    const first = snapshots(await eventsOf(session)), { stats } = first.at(-1)!
    const parts = [stats.msFields, stats.msPlan, stats.msSettle, stats.msJoin]
    expect(parts.every(ms => ms > 0 && Number.isFinite(ms))).toBe(true)
    expect(parts.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(stats.ms)
    // They grow as the run goes on: the start of the cloud has seen the fields only.
    expect(first[0].stats).toMatchObject({ msPlan: 0, msSettle: 0, msJoin: 0 })
    expect(first[0].stats.msFields).toBeGreaterThan(0)
    expect(first[1].stats.msPlan).toBe(stats.msPlan)
    expect(first[1].stats.msJoin).toBe(0)
    // A second run finds the fields made.
    const again = snapshots(await eventsOf(session)).at(-1)!.stats
    expect(again.msFields).toBeLessThan(stats.msFields)
    // Time that the caller takes between two events is no part of them.
    let slept = 0
    const slow: RunEvent[] = []
    for await (const event of session.run(makeParams(), NONE)) {
      slow.push(event)
      if (slept < 5) { slept++; await new Promise(resolve => setTimeout(resolve, 40)) }
    }
    const late = snapshots(slow).at(-1)!.stats
    expect(late.ms).toBeGreaterThanOrEqual(190)
    expect(late.msFields + late.msPlan + late.msSettle + late.msJoin).toBeLessThan(late.ms - 150)
  })
})

describe('the last snapshot', () => {
  it('has the cubes of the cloud at rest first, then the vertices that joining added, and the quads', async () => {
    const session = await opened(tube(8)), seen = snapshots(await eventsOf(session))
    const last = seen.at(-1)!, { mesh, stats } = last, cubes = stats.points
    expect(stats.added).toBeGreaterThan(0)
    expect(stats).toMatchObject({ vertices: cubes + stats.added, quads: mesh.quads.length / 4, stopped: 'settled' })
    expect(mesh.sizes).toHaveLength(stats.vertices)
    expect([mesh.points.length, mesh.normals.length, mesh.axes.length, mesh.kinds.length])
      .toEqual([stats.vertices * 3, stats.vertices * 3, stats.vertices * 3, stats.vertices])
    // A cube keeps its kind; what stands behind the cubes is added, and nothing else is.
    expect(mesh.kinds.subarray(0, cubes).includes(KIND.ADDED)).toBe(false)
    expect(mesh.kinds.subarray(cubes).every(kind => kind === KIND.ADDED)).toBe(true)
    expect(new Set(mesh.kinds.subarray(0, cubes))).toEqual(new Set([KIND.FREE, KIND.LINE, KIND.CORNER]))
    // Every quad uses rows that are there, and every row is used.
    const used = new Uint8Array(stats.vertices)
    for (const row of mesh.quads) { expect(row).toBeLessThan(stats.vertices); used[row] = 1 }
    expect(used.every(Boolean)).toBe(true)
    // Before it, a snapshot is the cubes alone, of the kinds they have, and its figures of the mesh are 0.
    for (const { mesh: early, stats: figures } of seen.slice(0, -1)) {
      expect(early.sizes).toHaveLength(cubes)
      expect(early.quads).toHaveLength(0)
      expect(early.kinds.includes(KIND.ADDED)).toBe(false)
      expect(figures).toMatchObject({ points: cubes, vertices: 0, added: 0, quads: 0, regular: 0, sineMean: 0, weak: 0, folded: 0 })
    }
  })

  it('comes within the rounds allowed, also where the cloud takes longest to rest', async () => {
    // Measured: 53 rounds on blobSmall at 10%, the most of any run of the sweep.
    const session = await opened(blobSmall()), seen = snapshots(await eventsOf(session, { density: 10 }))
    const { stats } = seen.at(-1)!
    expect(stats.passes).toBeGreaterThan(8)
    expect(stats.passes).toBeLessThanOrEqual(MAX_PASSES)
    expect(seen).toHaveLength(stats.passes + 1)
    expect(stats.stopped).toBe('settled')
    expect(stats.quads).toBeGreaterThan(0)
  })

  it('loses no cube of the tetrahedron: one that starts on a pointed corner goes to that corner', async () => {
    const session = await opened(AWKWARD.tetrahedron())
    for (const density of [10, 30, 60]) {
      const { stats } = snapshots(await eventsOf(session, { density })).at(-1)!
      expect(stats).toMatchObject({ dropped: 0, splitParts: 0, stopped: 'settled' })
      expect(stats.vertices).toBe(stats.points + stats.added)
    }
  })
})

describe('a cancel', () => {
  const CANCELLED = { stopped: 'cancelled', quads: 0, vertices: 0, added: 0, regular: 0, sineMean: 0, weak: 0, folded: 0, dropped: 0 }

  it('is heard after every event from the start of the cloud on, and answered with the cloud as it is', async () => {
    const session = await opened(blobSmall())
    await eventsOf(session)                                    // the model is read: from here on every run is the same
    const whole = await eventsOf(session), start = whole.findIndex(e => e.kind === 'snapshot')
    expect(start).toBe(0)
    const stages = new Set<string | number>()
    // One run per place where the whole run can be cut: every tenth event, and the first of every stage.
    for (let nth = start; nth < whole.length - 1; nth++) {
      const what = told(whole)[nth], kind = typeof what === 'number' ? 'a snapshot' : what
      if (stages.has(kind) && nth % 10 !== 0) continue
      stages.add(kind)
      const cut = await eventsOf(session, {}, (_, i) => i === nth)
      // It goes as the whole run went, hears the cancel, and gives one more thing: its last snapshot.
      expect(told(cut.slice(0, nth + 1))).toEqual(told(whole.slice(0, nth + 1)))
      expect(cut).toHaveLength(nth + 2)
      const last = cut.at(-1) as SnapshotEvent, before = snapshots(cut.slice(0, -1)).at(-1)!
      expect(last).toMatchObject({ kind: 'snapshot', final: true, stats: { ...CANCELLED, points: 769 } })
      expect(last.mesh.quads).toHaveLength(0)
      expect(last.mesh.sizes).toHaveLength(769)
      // Between two rounds the cloud is the one of the snapshot before. When the rows are planned the cubes stand
      // where they stood, with the sizes and kinds of the plan. While the cubes are joined it is the cloud at rest, a
      // round further.
      if (what === 'Joining into Quads') expect(last.pass).toBe(before.pass + 1)
      else if (what === 'Settling' && last.pass === 0) expect(last.mesh.points).toEqual(before.mesh.points)
      else expect(last.mesh).toEqual(before.mesh)
      if (what !== 'Joining into Quads') expect(last.pass).toBe(before.pass)
      expect(session.current()).toEqual({ mesh: last.mesh, stats: last.stats })
    }
    expect([...stages]).toEqual(['a snapshot', 'Planning Rows', 'Settling', 'Joining into Quads'])
  })

  it('before the first event of a model that was never read is answered with the start of the cloud', async () => {
    const session = await opened(blobSmall()), signal = { cancelled: true }, events: RunEvent[] = []
    for await (const event of session.run(makeParams(), NONE, signal)) events.push(event)
    const last = events.at(-1) as SnapshotEvent
    expect(snapshots(events)).toEqual([last])
    expect(last).toMatchObject({ final: true, pass: 0, stats: { ...CANCELLED, points: 769, passes: 0 } })
    expect(last.mesh).toEqual(snapshots(await eventsOf(session))[0].mesh)
  })
})

// ---- The figures of a mesh, on meshes made by hand ---------------------------------------------------------------

describe('measureQuads', () => {
  const ctx = contextOf(prepareSource(cube(4)), makeParams())  // the cube from -1 to 1

  /** n by n quads on the top of the cube, from -0.9 to 0.9, normals up. `shear` moves every row along x by its y. */
  function sheet(n: number, shear = 0): Snapshot {
    const rows = (n + 1) * (n + 1), mesh = emptySnapshot(new Float32Array(rows * 3))
    const quads: number[] = []
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n; j++) {
        const row = i * (n + 1) + j, x = -0.9 + 1.8 * i / n, y = -0.9 + 1.8 * j / n
        mesh.points.set([x + shear * y, y, 1], row * 3)
        mesh.normals.set([0, 0, 1], row * 3)
        if (i < n && j < n) quads.push(row, row + n + 1, row + n + 2, row + 1)
      }
    }
    mesh.quads = new Uint32Array(quads)
    return mesh
  }
  const figures = (mesh: Snapshot, cubes: number): Pick<Stats, 'vertices' | 'added' | 'quads' | 'distMax' | 'regular' | 'sineMean' | 'weak' | 'folded'> =>
    measureQuads(ctx, mesh, cubes)

  it('counts rows, added rows and quads, and four edges at the vertices that are not on a border', () => {
    expect(figures(sheet(3), 12)).toEqual({
      vertices: 16, added: 4, quads: 9, distMax: expect.closeTo(0, 6), regular: 1, sineMean: expect.closeTo(1, 6), weak: 0, folded: 0,
    })
    // A box: every vertex has three edges, none is on a border.
    const box = emptySnapshot(new Float32Array(Array.from({ length: 8 }, (_, i) => [(i & 1) * 2 - 1, (i & 2) - 1, (i & 4) / 2 - 1]).flat()))
    box.normals.set(box.points.map(x => x / Math.sqrt(3)))
    box.quads = new Uint32Array([0, 2, 3, 1, 4, 5, 7, 6, 0, 1, 5, 4, 2, 6, 7, 3, 0, 4, 6, 2, 1, 3, 7, 5])
    expect(figures(box, 8)).toMatchObject({ vertices: 8, added: 0, quads: 6, regular: 0, folded: 0, weak: 0 })
    expect(figures(box, 8).sineMean).toBeCloseTo(1, 6)
    expect(figures(box, 8).distMax).toBeCloseTo(0, 6)
    // The corner quad of the sheet, rows 0, 4, 5 and 1, as two quads through a new row on its diagonal from 0 to 5:
    // the inner vertex 5 gets a fifth edge, and the new row has two.
    const cut = sheet(3), middle = 16, points = new Float32Array(17 * 3), normals = new Float32Array(17 * 3)
    points.set(cut.points); normals.set(cut.normals)
    points.set([-0.6, -0.6, 1], middle * 3); normals.set([0, 0, 1], middle * 3)
    const mesh = emptySnapshot(points, normals)
    mesh.quads = new Uint32Array([0, 4, 5, middle, 0, middle, 5, 1, ...cut.quads.subarray(4)])
    const split = figures(mesh, 16)
    expect(split).toMatchObject({ vertices: 17, added: 1, quads: 10, folded: 0 })
    // Not on the border: 5 with five edges, 6, 9 and 10 with four each, the new row with two.
    expect(split.regular).toBeCloseTo(3 / 5, 12)
  })

  it('measures the least sine of the corners of every quad, and counts those under a half', () => {
    // Sheared by 45 degrees: every corner has the sine of 45 or of 135 degrees.
    const leaning = figures(sheet(3, 1), 16)
    expect(leaning.sineMean).toBeCloseTo(Math.SQRT1_2, 6)
    expect(leaning.weak).toBe(0)
    // Sheared until the corners are of 26.6 degrees: all are weak.
    const flat = figures(sheet(3, 2), 16)
    expect(flat.sineMean).toBeCloseTo(1 / Math.sqrt(5), 6)
    expect(flat.weak).toBe(1)
    // One quad with a corner pushed in until it turns: its least sine is below 0, and it alone is weak.
    const dented = sheet(3)
    dented.points.set([-0.8, -0.8, 1], 5 * 3)                  // row 5, the inner corner of the quad (0, 4, 5, 1)
    const one = figures(dented, 16)
    expect(one.weak).toBeGreaterThanOrEqual(1 / 9)
    expect(one.sineMean).toBeLessThan(8 / 9)
    expect(one.folded).toBe(0)
  })

  it('counts a quad as folded when it faces along the normal of none of its rows', () => {
    const mesh = sheet(3)
    // The rows of the corner quad look down: it faces against all four. Its neighbours have other rows that look up.
    for (const row of [0, 4, 5, 1]) mesh.normals.set([0, 0, -1], row * 3)
    expect(figures(mesh, 16).folded).toBe(1)
    // A quad wound the other way faces down, against rows that look up.
    const turned = sheet(3)
    turned.quads.set([...turned.quads.subarray(0, 4)].reverse(), 0)
    expect(figures(turned, 16).folded).toBe(1)
    // One row of the four that looks its way is enough.
    turned.normals.set([0, 0, -1], 0)
    expect(figures(turned, 16).folded).toBe(0)
  })

  it('measures how far the furthest row is from the model, and is 0 where there is nothing', () => {
    const lifted = sheet(3)
    lifted.points[2] = 1.5                                     // one row half a unit above the top of the cube
    expect(figures(lifted, 16).distMax).toBeCloseTo(0.5 / ctx.percentOfD, 4)
    expect(figures(emptySnapshot(), 0)).toEqual({ vertices: 0, added: 0, quads: 0, distMax: 0, regular: 0, sineMean: 0, weak: 0, folded: 0 })
    // Rows without quads, as a cloud is.
    expect(figures(emptySnapshot(sheet(2).points.slice()), 9)).toMatchObject({ vertices: 9, added: 0, quads: 0, regular: 0, sineMean: 0 })
  })
})
