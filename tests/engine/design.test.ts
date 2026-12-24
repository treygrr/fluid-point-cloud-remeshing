// What must hold: docs/DESIGN.md, section 5, item by item, through createSession as a user would run it. The numbers in
// the names are the design's. Where a limit of the design does not hold as it was written, the test asserts what was
// measured and the item in the design says so.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../src/engine/defaults'
import {
  checkSweep, digest, FOLDED, modelFacts, ON_SURFACE, quadsOnlyFaults, recordRun, SPEED, surfaceFaults,
  type InvariantResult, type ModelFacts, type SweepRun,
} from '../../src/engine/invariants'
import { createSession } from '../../src/engine/pipeline'
import { contextOf, newCache } from '../../src/engine/remesh/context'
import { Cloud, KIND } from '../../src/engine/remesh/contract'
import { seed } from '../../src/engine/remesh/seed'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../src/engine/source'
import { SAMPLE_NAMES, TEST_MESHES, blob, blobSmall, cube, plate, torus, tube } from '../../src/engine/testmeshes'
import type { Params, RunEvent, Session, Snapshot, SourceInfo, SourceInput, Stats, Stroke } from '../../src/engine/types'
import { AWKWARD } from './remesh/awkward'

type SnapshotEvent = Extract<RunEvent, { kind: 'snapshot' }>
const NONE = { strokes: [] }

// ---- The models and the densities each is run at -----------------------------------------------------------------

interface Case { make: () => SourceInput; densities: number[]; params?: Partial<Params> }
const CASES: Record<string, Case> = {}
/** The sweep of the design: five small models at five densities, and the nine samples at 30%. The samples are run at
 *  100% as well, for item 14. */
const SWEPT = ['blobSmall', 'cube(8)', 'plate(12)', 'tube(8)', 'torus(default)']
const SWEPT_MODELS = [blobSmall, () => cube(8), () => plate(12), () => tube(8), () => torus()]
SWEPT.forEach((name, i) => { CASES[name] = { make: SWEPT_MODELS[i], densities: [1, 10, 30, 60, 100] } })
const SAMPLES: string[] = [...SAMPLE_NAMES]
for (const name of SAMPLE_NAMES) CASES[name] = { make: TEST_MESHES[name], densities: [30, 100] }
/** The torus of the sweep is the sample: its runs are made once, under the name it has in the sweep. */
const SAME: Record<string, string> = { torus: 'torus(default)' }
/** Models that are no plain surface: as they are loaded, and with nothing filled into their long gaps. */
const AWKWARD_NAMES = Object.keys(AWKWARD)
const BARE = AWKWARD_NAMES.map(name => `${name}, not filled`)
for (const name of AWKWARD_NAMES) {
  CASES[name] = { make: AWKWARD[name], densities: [1, 10, 30, 60, 100] }
  CASES[`${name}, not filled`] = { make: AWKWARD[name], densities: [30, 100], params: { fillGaps: false } }
}
const IN_THE_SWEEP = [...SWEPT, ...SAMPLES]
const ALL = [...IN_THE_SWEEP, ...AWKWARD_NAMES, ...BARE]

// ---- What is kept of every run ----------------------------------------------------------------------------------

interface Watched {
  run: SweepRun
  first: Snapshot               // snapshot 0
  digests: string[]             // of every snapshot
  off: number                   // the furthest that a row of any snapshot is from the model, percent of D
  jump: number                  // the furthest that a row moves from one snapshot to the next, in sizes of its cube
  rowFaults: string[]           // rows that are not what a snapshot may hold
}
interface Swept {
  source: PreparedSource; info: SourceInfo; model: ModelFacts; runs: Watched[]; results: InvariantResult[]
  again: string[]               // the digests of the run at 30%, run once more at the end
}

