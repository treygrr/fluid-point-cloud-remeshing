// The brushes with a real mouse: a drag lays a stroke and starts a run, and what is painted is seen in the colour of
// the brush while that brush is in the hand (docs/DESIGN.md, section 5, items 19 and 20).
import { afterAll, beforeAll, expect, it } from 'vitest'
import { expectedPoints } from '../../src/engine/invariants'
import type { PaintKind, Vec3 } from '../../src/engine/types'
import { startApp, type App, type AppPage, type PagePoint, type PageState } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

type Colour = [number, number, number]
/** The colour that each brush paints in where it adds. */
const COLOURS: Record<PaintKind, Colour> = {
  density: [0x35, 0xc4, 0x6a], merge: [0xff, 0xd2, 0x3f], magnetism: [0x4a, 0xa3, 0xff], direction: [0xc7, 0x7d, 0xff],
}
const KINDS = Object.keys(COLOURS) as PaintKind[]
/** The colour of density where the brush took away. */
const TAKEN: Colour = [0xff, 0x54, 0x70]
/** Paint is seen when it moves a pixel this far towards its colour on one channel, of 255. */
const SEEN = 40

/** How far `painted` is from `bare` in the direction of `colour`, on the channel where that is furthest. */
function towards(painted: Colour, bare: Colour, colour: Colour): number {
  return Math.max(...bare.map((value, c) => (painted[c] - value) * Math.sign(colour[c] - value)))
}
/** The largest difference on a channel. */
const apart = (a: Colour, b: Colour): number => Math.max(...a.map((value, c) => Math.abs(value - b[c])))

/** Waits for a result with quads, and gives the state of the page with it. */
async function withQuads(page: AppPage, what: string): Promise<PageState> {
  const state = await page.waitFor(
    s => s.status === 'error' || (s.status === 'done' && (s.stats?.quads ?? 0) > 0), what, 60_000)
  expect(state.error).toBeNull()
  return state
}

/** The pixel at a place with the brush in the hand and with no brush, on the same result. The brush is in the hand
 *  again afterwards. */
async function withAndWithout(page: AppPage, kind: PaintKind, at: PagePoint): Promise<{ painted: Colour; bare: Colour }> {
  const painted = await page.pixel(at)
  await page.setTool(null)
  expect(await page.paintShown()).toBeNull()
  const bare = await page.pixel(at)
  await page.setTool(kind)
  expect(apart(await page.pixel(at), painted)).toBeLessThanOrEqual(2)       // and it is back with the brush
  return { painted, bare }
}

/** The cube with its first result, and a stroke to draw across the face that looks at the eye. */
async function cubeAndStroke(page: AppPage) {
  await page.loadSample('cube')
  const first = await withQuads(page, 'the first result')      // Auto Run is on in a fresh profile
  const box = await page.canvasBox(), x = box.x + box.width / 2, y = box.y + box.height / 2
  const from = { x: x - 70, y }, to = { x: x + 70, y }, under = { x, y }, beside = { x, y: y - 130 }
  const [start, middle, end, other] = await Promise.all([from, under, to, beside].map(async at => {
    const hit = await page.pick(at.x, at.y)
    if (!hit) throw new Error(`Nothing of the cube is at ${at.x}, ${at.y} of the page.`)
    return hit.point
  }))
  expect(other[2]).toBeCloseTo(1, 5)             // beside the stroke, on the same face
  return { first: first.stats!, diagonal: first.source!.diagonal, from, to, under, beside, start, middle, end }
}

