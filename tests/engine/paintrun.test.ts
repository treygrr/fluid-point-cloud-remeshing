// What the three brushes do to a whole run: docs/DESIGN.md, section 5, items 15, 16, 17 and 19. Every run here is a
// run of createSession() as the page makes it, with the strokes the item names. What a stroke does to the fields alone
// is in remesh/paint.test.ts, and to the start of the cloud alone in remesh/cloud.test.ts.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../src/engine/defaults'
import { modelFacts, quadsOnlyFaults, surfaceFaults, type ModelFacts, type SweepRun } from '../../src/engine/invariants'
import { KIND } from '../../src/engine/remesh/contract'
import { blob, cube, tube, TUBE } from '../../src/engine/testmeshes'
import type { Guides, PaintKind, PaintValues, Snapshot, Stroke, Vec3 } from '../../src/engine/types'
import {
  candidatesOf, dab, digestsOf, distance, line, NONE, onModel, open, pickedIn, quadEdges, recorded, rowsNear, sameRow,
  snapshotsOf, type Opened, type SnapshotEvent,
} from './runs'

/** A value made once, when it is first asked for. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null
  return () => (made ??= { value: make() }).value
}
/** Runs by name: each is made once and shared by the tests that look at it. */
function shared<T>(): (name: string, make: () => Promise<T>) => Promise<T> {
  const made = new Map<string, Promise<T>>()
  return (name, make) => {
    if (!made.has(name)) made.set(name, make())
    return made.get(name)!
  }
}
interface Run { seen: SnapshotEvent[]; run: SweepRun }
const last = ({ seen }: Run): SnapshotEvent => seen.at(-1)!

/** Items 9 to 11 on a run: quads only, the surface of the model, no folded quad; and it came to rest. */
function expectSound({ run }: Run, model: ModelFacts): void {
  expect(run.stats.stopped).toBe('settled')
  expect(quadsOnlyFaults(run)).toEqual([])
  expect(surfaceFaults(run, model)).toEqual([])
  expect(run.stats.folded).toBe(0)
}

// ---- The blob at 30%, one dab of 10% of D ------------------------------------------------------------------------

const RADIUS = 10
const theBlob = once(async () => {
  const opened = await open(blob()), model = modelFacts(opened.source)
  const candidates = candidatesOf(opened.source), plain = await recorded(opened)
  return { opened, model, candidates, plain, base: pickedIn(candidates, plain.seen[0]), r: (RADIUS / 100) * opened.info.diagonal }
})
const blobRuns = shared<Run>()
/** The run of the blob with these strokes: `what` names them. */
async function painted(what: string, strokes: (at: Vec3) => Stroke[], near: Vec3): Promise<Run & { at: Vec3 }> {
  const { opened } = await theBlob(), at = onModel(opened.source, near).point
  return { ...(await blobRuns(`${what} near ${near}`, () => recorded(opened, {}, { strokes: strokes(at) }))), at }
}
/** Two places on the blob: where its surface is nearest to these points. */
const PLACES: Vec3[] = [[2, 0, 0], [0.3, -2, 0.4]]