/** Runs to its end, and looks at every snapshot on the way with nothing but the model beside it. */
async function watch(session: Session, source: PreparedSource, params: Params): Promise<Watched> {
  const seen: Omit<Watched, 'run'> = { first: null as unknown as Snapshot, digests: [], off: 0, jump: 0, rowFaults: [] }
  let before: Snapshot | null = null
  async function* looking(): AsyncGenerator<RunEvent> {
    for await (const event of session.run(params, NONE)) {
      if (event.kind === 'snapshot') {
        const { mesh, stats, final } = event, { points: p, sizes, kinds } = mesh, cubes = stats.points, rows = sizes.length
        if (!before) seen.first = mesh
        seen.digests.push(digest(mesh))
        for (let i = 0; i < rows; i++) {
          seen.off = Math.max(seen.off, source.distanceTo(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]) / source.diagonal * 100)
        }
        if (!final && rows !== cubes) seen.rowFaults.push(`pass ${event.pass}: ${rows} rows for ${cubes} cubes`)
        if ([mesh.points.length, mesh.normals.length, mesh.axes.length, kinds.length].join() !== [rows * 3, rows * 3, rows * 3, rows].join()) {
          seen.rowFaults.push(`pass ${event.pass}: the arrays are not of one length`)
        }
        for (let i = 0; i < rows; i++) {
          // A cube is never an added vertex, and what stands behind the cubes is nothing else.
          if ((kinds[i] === KIND.ADDED) !== (i >= cubes)) seen.rowFaults.push(`pass ${event.pass}: row ${i} is of kind ${kinds[i]}`)
          if (!(sizes[i] > 0 && Number.isFinite(sizes[i]))) seen.rowFaults.push(`pass ${event.pass}: row ${i} has size ${sizes[i]}`)
        }
        if (before) {
          for (let i = 0; i < cubes; i++) {
            const way = Math.hypot(p[i * 3] - before.points[i * 3], p[i * 3 + 1] - before.points[i * 3 + 1], p[i * 3 + 2] - before.points[i * 3 + 2])
            seen.jump = Math.max(seen.jump, way / Math.max(sizes[i], before.sizes[i]))
          }
        }
        before = mesh
      }
      yield event
    }
  }
  return { run: await recordRun(params, looking(), source), ...seen }
}

const swept = new Map<string, Promise<Swept>>()
function sweep(name: string): Promise<Swept> {
  name = SAME[name] ?? name
  if (!swept.has(name)) {
    swept.set(name, (async () => {
      const { make, densities, params } = CASES[name], input = make()
      const source = prepareSource(input), model = modelFacts(source)
      const session = createSession(), info = await session.loadSource(input)
      const runs: Watched[] = [], broken: { density: number; message: string }[] = []
      for (const density of densities) {
        try {
          runs.push(await watch(session, source, makeParams({ ...params, density })))
        } catch (error) {
          broken.push({ density, message: String(error) })
        }
      }
      // The same once more, after the others have been through the session.
      const at30 = runs.find(({ run }) => run.params.density === 30)!
      const again = (await snapshotsOf(session, at30.run.params)).map(event => digest(event.mesh))
      at30.run.repeatDigest = again.at(-1)
      session.dispose()
      const results = checkSweep({ source: info, runs: runs.map(r => r.run), broken, model })
      return { source, info, model, runs, results, again }
    })())
  }
  return swept.get(name)!
}
async function holds(id: InvariantResult['id'], name: string): Promise<void> {
  const { status, detail } = (await sweep(name)).results.find(r => r.id === id)!
  expect(`${status}: ${detail}`).toMatch(/^pass/)
}
const at = (density: number) => ({ run }: Watched): boolean => run.params.density === density

async function snapshotsOf(session: Session, partial: Partial<Params> = {}, cancelOn?: (event: RunEvent) => boolean): Promise<SnapshotEvent[]> {
  const seen: SnapshotEvent[] = [], signal = { cancelled: false }
  for await (const event of session.run(makeParams(partial), NONE, signal)) {
    if (event.kind === 'snapshot') seen.push(event)
    if (cancelOn?.(event)) signal.cancelled = true
  }
  return seen
}
async function finish(input: SourceInput, partial: Partial<Params> = {}): Promise<SnapshotEvent & { info: SourceInfo; all: SnapshotEvent[] }> {
  const session = createSession(), info = await session.loadSource(input)
  const all = await snapshotsOf(session, partial)
  session.dispose()
  return { ...all.at(-1)!, info, all }
}

/** The model 1,024 times as large, and moved if an offset is given. */
function placed(input: SourceInput, scale: number, offset = [0, 0, 0]): SourceInput {
  const positions = input.positions.map((x, i) => x * scale + offset[i % 3])
  return { ...input, positions }
}
const SCALE = 1024, FAR = [3000, -2000, 5000]