it.each(KINDS)('a drag with the %s brush lays a stroke, starts a run, and is seen in its colour', kind =>
  app.open(`paint-${kind}`, async page => {
    const { first, diagonal, from, to, under, beside, start, middle, end } = await cubeAndStroke(page)
    const before = await page.snapshot('result')

    await page.setTool(kind)
    await page.setBrush({ radius: 4, strength: 1 })
    expect(await page.activeTool()).toBe(kind)
    expect(await page.paintShown()).toMatchObject({ kind, painted: 0 })
    const stats = await page.runAfter(() => page.drag(from, to), 'the run that the stroke starts')
    await page.pointerAway()

    // One stroke, of this brush: from where the mouse was pressed to where it was let go, on the face of the cube
    // at z = 1, with a point at least every quarter of the radius.
    const strokes = await page.strokes()
    expect(strokes).toHaveLength(1)
    expect(strokes[0]).toMatchObject({ kind, radius: 4, amount: 1 })
    const { points } = strokes[0], step = 0.25 * 0.04 * diagonal
    expect(points.length).toBeGreaterThanOrEqual(4 * 3)
    for (let i = 0; i < points.length; i += 3) {
      expect(points[i + 2]).toBeCloseTo(1, 5)
      if (i > 0) expect(Math.hypot(points[i] - points[i - 3], points[i + 1] - points[i - 2])).toBeGreaterThanOrEqual(step)
    }
    expect(Math.hypot(points[0] - start[0], points[1] - start[1])).toBeLessThan(1e-6)
    expect(Math.hypot(points.at(-3)! - end[0], points.at(-2)! - end[1])).toBeLessThan(step)

    // The run took the stroke.
    expect(stats.stopped).toBe('settled')
    expect((await page.snapshot('result'))?.digest).not.toBe(before?.digest)
    if (kind === 'density') expect(stats.points).toBeGreaterThan(first.points)
    if (kind === 'magnetism') expect(stats.held).toBeGreaterThan(0)

    // The paint: under the stroke, in the colour of the brush, and only while the brush is in the hand.
    const shown = await page.paintShown()
    expect(shown).toMatchObject({ kind })
    expect(shown!.painted).toBeGreaterThanOrEqual(20)
    expect(shown!.max).toBeGreaterThan(0.9)
    expect(await page.paintAt(middle)).toBeGreaterThan(0.9)
    await page.screenshot(`paint-${kind}`)
    const on = await withAndWithout(page, kind, under)
    expect(towards(on.painted, on.bare, COLOURS[kind])).toBeGreaterThanOrEqual(SEEN)
    const off = await withAndWithout(page, kind, beside)
    expect(apart(off.painted, off.bare)).toBeLessThanOrEqual(2)
  }))

it.each(['Alt', 'Control', 'Meta'])('a drag with %s held takes the paint away again', key =>
  app.open(`paint-away-${key}`, async page => {
    const { first, from, to, under, middle } = await cubeAndStroke(page)
    await page.setTool('density')
    await page.setBrush({ radius: 4, strength: 1 })

    const more = await page.runAfter(() => page.drag(from, to), 'the run that the stroke starts')
    await page.pointerAway()
    expect(more.points).toBeGreaterThan(first.points)
    expect(await page.paintAt(middle)).toBeGreaterThan(0.9)
    const laid = await withAndWithout(page, 'density', under)
    expect(towards(laid.painted, laid.bare, COLOURS.density)).toBeGreaterThanOrEqual(SEEN)

    const fewer = await page.runAfter(() => page.drag(from, to, [key]), 'the run that taking away starts')
    await page.pointerAway()
    const strokes = await page.strokes()
    expect(strokes.map(stroke => stroke.amount)).toEqual([1, -1])
    expect(fewer.points).toBeLessThan(more.points)
    expect(Math.abs((await page.paintAt(middle))!)).toBeLessThan(0.1)
    const gone = await withAndWithout(page, 'density', under)
    expect(apart(gone.painted, gone.bare)).toBeLessThan(SEEN / 2)

    // Once more, where nothing is painted now: the key only erases, so nothing is laid.
    const same = await page.runAfter(() => page.drag(from, to, [key]), 'the run that erasing starts')
    await page.pointerAway()
    expect(same.points).toBe(first.points)
    expect(await page.paintAt(middle)).toBe(0)

    // Lower Density takes points away, in a colour of its own.
    await page.setTool('density-lower')
    const least = await page.runAfter(() => page.drag(from, to), 'the run that lowering starts')
    await page.pointerAway()
    expect((await page.strokes()).map(stroke => stroke.amount)).toEqual([1, -1, -1, -1])
    expect(least.points).toBeLessThan(first.points)
    expect(await page.paintAt(middle)).toBeLessThan(-0.9)
    await page.screenshot(`paint-away-${key}`)
    const taken = await withAndWithout(page, 'density', under)
    expect(towards(taken.painted, taken.bare, TAKEN)).toBeGreaterThanOrEqual(SEEN)
  }))