describe('15: a density stroke', () => {
  const more = (near: Vec3) => painted('density +1', at => [dab('density', at, 1, RADIUS)], near)
  const less = (near: Vec3) => painted('density -1', at => [dab('density', at, -1, RADIUS)], near)

  /** Of the candidates within a third of the radius, the part that the cloud starts on; and the candidates beyond
   *  the radius that the stroke changed between picked and not picked. */
  async function atTheStart({ seen, at }: Run & { at: Vec3 }): Promise<{ middle: number; taken: number; changedBeyond: number }> {
    const { candidates, base, r } = await theBlob(), on = pickedIn(candidates, seen[0])
    let middle = 0, taken = 0, changedBeyond = 0
    for (let v = 0; v < candidates.count; v++) {
      const d = distance(candidates.positions, v, at)
      if (d < r / 3) { middle++; taken += on[v] }
      if (d > r && on[v] !== base[v]) changedBeyond++
    }
    return { middle, taken: taken / middle, changedBeyond }
  }

  // Measured: the cloud starts on 89.3% and 95.9% of the candidates in the middle (30% without the stroke); the
  // result has 326 and 227 vertices within half the radius, against 120 and 89 without the stroke.
  it.each(PLACES)('+1 near (%s, %s, %s): the cloud starts on nearly every vertex under it, and the result has twice the vertices there', async (...near) => {
    const { plain, r } = await theBlob(), run = await more(near), start = await atTheStart(run)
    expect(start.middle).toBeGreaterThan(50)
    expect(start.taken).toBeGreaterThanOrEqual(0.85)
    expect(start.changedBeyond).toBe(0)
    expect(run.run.stats.points).toBeGreaterThan(plain.run.stats.points)
    const before = rowsNear(last(plain).mesh, run.at, r / 2).length, now = rowsNear(last(run).mesh, run.at, r / 2).length
    expect(before).toBeGreaterThan(40)
    expect(now).toBeGreaterThanOrEqual(2 * before)
    expectSound(run, (await theBlob()).model)
  })

  // Measured: the cloud starts on 2.8% and 3.3% of the candidates in the middle; the result has 29 and 19 vertices
  // within half the radius, against 120 and 89.
  it.each(PLACES)('-1 near (%s, %s, %s): the cloud starts on hardly a vertex under it, and the result has half the vertices there', async (...near) => {
    const { plain, r } = await theBlob(), run = await less(near), start = await atTheStart(run)
    expect(start.taken).toBeLessThanOrEqual(0.12)
    expect(start.changedBeyond).toBe(0)
    expect(run.run.stats.points).toBeLessThan(plain.run.stats.points)
    const before = rowsNear(last(plain).mesh, run.at, r / 2).length, now = rowsNear(last(run).mesh, run.at, r / 2).length
    expect(now).toBeLessThanOrEqual(before / 2)
    expectSound(run, (await theBlob()).model)
  })

  it('+1 and then -1 over the same point gives the bits of the run without strokes, every snapshot', async () => {
    const { plain } = await theBlob()
    const both = await painted('density +1 -1', at => [dab('density', at, 1, RADIUS), dab('density', at, -1, RADIUS)], PLACES[0])
    expect(digestsOf(both.seen)).toEqual(digestsOf(plain.seen))
    // And the stroke alone does not: the bits are those of another cloud.
    expect(digestsOf((await more(PLACES[0])).seen)[0]).not.toBe(digestsOf(plain.seen)[0])
  })
})