// ---- The items ---------------------------------------------------------------------------------------------------

describe('1: every run ends with a result', () => {
  it.each(ALL)('%s', async name => {
    await holds('1', name)
    const { runs } = await sweep(name)
    expect(runs).toHaveLength(CASES[SAME[name] ?? name].densities.length)
    // Each came to rest: none was cut off at the last round allowed.
    expect(runs.map(({ run }) => run.stats.stopped)).toEqual(runs.map(() => 'settled'))
  })
})

describe('2: the result streams', () => {
  it.each(ALL)('%s: a snapshot per round, the cubes in each, quads in the last only', async name => {
    await holds('2', name)
    for (const { run, rowFaults, jump } of (await sweep(name)).runs) {
      expect(rowFaults).toEqual([])
      expect(run.events.at(-1)!.quads).toBe(run.stats.quads)
      expect(run.stats.quads).toBeGreaterThan(0)
      expect(run.events.at(-1)!.rows).toBe(run.stats.points + run.stats.added)
      // A row is the same cube from one snapshot to the next: a round moves a cube three quarters of its size at
      // most (measured: 0.73 on the Moebius strip at 60%, 0.34 at the most on the models of the sweep). Rows in
      // another order would lie many sizes apart.
      // Not asked of the models with nothing filled: on the fin, whose cubes are a third as wide as the model, one
      // cube goes 1.67 sizes in one round, to the other side of the fin.
      if (!BARE.includes(name)) expect(jump).toBeLessThan(0.75)
    }
  })

  it.each(IN_THE_SWEEP)('%s: snapshot 0 has every point bit for bit on a candidate of its own', async name => {
    const { source, runs } = await sweep(name)
    const { candidates } = contextOf(source, runs[0].run.params), where = new Map<string, number>()
    for (let v = 0; v < candidates.count; v++) where.set(candidates.positions.subarray(v * 3, v * 3 + 3).join(), v)
    for (const { run, first } of runs) {
      const taken = new Set<number>()
      expect(first.points).toHaveLength(run.stats.points * 3)
      for (let i = 0; i < run.stats.points; i++) {
        const v = where.get(first.points.subarray(i * 3, i * 3 + 3).join())
        if (v === undefined || taken.has(v)) throw new Error(`at ${run.params.density}% point ${i} of snapshot 0 is on candidate ${v}`)
        taken.add(v)
      }
      expect(run.stats.candidates).toBe(candidates.count)
    }
  })

  it.each([['tube(8)', () => tube(8)], ['cube(8)', () => cube(8)], ['blobSmall', blobSmall]] as const)(
    '%s with nothing filled: snapshot 0 has every point bit for bit on a vertex of the model', async (_, make) => {
      const input = make(), vertices = new Set<string>()
      for (let v = 0; v < input.positions.length; v += 3) vertices.add(input.positions.subarray(v, v + 3).join())
      for (const density of [1, 30, 100]) {
        const { all, info } = await finish(input, { density, fillGaps: false }), { mesh, stats } = all[0]
        expect([stats.candidates, stats.filled]).toEqual([info.vertices, 0])
        const own = new Set<string>()
        for (let i = 0; i < stats.points; i++) own.add(mesh.points.subarray(i * 3, i * 3 + 3).join())
        expect(own.size).toBe(stats.points)
        expect([...own].every(point => vertices.has(point))).toBe(true)
      }
    })
})