it('shows paint in the middle of a long face of the tube that has no vertices (#19)', () =>
  app.open('paint-tube', async page => {
    await page.setParams({ fillGaps: false })
    const source = await page.loadSample('tube')
    const first = await withQuads(page, 'the first result')
    expect(first.stats).toMatchObject({ candidates: source.vertices, filled: 0 })      // nothing was put on the long faces

    // The middle of the long face at x = 0.5: 2.5 units from the nearest vertex of the model. And the place straight
    // behind it on the inner wall, and one far along the same face.
    const middle: Vec3 = [0.5, 0, 0], inside: Vec3 = [0.35, 0, 0], far: Vec3 = [0.5, 0, 1.5]
    const under = await page.project(middle)
    const hit = await page.pick(under.x, under.y)
    if (!hit) throw new Error('The middle of the long face is not under its place on the page.')
    expect(Math.hypot(hit.point[0] - 0.5, hit.point[1], hit.point[2])).toBeLessThan(0.01)
    const from = await page.project([0.5, 0, -0.25]), to = await page.project([0.5, 0, 0.25])

    await page.setBrush({ radius: 4, strength: 1 })
    for (const kind of KINDS) {
      await page.setTool(kind)
      expect(await page.paintShown()).toMatchObject({ kind, painted: 0 })
      await page.runAfter(() => page.drag(from, to), `the run that the ${kind} stroke starts`)
      await page.pointerAway()
      expect((await page.strokes()).at(-1)).toMatchObject({ kind, amount: 1 })

      const shown = await page.paintShown()
      expect(shown).toMatchObject({ kind })
      expect(shown!.painted).toBeGreaterThanOrEqual(20)
      expect(await page.paintAt(middle)).toBeGreaterThan(0.5)
      expect(await page.paintAt(inside)).toBe(0)
      expect(await page.paintAt(far)).toBe(0)
      await page.screenshot(`paint-tube-${kind}`)
      const { painted, bare } = await withAndWithout(page, kind, under)
      expect(towards(painted, bare, COLOURS[kind])).toBeGreaterThanOrEqual(SEEN)
    }
    expect(await page.strokes()).toHaveLength(KINDS.length)
  }))

it('answers a brush in the middle of a long run (#20)', () => app.open('paint-during-run', async page => {
  // Nine vertices of ten: a run of several seconds. Loading the model starts it.
  await page.setParams({ density: 90 })
  const { vertices } = await page.loadSample('blob')
  await page.page.waitForFunction(() => window.__seenSnapshots!.some(s => !s.final), undefined, { timeout: 60_000 })
  const run = (await page.snapshots()).at(-1)!.id
  const box = await page.canvasBox(), at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const middle = await page.pick(at.x, at.y)
  if (!middle) throw new Error('Nothing of the blob is under the middle of the canvas.')

  // The brush is taken up during the run: the surface for the paint is asked for now.
  let asked = Date.now()
  await page.setTool('density')
  expect(await page.paintShown()).toMatchObject({ kind: 'density', painted: 0 })
  expect(Date.now() - asked).toBeLessThan(1000)

  // A press on the model: the stroke in the hand is painted at once.
  await page.page.mouse.move(at.x, at.y)
  asked = Date.now()
  await page.page.mouse.down()
  const shown = await page.paintShown()
  const answered = Date.now() - asked
  expect(shown!.painted).toBeGreaterThan(0)
  expect(await page.paintAt(middle.point)).toBeGreaterThan(0)
  expect(answered).toBeLessThan(1000)
  await page.screenshot('paint-during-run')

  // And the run has not ended yet: it is the one that was going, and it ends as if nothing had been asked.
  const seen = await page.snapshots()
  expect((await page.state()).status).toBe('running')
  expect(seen.at(-1)).toMatchObject({ id: run, final: false })
  await page.page.keyboard.press('Escape')            // the stroke in the hand is dropped: no new run comes of it
  await page.page.mouse.up()
  const end = await withQuads(page, 'the end of the long run')
  expect(await page.strokes()).toHaveLength(0)
  expect(end.stats).toMatchObject({ stopped: 'settled', points: expectedPoints(vertices, 90) })
  expect((await page.snapshots()).at(-1)).toMatchObject({ id: run, final: true })
}))