describe('16: a magnetism stroke', () => {
  const hold = (near: Vec3) => painted('magnetism +1', at => [dab('magnetism', at, 1, RADIUS)], near)

  // Measured: 116 and 86 cubes start within half the radius, all of them held and still; 138 and 99 are held in all,
  // the others at the rim, where the paint is still half of full.
  it.each(PLACES)('+1 near (%s, %s, %s): every cube that starts under it is held, and rests bit for bit on its vertex', async (...near) => {
    const { plain, model, r } = await theBlob(), run = await hold(near), { at } = run
    const first = run.seen[0].mesh, result = last(run), cubes = result.stats.points
    // The cloud starts as it does without the stroke: magnetism moves no cube to another vertex.
    expect(first.points).toEqual(plain.seen[0].mesh.points)
    const under = rowsNear(first, at, 0.5 * r, cubes)
    expect(under.length).toBeGreaterThan(40)
    for (const snapshot of [first, result.mesh]) expect(under.filter(i => snapshot.kinds[i] !== KIND.HELD)).toEqual([])
    expect(under.filter(i => !sameRow(first, result.mesh, i))).toEqual([])
    // The stats count the held cubes: those, and the ones at the rim of the paint. None is held further out than
    // where the paint is half of full (0.54 of the radius), and every held cube is still.
    const held: number[] = []
    for (let i = 0; i < cubes; i++) if (result.mesh.kinds[i] === KIND.HELD) held.push(i)
    expect(result.stats.held).toBe(held.length)
    expect(held.length).toBeGreaterThanOrEqual(under.length)
    expect(held.filter(i => distance(first.points, i, at) > 0.56 * r)).toEqual([])
    expect(held.filter(i => !sameRow(first, result.mesh, i))).toEqual([])
    expect(plain.run.stats.held).toBe(0)
    expectSound(run, model)
  })

  // Measured: every figure of the mesh within 0.3 points of the run without strokes.
  it('-1: a run that is sound and comes to rest, and is not the run without strokes', async () => {
    const { plain, model } = await theBlob()
    const run = await painted('magnetism -1', at => [dab('magnetism', at, -1, RADIUS)], PLACES[0])
    expectSound(run, model)
    expect(run.run.stats.held).toBe(0)
    // The start is the same cloud; what differs is where it comes to rest.
    expect(run.seen[0].mesh.points).toEqual(plain.seen[0].mesh.points)
    expect(run.run.digest).not.toBe(plain.run.digest)
    expect(Math.abs(run.run.stats.regular - plain.run.stats.regular)).toBeLessThan(0.02)
  })

  it('+1 and then -1 over the same point gives the bits of the run without strokes, every snapshot', async () => {
    const { plain } = await theBlob()
    const both = await painted('magnetism +1 -1', at => [dab('magnetism', at, 1, RADIUS), dab('magnetism', at, -1, RADIUS)], PLACES[0])
    expect(digestsOf(both.seen)).toEqual(digestsOf(plain.seen))
    expect((await hold(PLACES[0])).run.digest).not.toBe(plain.run.digest)
  })
})

// ---- The cube at 30%, one stroke across its top face -------------------------------------------------------------

describe('17: a direction stroke', () => {
  // Across the middle of the top face, along its diagonal.
  const FROM: Vec3 = [-0.6, -0.6, 1], TO: Vec3 = [0.6, 0.6, 1]
  const theCube = once(async () => {
    const opened = await open(cube())
    return { opened, model: modelFacts(opened.source), plain: await recorded(opened), r: (RADIUS / 100) * opened.info.diagonal }
  })
  const cubeRuns = shared<Run>()
  const stroked = async (what: string, strokes: Stroke[]): Promise<Run> => {
    const { opened } = await theCube()
    return cubeRuns(what, () => recorded(opened, {}, { strokes }))
  }
  const along = (): Promise<Run> => stroked('along', [line('direction', FROM, TO, 1, RADIUS)])

  /** Of the quad edges with both ends nearer than `reach` to the middle third of the stroke: how many, and the mean
   *  of their angles to the stroke in degrees, folded into 0 to 45. */
  function angleToStroke(mesh: Snapshot, reach: number): { edges: number; mean: number } {
    const p = mesh.points, way = TO.map((x, c) => x - FROM[c]), length = Math.hypot(...way), u = way.map(x => x / length)
    const start = FROM.map((x, c) => x + way[c] / 3)
    const toMiddleThird = (i: number): number => {
      const w = [p[i * 3] - start[0], p[i * 3 + 1] - start[1], p[i * 3 + 2] - start[2]]
      const t = Math.max(0, Math.min(length / 3, w[0] * u[0] + w[1] * u[1] + w[2] * u[2]))
      return Math.hypot(w[0] - t * u[0], w[1] - t * u[1], w[2] - t * u[2])
    }
    let edges = 0, sum = 0
    for (const [i, j, long] of quadEdges(mesh)) {
      if (toMiddleThird(i) >= reach || toMiddleThird(j) >= reach) continue
      const dot = (p[j * 3] - p[i * 3]) * u[0] + (p[j * 3 + 1] - p[i * 3 + 1]) * u[1] + (p[j * 3 + 2] - p[i * 3 + 2]) * u[2]
      const degrees = (Math.acos(Math.min(1, Math.abs(dot) / long)) * 180) / Math.PI
      sum += degrees > 45 ? 90 - degrees : degrees
      edges++
    }
    return { edges, mean: sum / edges }
  }

  // Measured: 10.29 degrees over 49 edges with the stroke, 44.91 without it.
  it('turns the rows under it: the edges there run along the stroke or across it, within 15 degrees in the mean', async () => {
    const { plain, model, r } = await theCube(), run = await along()
    const under = angleToStroke(last(run).mesh, r / 2), without = angleToStroke(last(plain).mesh, r / 2)
    expect(under.edges).toBeGreaterThan(20)
    expect(without.edges).toBeGreaterThan(20)
    expect(under.mean).toBeLessThanOrEqual(15)
    // Without the stroke the rows run along the edges of the cube: half a quarter turn off the diagonal.
    expect(without.mean).toBeGreaterThan(35)
    expectSound(run, model)
    expect(run.run.stats.points).toBe(plain.run.stats.points)
    expect(run.seen[0].mesh.points).toEqual(plain.seen[0].mesh.points)
  })

  // Measured: 10.29 degrees there and back, as one way.
  it('drawn there and back it turns them the same way, within 3 degrees', async () => {
    const { r } = await theCube(), there = line('direction', FROM, TO, 1, RADIUS), back = line('direction', TO, FROM, 1, RADIUS)
    const run = await stroked('there and back', [{ ...there, points: [...there.points, ...back.points] }])
    const both = angleToStroke(last(run).mesh, r / 2), one = angleToStroke(last(await along()).mesh, r / 2)
    expect(both.edges).toBeGreaterThan(20)
    expect(Math.abs(both.mean - one.mean)).toBeLessThanOrEqual(3)
    expect(both.mean).toBeLessThanOrEqual(15)
  })

  it('the same stroke with the amount -1 takes it away again: the bits of the run without strokes, every snapshot', async () => {
    const { plain } = await theCube()
    const run = await stroked('laid and erased', [line('direction', FROM, TO, 1, RADIUS), line('direction', FROM, TO, -1, RADIUS)])
    expect(digestsOf(run.seen)).toEqual(digestsOf(plain.seen))
    expect((await along()).run.digest).not.toBe(plain.run.digest)
  })
})