describe('3: a cancelled run still answers', () => {
  let session: Session, whole: SnapshotEvent[]
  const CANCELLED = { stopped: 'cancelled', quads: 0, vertices: 0, added: 0, regular: 0, sineMean: 0, weak: 0, folded: 0, dropped: 0, splitParts: 0 }
  const ready = async (): Promise<void> => {
    if (session) return
    session = createSession()
    await session.loadSource(blob())
    whole = await snapshotsOf(session)
  }

  it('with the cloud as it was, marked as cancelled, without quads', async () => {
    await ready()
    const seen = await snapshotsOf(session, {}, event => event.kind === 'snapshot')
    expect(seen.map(e => [e.pass, e.final])).toEqual([[0, false], [0, true]])
    expect(seen[1].stats).toMatchObject({ ...CANCELLED, passes: 0, points: 12289 })
    expect(seen[1].mesh).toEqual(seen[0].mesh)
    expect(seen[1].mesh.quads).toHaveLength(0)
    expect(session.current()).toEqual({ mesh: seen[1].mesh, stats: seen[1].stats })
  })

  it('also when it was cancelled before it began', async () => {
    await ready()
    const seen: SnapshotEvent[] = []
    for await (const event of session.run(makeParams(), NONE, { cancelled: true })) if (event.kind === 'snapshot') seen.push(event)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ final: true, pass: 0, stats: { ...CANCELLED, points: 12289 } })
    expect(seen[0].mesh).toEqual(whole[0].mesh)
  })

  it('while the rows are planned, and between two rounds', async () => {
    await ready()
    const planning = await snapshotsOf(session, {}, event => event.kind === 'progress' && event.stage === 'Planning Rows')
    expect(planning.map(e => [e.pass, e.final])).toEqual([[0, false], [0, true]])
    expect(planning[1].stats).toMatchObject(CANCELLED)
    expect(planning[1].mesh).toEqual(whole[0].mesh)
    const settling = await snapshotsOf(session, {}, event => event.kind === 'snapshot' && event.pass === 5)
    expect(settling.map(e => e.pass)).toEqual([0, 1, 2, 3, 4, 5, 5])
    expect(settling.at(-1)).toMatchObject({ final: true, stats: { ...CANCELLED, passes: 5, points: 12289 } })
    expect(settling.at(-1)!.mesh).toEqual(whole[5].mesh)
  })

  it('and while the cubes are joined: the cloud at rest, and no quads', async () => {
    await ready()
    let joining = 0
    const seen = await snapshotsOf(session, {}, event => event.kind === 'progress' && event.stage === 'Joining into Quads' && joining++ === 0)
    expect(joining).toBe(1)
    const last = seen.at(-1)!, result = whole.at(-1)!, cubes = result.stats.points
    expect(seen.filter(e => e.final)).toEqual([last])
    expect(last.stats).toMatchObject({ ...CANCELLED, passes: result.stats.passes, points: cubes })
    expect(last.mesh.quads).toHaveLength(0)
    expect(last.mesh.sizes).toHaveLength(cubes)
    // The cubes are where the whole run has them in its result.
    expect(last.mesh.points).toEqual(result.mesh.points.slice(0, cubes * 3))
    expect(last.mesh.kinds).toEqual(result.mesh.kinds.slice(0, cubes))
  })

  it('and the next run is whole again', async () => {
    await ready()
    const seen = await snapshotsOf(session), last = seen.at(-1)!
    expect(last.stats).toMatchObject({ stopped: 'settled', points: 12289 })
    expect(last.stats.quads).toBeGreaterThan(12000)
    expect(seen.map(e => digest(e.mesh))).toEqual(whole.map(e => digest(e.mesh)))
    session.dispose()
  })
})

