// Fill Long Gaps on the page: the tube sample has long faces without a vertex, the blob has none (docs/DESIGN.md,
// section 5, item 18).
import { afterAll, beforeAll, expect, it } from 'vitest'
import { makeParams } from '../../src/engine/defaults'
import { expectedPoints } from '../../src/engine/invariants'
import { contextOf } from '../../src/engine/remesh/context'
import { prepareSource } from '../../src/engine/source'
import { TUBE, tube } from '../../src/engine/testmeshes'
import type { Vec3 } from '../../src/engine/types'
import { rowsOf, startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

/** The stretch of the tube between its dense ends, where the model has no vertex: |z| below this. */
const BARE = TUBE.length / 2 - TUBE.collar
/** The vertices of the tube, and with them the ones that the engine fills into its long gaps. */
const MODEL = tube().positions
const { candidates: ALL } = contextOf(prepareSource(tube()), makeParams())
const FILLED = ALL.positions.subarray(0, ALL.count * 3)

it('fills the long faces of the tube with vertices that the cloud starts on, and leaves them bare when switched off', () =>
  app.open('gaps', async page => {
    const source = await page.loadSample('tube')
    expect(MODEL).toHaveLength(source.vertices * 3)
    const inBare = (rows: string[]): number => rows.filter(row => Math.abs(Number(row.split(',')[2])) < BARE - 0.01).length
    expect(inBare(rowsOf(MODEL))).toBe(0)

    // On, as it is when a model is loaded: vertices are filled in, and the cloud starts on them too.
    const on = await page.run()
    expect(on).toMatchObject({ stopped: 'settled', candidates: FILLED.length / 3, filled: (FILLED.length - MODEL.length) / 3 })
    expect(on.filled).toBeGreaterThan(source.vertices)
    expect(on.points).toBe(expectedPoints(on.candidates, 30))
    const candidates = new Set(rowsOf(FILLED)), started = rowsOf((await page.snapshot('start'))!.points)
    expect(started).toHaveLength(on.points)
    expect(started.filter(row => !candidates.has(row))).toEqual([])
    expect(new Set(started).size).toBe(started.length)
    expect(inBare(started)).toBeGreaterThan(on.points / 2)
    expect((await page.snapshot('result'))!.quads.length).toBe(on.quads * 4)
    await page.screenshot('gaps-filled')

    // Off: the candidates are the vertices of the model, and no cube starts between the ends.
    const off = await page.runAfter(() => page.setParams({ fillGaps: false }), 'the run that the switch starts')
    expect(off).toMatchObject({ stopped: 'settled', candidates: source.vertices, filled: 0 })
    expect(off.points).toBe(expectedPoints(source.vertices, 30))
    const vertices = new Set(rowsOf(MODEL)), bare = rowsOf((await page.snapshot('start'))!.points)
    expect(bare).toHaveLength(off.points)
    expect(bare.filter(row => !vertices.has(row))).toEqual([])
    expect(inBare(bare)).toBe(0)
    expect(off.quads).toBeGreaterThan(0)
    expect((await page.snapshot('result'))!.quads.length).toBe(off.quads * 4)
    await page.screenshot('gaps-not-filled')

    // And on again gives what it gave.
    const again = await page.runAfter(() => page.setParams({ fillGaps: true }), 'the run that the switch starts')
    expect([again.candidates, again.filled, again.points, again.quads]).toEqual([on.candidates, on.filled, on.points, on.quads])
  }))

it('changes nothing on the blob, which has no long gap', () => app.open('gaps-blob', async page => {
  const source = await page.loadSample('blob')
  const on = await page.run()
  expect(on).toMatchObject({ stopped: 'settled', candidates: source.vertices, filled: 0 })
  const off = await page.runAfter(() => page.setParams({ fillGaps: false }), 'the run that the switch starts')
  expect(off).toMatchObject({ stopped: 'settled', candidates: source.vertices, filled: 0 })
  expect([off.points, off.quads]).toEqual([on.points, on.quads])
  expect(on.points).toBe(expectedPoints(source.vertices, 30))
}))

it('takes density paint on the filled vertices of a long face', () => app.open('gaps-paint', async page => {
  const source = await page.loadSample('tube')
  const before = await page.run()
  // The middle of the long face at x = outer, and the candidates of that face within a third of the brush of it.
  const middle: Vec3 = [TUBE.outer, 0, 0], radius = 10
  const near = ((radius / 100) * source.diagonal) / 3
  const there = (points: Float32Array): number => {
    let count = 0
    for (let i = 0; i < points.length; i += 3) {
      if (points[i] === TUBE.outer && Math.hypot(points[i + 1], points[i + 2]) < near) count++
    }
    return count
  }
  const candidates = there(FILLED)
  expect(candidates).toBeGreaterThan(50)
  const thin = there((await page.snapshot('start'))!.points)
  expect(thin).toBeLessThan(candidates * 0.45)

  const at = await page.project(middle)
  await page.setTool('density')
  await page.setBrush({ radius, strength: 1 })
  const after = await page.runAfter(() => page.click(at), 'the run that the dab starts')
  await page.pointerAway()
  const strokes = await page.strokes()
  expect(strokes).toHaveLength(1)
  expect(strokes[0]).toMatchObject({ kind: 'density', radius, amount: 1 })
  expect(strokes[0].points).toHaveLength(3)
  expect(Math.hypot(strokes[0].points[0] - middle[0], strokes[0].points[1], strokes[0].points[2])).toBeLessThan(0.01)

  // Under the dab the cloud now starts on nearly every candidate, filled ones all of them.
  expect(there((await page.snapshot('start'))!.points)).toBeGreaterThanOrEqual(candidates * 0.85)
  expect(after.points).toBeGreaterThan(before.points)
  expect(after).toMatchObject({ stopped: 'settled', candidates: before.candidates })
  expect(await page.paintAt(middle)).toBeGreaterThan(0.9)
  await page.screenshot('gaps-paint')
}))