// ---- The tube with nothing filled, paint in the middle of a long face ------------------------------------------

describe('19: paint is seen, also where there are no vertices', () => {
  // The middle of the outer face at +x: 2.2 units from the nearest vertex of the model. The brush is 4% of D wide.
  const AT: Vec3 = [TUBE.outer, 0.11, 0.3], BARE = { fillGaps: false }, WIDTH = 4
  const ALONG: [Vec3, Vec3] = [[TUBE.outer, 0.0137, -0.5], [TUBE.outer, 0.0137, 0.5]]
  const strokeOf = (kind: PaintKind): Stroke =>
    kind === 'direction' ? line('direction', ALONG[0], ALONG[1], 1, WIDTH, 40) : dab(kind, AT, 1, WIDTH)
  const theTube = once(() => open(tube()))
  const onInnerWall = (p: ArrayLike<number>, v: number): boolean =>
    Math.max(Math.abs(p[v * 3]), Math.abs(p[v * 3 + 1])) < TUBE.inner + 1e-3 && Math.abs(p[v * 3 + 2]) < TUBE.length / 2 - 1e-3
  /** How far vertex `v` is from the stroke: from the dab, or from the line. */
  const fromStroke = (kind: PaintKind, p: ArrayLike<number>, v: number): number =>
    kind === 'direction'
      ? Math.hypot(p[v * 3] - ALONG[0][0], p[v * 3 + 1] - ALONG[0][1], p[v * 3 + 2] - Math.max(ALONG[0][2], Math.min(ALONG[1][2], p[v * 3 + 2])))
      : distance(p, v, AT)

  /** What is asked of the answer: seen under the stroke, nothing beyond the radius, nothing on the inner wall. */
  function expectSeen({ session, info }: Opened, kind: PaintKind, values: PaintValues): void {
    const { positions: p } = session.paintSurface()!, r = (WIDTH / 100) * info.diagonal, vertices = p.length / 3
    expect(values.kind).toBe(kind)
    expect(values.values).toHaveLength(vertices)
    expect(values.directions).toHaveLength(kind === 'direction' ? vertices * 3 : 0)
    let strong = 0, beyond = 0, inner = 0, innerInReach = 0, offTheStroke = 0
    for (let v = 0; v < vertices; v++) {
      const d = fromStroke(kind, p, v), value = values.values[v]
      if (value > 0.5) strong++
      if (d >= r && value !== 0) beyond++
      if (onInnerWall(p, v)) {
        if (value !== 0) inner++
        if (d < r) innerInReach++
      }
      if (kind !== 'direction' || value <= 0.5) continue
      // Along the tube, or a quarter turn from it: the direction has no component across both.
      const z = Math.abs(values.directions[v * 3 + 2]), degrees = (Math.acos(Math.min(1, z)) * 180) / Math.PI
      if (Math.min(degrees, 90 - degrees) > 5) offTheStroke++
    }
    // Measured: 61 vertices above a half under a dab, 196 painted at all, 184 of the inner wall in reach and none of
    // them painted. Under the stroke 339 above a half, their directions 0.000 degrees off it, 773 of the inner wall
    // in reach.
    expect(strong).toBeGreaterThanOrEqual(20)
    expect([beyond, inner, offTheStroke]).toEqual([0, 0, 0])
    expect(innerInReach).toBeGreaterThan(100)
  }

  it.each(['density', 'magnetism', 'direction'] as const)('a %s stroke in the middle of a long face is seen there, not beyond its radius, not on the inner wall', async kind => {
    const opened = await theTube(), guides: Guides = { strokes: [strokeOf(kind)] }
    expect(TUBE.outer - TUBE.inner).toBeLessThan((WIDTH / 100) * opened.info.diagonal)   // the inner wall is in reach
    // No vertex of the model is under the brush: what is seen is seen where the model has none.
    const model = opened.input.positions
    for (let v = 0; v < model.length / 3; v++) expect(fromStroke(kind, model, v)).toBeGreaterThan(1)
    expectSeen(opened, kind, opened.session.paint(kind, guides)!)
    // The other kinds show nothing of it.
    for (const other of ['density', 'magnetism', 'direction'] as const) {
      if (other !== kind) expect(opened.session.paint(other, guides)!.values.every(value => value === 0)).toBe(true)
    }
  })

  it('and it is seen the same during a run with nothing filled, which is not disturbed by the asking', async () => {
    const opened = await theTube(), { session } = opened
    const guides: Guides = { strokes: [strokeOf('density'), strokeOf('magnetism'), strokeOf('direction')] }
    const kinds = ['density', 'magnetism', 'direction'] as const
    const before = kinds.map(kind => session.paint(kind, guides)!)
    const quiet = await snapshotsOf(session, BARE, guides)
    expect(quiet[0].stats).toMatchObject({ candidates: 9728, filled: 0, points: 2918 })
    const asked: SnapshotEvent[] = []
    let events = 0
    for await (const event of session.run(makeParams(BARE), guides)) {
      if (event.kind === 'snapshot') asked.push(event)
      // After every event: as the worker answers a request that comes in the middle of a run.
      const kind = kinds[events++ % 3], answer = session.paint(kind, guides)!
      expect(answer).toEqual(before[kinds.indexOf(kind)])
    }
    expect(events).toBeGreaterThan(asked.length)
    for (const [k, kind] of kinds.entries()) expectSeen(opened, kind, before[k])
    expect(digestsOf(asked)).toEqual(digestsOf(quiet))
    expect(asked.at(-1)!.stats.stopped).toBe('settled')
    // With nothing filled no cube can start or rest where the model has no vertices: the strokes are seen there, and
    // the run is the run without them.
    expect(digestsOf(await snapshotsOf(session, BARE, NONE))).toEqual(digestsOf(quiet))
  })
})