describe('4: the count is met', () => {
  it.each(ALL)('%s', name => holds('4', name))

  it('starts at 30% of the vertices of the model', async () => {
    const { stats, info } = await finish(blobSmall())
    expect(info.vertices).toBe(2562)
    expect([stats.candidates, stats.points]).toEqual([2562, 769])
  })

  it('never has less than one point, or more points than there are candidates', async () => {
    expect((await finish(blobSmall(), { density: 0.0001 })).stats.points).toBe(1)
    expect((await finish(blobSmall(), { density: 500 })).stats.points).toBe(2562)
  })

  // The design measured 0.1% and set 0.5% + 2. Measured here over dabs of 4%, 10% and 25% of D with the amounts 1, 0.5,
  // -0.5 and -1: at 30% and at 60% it holds on the blob, the cube and the tube (0.23% off at the most). It does not
  // hold everywhere: a dab of 25% of D puts the count off by up to 0.88% on the blob at 10%, 1.44% on the cube at 10%
  // and 1.30% on the small blob at 30%. Asserted there: 2% + 2.
  it.each([
    ['blob', 30, 0.005, blob], ['cube', 30, 0.005, cube], ['blob', 10, 0.02, blob], ['cube', 10, 0.02, cube], ['blobSmall', 30, 0.02, blobSmall],
  ] as const)('with density paint, %s at a density of %s: the cloud has the sum of the shares of its candidates, within %s of it + 2', async (_, density, within, make) => {
    const input = make(), source = prepareSource(input), session = createSession(), hit = new SurfaceHit(), cache = newCache()
    await session.loadSource(input)
    const dab = (near: number[], radius: number, amount: number): Stroke => {
      source.closest(near[0], near[1], near[2], hit)
      return { id: `a dab of ${amount}, ${radius}% of D wide, near ${near}`, kind: 'density', points: [hit.x, hit.y, hit.z], radius, amount }
    }
    /** The cubes that a run with these strokes starts with: the run is cancelled when it has shown them. */
    const cubes = async (strokes: Stroke[]): Promise<number> => {
      const signal = { cancelled: false }, counts: number[] = []
      for await (const event of session.run(makeParams({ density }), { strokes }, signal)) {
        if (event.kind === 'snapshot') { counts.push(event.stats.points); signal.cancelled = true }
      }
      expect(counts).toEqual([counts[0], counts[0]])
      return counts[0]
    }
    const plain = await cubes([]), places = [[0, 0, 5], [5, 1, 0], [-3, -4, 1]]
    const lists: Stroke[][] = [
      ...places.flatMap(near => [25, 10, 4].flatMap(radius => [1, 0.5, -0.5, -1].map(amount => [dab(near, radius, amount)]))),
      places.map(near => dab(near, 25, 1)), [dab(places[0], 25, 1), dab(places[1], 25, -1), dab(places[2], 10, 0.3)],
    ]
    let most = 0
    for (const strokes of lists) {
      const { sizing, candidates } = contextOf(source, makeParams({ density }), { strokes }, cache)
      let shares = 0
      for (let v = 0; v < candidates.count; v++) shares += sizing.share[v]
      const what = strokes.map(stroke => stroke.id).join('; '), points = await cubes(strokes)
      expect(Math.abs(points - shares), what).toBeLessThanOrEqual(within * shares + 2)
      most = Math.max(most, Math.abs(points - shares) / shares)
      // One dab alone: more cubes than without it where it adds, fewer where it takes away. The narrowest dab on
      // the sparsest cloud may change no cube at all.
      if (strokes.length !== 1) continue
      const { amount, radius } = strokes[0], change = Math.sign(points - plain)
      if (radius > 4) expect(change, what).toBe(Math.sign(amount))
      else expect(change === 0 || change === Math.sign(amount), what).toBe(true)
    }
    // The looser limit is asserted only where the design's own does not hold.
    if (within > 0.005) expect(most).toBeGreaterThan(0.005)
    session.dispose()
  })
})

describe('5: every point is on the surface', () => {
  it.each(ALL)('%s: no row of any snapshot, added vertices too', async name => {
    await holds('5', name)
    // Measured here from the rows as they are streamed, not read from the stats (measured: 3.5e-6 at the worst).
    for (const { off } of (await sweep(name)).runs) expect(off).toBeLessThanOrEqual(ON_SURFACE)
  })
})