it('undo brings back the earlier result bit for bit, and redo the later one', () => app.open('paint-undo', async page => {
  const { from, to } = await cubeAndStroke(page)
  const digest = async (): Promise<string> => (await page.snapshot('result'))!.digest
  const bare = await digest()

  await page.setTool('density')
  await page.setBrush({ radius: 4, strength: 1 })
  await page.runAfter(() => page.drag(from, to), 'the run that the stroke starts')
  await page.pointerAway()
  const painted = await digest()
  expect(painted).not.toBe(bare)

  await page.runAfter(() => page.undo(), 'the run that undo starts')
  expect(await page.strokes()).toHaveLength(0)
  expect(await digest()).toBe(bare)
  expect(await page.paintShown()).toMatchObject({ kind: 'density', painted: 0 })

  await page.runAfter(() => page.redo(), 'the run that redo starts')
  expect(await page.strokes()).toHaveLength(1)
  expect(await digest()).toBe(painted)
  expect((await page.paintShown())!.painted).toBeGreaterThan(0)

  // The same from the keyboard.
  await page.runAfter(() => page.page.keyboard.press('Control+z'), 'the run that Ctrl+Z starts')
  expect(await page.strokes()).toHaveLength(0)
  expect(await digest()).toBe(bare)
  await page.runAfter(() => page.page.keyboard.press('Control+Shift+z'), 'the run that Shift+Ctrl+Z starts')
  expect(await page.strokes()).toHaveLength(1)
  expect(await digest()).toBe(painted)
  await page.screenshot('paint-undo')
}))

it('starts a new model without the strokes of the one before, and keeps the brush in the hand', () =>
  app.open('paint-new-model', async page => {
    const { from, to } = await cubeAndStroke(page)
    await page.setTool('magnetism')
    await page.runAfter(() => page.drag(from, to), 'the run that the stroke starts')
    await page.pointerAway()
    expect(await page.strokes()).toHaveLength(1)
    expect((await page.paintShown())!.painted).toBeGreaterThan(0)

    const { vertices } = await page.loadSample('blob')
    const state = await withQuads(page, 'the first result of the new model')
    expect(await page.strokes()).toHaveLength(0)
    expect(state.stats).toMatchObject({ points: expectedPoints(vertices, 30), held: 0 })
    expect(await page.activeTool()).toBe('magnetism')
    const shown = await page.paintShown()
    expect(shown).toMatchObject({ kind: 'magnetism', painted: 0 })
    expect(shown!.vertices).toBeGreaterThan(1000)          // the surface for the paint is that of the new model
    await page.undo()                                      // there is nothing of the model before to go back to
    expect(await page.strokes()).toHaveLength(0)
    await page.screenshot('paint-new-model')
  }))

it('takes a brush in the hand with D, M and F, and puts it down with Escape', () => app.open('paint-keys', async page => {
  await page.loadSample('cube')
  for (const [key, kind] of [['d', 'density'], ['m', 'magnetism'], ['f', 'direction']] as const) {
    await page.page.keyboard.press(key)
    expect(await page.activeTool()).toBe(kind)
    expect(await page.paintShown()).toMatchObject({ kind })
  }
  await page.page.keyboard.press('Escape')
  expect(await page.activeTool()).toBe('')
  expect(await page.paintShown()).toBeNull()
}))