describe('6: repeatable', () => {
  it.each(ALL)('%s: the same again on the same session, every snapshot', async name => {
    await holds('6', name)
    const { runs, again } = await sweep(name)
    expect(again).toEqual(runs.find(at(30))!.digests)
  })

  // The nine samples at their default sizes: remesh/context.test.ts, which runs each on two sessions.
  it.each([...SWEPT, 'moebius', 'finOnACube'])('%s: a new session gives what an old one gave, every snapshot', async name => {
    const { runs } = await sweep(name), { all } = await finish(CASES[name].make(), { density: 30 })
    expect(all.map(e => digest(e.mesh))).toEqual(runs.find(at(30))!.digests)
  })

  it('with strokes of every brush: the same again on the same session and on a new one, every snapshot', async () => {
    const input = blobSmall(), source = prepareSource(input), hit = new SurfaceHit()
    const stroke = (kind: Stroke['kind'], from: number[], to: number[], amount: number): Stroke => {
      const points: number[] = []
      for (let k = 0; k <= 12; k++) {
        source.closest(from[0] + ((to[0] - from[0]) * k) / 12, from[1] + ((to[1] - from[1]) * k) / 12, from[2] + ((to[2] - from[2]) * k) / 12, hit)
        points.push(hit.x, hit.y, hit.z)
      }
      return { id: kind + amount, kind, points, radius: 12, amount }
    }
    const strokes = [
      stroke('density', [0, 0, 5], [2, 1, 4], 1), stroke('magnetism', [5, 1, 0], [4, 3, 0], 1),
      stroke('direction', [-3, -4, 1], [-1, -4, 3], 1), stroke('density', [0, 5, 0], [0, 4, 2], -0.6),
    ]
    const digests = async (session: Session, guides = { strokes }): Promise<string[]> => {
      const seen: string[] = []
      for await (const event of session.run(makeParams(), guides)) if (event.kind === 'snapshot') seen.push(digest(event.mesh))
      return seen
    }
    const one = createSession(), other = createSession()
    await one.loadSource(input)
    await other.loadSource(input)
    const first = await digests(one), plain = await digests(one, NONE), again = await digests(one), fresh = await digests(other)
    expect(again).toEqual(first)
    expect(fresh).toEqual(first)
    // The strokes are part of what is run: without them the result is another, and every brush has a say in it.
    expect(first.at(-1)).not.toBe(plain.at(-1))
    const results = new Set([first.at(-1), plain.at(-1)])
    for (const k of strokes.keys()) results.add((await digests(other, { strokes: strokes.filter((_, i) => i !== k) })).at(-1))
    expect(results.size).toBe(2 + strokes.length)
    one.dispose()
    other.dispose()
  })
})

describe('7: any scale', () => {
  it.each(SWEPT)('%s 1,024 times as large gives the same result, bit for bit', async name => {
    const input = CASES[name].make(), a = await finish(input), b = await finish(placed(input, SCALE))
    expect(b.info.diagonal).toBe(a.info.diagonal * SCALE)
    expect(b.all.map(e => e.pass)).toEqual(a.all.map(e => e.pass))
    for (const [i, { mesh }] of b.all.entries()) {
      const small = a.all[i].mesh
      expect(mesh.points.map(x => x / SCALE)).toEqual(small.points)
      expect(mesh.sizes.map(x => x / SCALE)).toEqual(small.sizes)
      expect([mesh.normals, mesh.axes, mesh.kinds, mesh.quads]).toEqual([small.normals, small.axes, small.kinds, small.quads])
    }
    const lengths = (s: Stats): number[] => [s.points, s.vertices, s.quads, s.added, s.regular, s.sineMean, s.weak, s.folded, s.distMax, s.travelMean]
    expect(lengths(b.stats)).toEqual(lengths(a.stats))
  })

  it.each(SAMPLES)('%s 1,024 times as large and far from the origin starts on the same vertices', name => {
    const start = (input: SourceInput): { origins: Uint32Array; candidates: number } => {
      const ctx = contextOf(prepareSource(input), makeParams()), cloud = new Cloud()
      seed(ctx, cloud)
      return { origins: cloud.origins.slice(0, cloud.count), candidates: ctx.candidates.count }
    }
    const input = TEST_MESHES[name as keyof typeof TEST_MESHES]()
    const a = start(input), b = start(placed(input, SCALE, FAR))
    expect(b.candidates).toBe(a.candidates)
    expect(b.origins).toEqual(a.origins)
  })

  // The rows of the moved model are not those of the model: its float32 coordinates are rounded elsewhere, and one
  // yes or no that falls the other way in the plan gives other rows. It is a mesh of the same kind. In points of a
  // hundred, measured: blobSmall regular -3.2, sineMean -1.4, weak +1.3, added +1.0; the blob -0.4, 0.0, 0.0, +0.4.
  it.each([['blobSmall', 4, blobSmall], ['blob', 2, blob]] as const)(
    '%s 1,024 times as large and far from the origin gives as many cubes on the same vertices, and a mesh as good within %s points',
    async (_, points, make) => {
      const a = await finish(make()), b = await finish(placed(make(), SCALE, FAR))
      expect([b.stats.candidates, b.stats.points]).toEqual([a.stats.candidates, a.stats.points])
      // The start: the same vertices, as near as a float32 holds them that far out.
      const first = a.all[0].mesh.points, moved = b.all[0].mesh.points
      let worst = 0
      for (let i = 0; i < first.length; i++) worst = Math.max(worst, Math.abs((moved[i] - FAR[i % 3]) / SCALE - first[i]))
      expect(worst / a.info.diagonal).toBeLessThan(1e-6)
      expect(b.stats.stopped).toBe('settled')
      expect(b.stats.distMax).toBeLessThanOrEqual(ON_SURFACE)
      expect(b.stats.folded).toBe(0)
      const figures = (s: Stats): number[] => [s.regular, s.sineMean, s.weak, s.added / s.vertices].map(x => x * 100)
      const [mine, theirs] = [figures(a.stats), figures(b.stats)]
      for (const [k, figure] of mine.entries()) expect(Math.abs(theirs[k] - figure)).toBeLessThan(points)
    })
})

// The whole runs and the waits between their events: remesh/speed.test.ts.
describe('8: speed', () => {
  it('the blob is prepared in time', async () => {
    // Three times the design's limit: the machine is shared. The bench judges at the limit itself.
    const { info } = await sweep('blob')
    expect(info.triangles).toBeGreaterThan(SPEED.triangles)
    expect(info.prepareMs).toBeLessThan(3 * SPEED.prepareMs)
  })
})

describe('9: quads only', () => {
  it.each(ALL)('%s', async name => {
    await holds('9', name)
    for (const { run } of (await sweep(name)).runs) {
      expect(quadsOnlyFaults(run)).toEqual([])
      expect(run.mesh!.corners).toBe(run.stats.quads * 4)
      expect(run.stats.dropped).toBe(0)
    }
  })
})

describe("10: the model's surface", () => {
  // Three runs have quads that face along none of the model's normals under their middle, each with a dot product of
  // exactly 0 and none below: where there are too few cubes for the rows of an edge, a quad lies across it next to a
  // corner, and its middle is nearest to the third face of that corner.
  const ACROSS: Record<string, Record<number, string>> = {
    'cube(8)': { 10: '2 of 48 quads face against the model' },
    twoCubesOnAnEdge: { 10: '4 of 42 quads face against the model' },
    tetrahedron: { 1: '1 of 19 quads face against the model' },
  }

  it.each([...IN_THE_SWEEP, ...AWKWARD_NAMES])('%s: the parts, borders and Euler numbers of the model, faces turned as its faces', async name => {
    const { runs, model, results } = await sweep(name), across = ACROSS[name] ?? {}
    for (const { run } of runs) {
      const density = run.params.density
      expect(surfaceFaults(run, model), `at ${density}%`).toEqual(across[density] ? [across[density]] : [])
      if (across[density]) expect(Math.abs(run.mesh!.facing!.least)).toBeLessThan(1e-6)
      // The surface is the model's, counted here once more: nothing is cut, nothing is closed.
      const { surface } = run.mesh!
      expect([surface.parts, surface.borderLoops, surface.euler]).toEqual([model.surface.parts, model.surface.borderLoops, model.surface.euler])
      expect([surface.edges.more, surface.directedTwice, surface.manyFans, surface.repeated]).toEqual([0, 0, 0, 0])
      if (model.surface.borderLoops === 0) expect(surface.edges.one).toBe(0)
    }
    const item = results.find(r => r.id === '10')!
    expect(item.status).toBe(Object.keys(across).length ? 'fail' : 'pass')
  })

  it.each(BARE)('%s: the parts, borders and Euler numbers of the model', async name => {
    const { runs, model } = await sweep(name)
    for (const { run } of runs) {
      const { surface } = run.mesh!
      expect([surface.parts, surface.borderLoops, surface.euler]).toEqual([model.surface.parts, model.surface.borderLoops, model.surface.euler])
      expect([surface.edges.more, surface.directedTwice, surface.manyFans, surface.repeated]).toEqual([0, 0, 0, 0])
    }
  })

  it('a closed model keeps its volume, more of it the more cubes there are', async () => {
    for (const name of ['blobSmall', 'cube(8)', 'torus(default)']) {
      const { runs, model } = await sweep(name)
      // Measured: 0.685 (the torus at 1%) to 1.000; at 100% 0.999 to 1.000.
      const kept = runs.map(({ run }) => run.mesh!.volume / model.volume)
      expect(kept.every(share => share > 0.6 && share < 1.01)).toBe(true)
      expect(Math.abs(kept.at(-1)! - 1)).toBeLessThan(0.005)
    }
  })
})

describe('11: no folded quads', () => {
  it.each(IN_THE_SWEEP)('%s', async name => {
    await holds('11', name)
    for (const { run } of (await sweep(name)).runs) {
      // The spikes may have a few (measured: none here, 1 of 5,861 when the model lies far from the origin).
      const allowed = name === FOLDED.name ? Math.floor(FOLDED.share * run.stats.quads) : 0
      expect(run.stats.folded).toBeLessThanOrEqual(allowed)
    }
  })

  it.each(AWKWARD_NAMES)('%s: none from 10% up; at 1% one at most', async name => {
    for (const { run } of (await sweep(name)).runs) {
      expect(run.stats.folded, `at ${run.params.density}%`).toBeLessThanOrEqual(run.params.density < 10 ? 1 : 0)
    }
  })
})

describe('11, outside the item: where folded quads remain', () => {
  it('the tube with nothing filled, whose cubes at 1% and 10% are wider than its wall is thick', async () => {
    // Measured: 1 of 137 at 1%, 4 of 1,090 at 10% (5 before a pair that would fold weighed -1), none at 30%.
    const session = createSession()
    await session.loadSource(tube())
    const folded: number[][] = []
    for (const density of [1, 10, 30]) {
      const { stats } = (await snapshotsOf(session, { density, fillGaps: false })).at(-1)!
      folded.push([stats.folded, stats.quads])
    }
    session.dispose()
    expect(folded).toEqual([[1, 137], [4, 1090], [0, folded[2][1]]])
  })
})

// The limits of every sample, and the blob at 10% and 60%: quality.test.ts.
describe('12: quality at 30%', () => {
  it.each([...SAMPLES, 'blobSmall'])('%s: the judge of the sweep finds it within its limits', name => holds('12', name))
})

describe('13: the cloud comes to rest', () => {
  // Measured: 53 rounds at the most (blobSmall at 10%).
  it.each(ALL)('%s: every run of the sweep ends at rest, within 8 + 56 rounds', async name => {
    await holds('13', name)
    for (const { run } of (await sweep(name)).runs) {
      expect(run.stats.stopped, `at ${run.params.density}%`).toBe('settled')
      expect(run.stats.passes, `at ${run.params.density}%`).toBeLessThanOrEqual(8 + 56)
    }
  })
})

describe("14: at 100% the result is the model's vertices", () => {
  it.each([...IN_THE_SWEEP, ...AWKWARD_NAMES])('%s', async name => {
    await holds('14', name)
    const { runs, model } = await sweep(name), { run, first } = runs.find(at(100))!
    expect(run.moved).toBe(0)
    expect(run.stats).toMatchObject({ points: run.stats.candidates, onVertex: 1, travelMax: 0, passes: 1, dropped: 0 })
    expect(run.events.map(e => e.pass)).toEqual([0, 1])
    expect(first.kinds.every(kind => kind === KIND.HELD)).toBe(true)
    expect(quadsOnlyFaults(run)).toEqual([])
    expect(surfaceFaults(run, model)).toEqual([])
  })

  it.each(BARE)('%s: every cube stays on its vertex', async name => {
    // A model of one triangle, or of three, cannot be quads on its own vertices alone: one vertex is added.
    const { run } = (await sweep(name)).runs.find(at(100))!
    expect(run.moved).toBe(0)
    expect(run.stats).toMatchObject({ points: run.stats.candidates, onVertex: 1, travelMax: 0, passes: 1, dropped: 0 })
    expect(run.stats.added).toBeLessThanOrEqual(1)
  })

  it.each(SAMPLES)('%s: no vertex is added, and the quads are regular', async name => {
    const { run } = (await sweep(name)).runs.find(at(100))!
    expect(run.stats.added).toBe(0)
    // Measured: 0.967 on the blob, 0.989 to 1.000 on the others.
    expect(run.stats.regular).toBeGreaterThan(name === 'blob' ? 0.95 : 0.98)
  })
})
