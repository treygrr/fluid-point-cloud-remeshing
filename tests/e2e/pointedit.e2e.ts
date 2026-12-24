// Symmetry, the point edit, narrow brushes and a thin cloud in the real page, with a real mouse and keyboard
// (docs/DESIGN.md, section 1, items 11 to 13). The panel is reached as a person reaches it: by the names of its
// controls.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { expectedPoints } from '../../src/engine/invariants'
import { KIND } from '../../src/engine/remesh/contract'
import type { Vec3 } from '../../src/engine/types'
import { startApp, type App, type AppPage, type HeldSnapshot, type PagePoint, type PageState } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

type Colour = [number, number, number]
const DENSITY: Colour = [0x35, 0xc4, 0x6a]
/** How far `painted` is from `bare` in the direction of `colour`, on the channel where that is furthest. */
const towards = (painted: Colour, bare: Colour, colour: Colour): number =>
  Math.max(...bare.map((value, c) => (painted[c] - value) * Math.sign(colour[c] - value)))

async function withQuads(page: AppPage, what: string): Promise<PageState> {
  const state = await page.waitFor(
    s => s.status === 'error' || (s.status === 'done' && (s.stats?.quads ?? 0) > 0), what, 60_000)
  expect(state.error).toBeNull()
  return state
}
async function hitAt(page: AppPage, at: PagePoint): Promise<Vec3> {
  const hit = await page.pick(at.x, at.y)
  if (!hit) throw new Error(`Nothing of the model is at ${at.x}, ${at.y} of the page.`)
  return hit.point
}
/** The rows of a snapshot that lie within `within` of a place. */
function rowsNear(mesh: HeldSnapshot, at: Vec3, within: number): number[] {
  const rows: number[] = []
  for (let i = 0; i < mesh.points.length / 3; i++) {
    if (Math.hypot(mesh.points[i * 3] - at[0], mesh.points[i * 3 + 1] - at[1], mesh.points[i * 3 + 2] - at[2]) <= within) rows.push(i)
  }
  return rows
}
/** The controls of the point edit, by their names. */
function pointPanel(page: AppPage) {
  const panel = page.page.locator('details', { has: page.page.locator('summary', { hasText: 'Point Edit' }) })
  return {
    panel,
    field: (name: string) => panel.getByRole('textbox', { name, exact: true }),
    slider: (name: string) => panel.getByRole('slider', { name, exact: true }),
    resets: panel.getByRole('button', { name: 'Reset', exact: true }),
  }
}

it('with a mirror on, a stroke paints its image too, as one stroke', () => app.open('symmetry', async page => {
  await page.loadSample('cube')
  const first = await withQuads(page, 'the first result')
  const box = await page.canvasBox(), x = box.x + box.width / 2, y = box.y + box.height / 2
  // A stroke on the right half of the face that looks at the eye.
  const from = { x: x + 50, y: y - 20 }, to = { x: x + 130, y: y - 20 }, middle = { x: x + 90, y: y - 20 }
  const [start, at, end] = await Promise.all([from, middle, to].map(place => hitAt(page, place)))
  expect(start[0]).toBeGreaterThan(0.05)
  expect(at[2]).toBeCloseTo(1, 5)
  const image: Vec3 = [-at[0], at[1], at[2]], imageOnPage = await page.project(image)
  expect((await page.pointDrawn()).planes).toBe(0)

  await page.page.getByRole('button', { name: 'X', exact: true }).click()
  expect(await page.symmetry()).toEqual({ x: true, y: false, z: false })
  expect((await page.pointDrawn()).planes).toBe(0)        // no brush in the hand: nothing to mirror, no plane shown
  await page.setTool('density')
  await page.setBrush({ radius: 5, strength: 1 })
  expect((await page.pointDrawn()).planes).toBe(1)
  const bare = await page.pixel(imageOnPage)

  const before = await page.snapshot('start')
  const after = await page.runAfter(() => page.drag(from, to), 'the run after the mirrored stroke')
  const strokes = await page.strokes()
  expect(strokes).toHaveLength(1)
  expect(strokes[0].mirror?.[0]).toBeCloseTo(0, 6)        // the middle of the cube
  expect(strokes[0].mirror?.slice(1)).toEqual([null, null])
  for (let i = 0; i < strokes[0].points.length; i += 3) expect(strokes[0].points[i]).toBeGreaterThan(0)    // as drawn

  // Painted alike on both sides, and seen on the other side in the colour of the brush.
  const [here, there] = [await page.paintAt(at), await page.paintAt(image)]
  expect(here).toBeGreaterThan(0.9)
  expect(there).toBeGreaterThan(0.9)
  expect(Math.abs(here! - there!)).toBeLessThan(0.02)
  expect(await page.paintAt(end)).toBeGreaterThan(0.9)
  expect(await page.paintAt([-end[0], end[1], end[2]])).toBeGreaterThan(0.9)
  expect(await page.paintAt([0, at[1] + 0.6, 1])).toBe(0)                 // and not elsewhere
  await page.pointerAway()
  const seen = await Promise.all([[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5]].map(([dx, dy]) =>
    page.pixel({ x: imageOnPage.x + dx, y: imageOnPage.y + dy })))
  expect(Math.max(...seen.map(pixel => towards(pixel, bare, DENSITY)))).toBeGreaterThan(40)

  // The cloud starts with more points on both sides.
  expect(after.points).toBeGreaterThan(first.stats!.points)
  const cloud = await page.snapshot('start'), r = 0.05 * first.source!.diagonal
  expect(rowsNear(cloud!, at, r).length).toBeGreaterThan(rowsNear(before!, at, r).length)
  expect(rowsNear(cloud!, image, r).length).toBeGreaterThan(rowsNear(before!, image, r).length)
  await page.screenshot('symmetry')

  // One step: undo takes the stroke away with its image.
  await page.runAfter(() => page.page.keyboard.press('Control+z'), 'the run after undo')
  expect(await page.strokes()).toHaveLength(0)
  expect(await page.paintAt(image)).toBe(0)
  // With the mirror off again a stroke is itself alone.
  await page.page.getByRole('button', { name: 'X', exact: true }).click()
  expect((await page.pointDrawn()).planes).toBe(0)
  await page.runAfter(() => page.drag(from, to), 'the run after the plain stroke')
  expect((await page.strokes())[0].mirror).toBeUndefined()
  expect(await page.paintAt(at)).toBeGreaterThan(0.9)
  expect(await page.paintAt(image)).toBe(0)
}))

it('the point edit selects one vertex with a click, and sets and resets its density', () => app.open('point-edit', async page => {
  await page.loadSample('cube')
  const first = await withQuads(page, 'the first result')
  const box = await page.canvasBox(), x = box.x + box.width / 2, y = box.y + box.height / 2
  const controls = pointPanel(page)
  expect(await page.vertices()).toBeNull()
  expect((await page.pointDrawn()).dots).toBe(0)

  await page.page.keyboard.press('p')
  const vertices = await page.vertices()
  expect(vertices!.modelVertices).toBe(first.source!.vertices)
  expect(vertices!.count).toBe(first.stats!.candidates)
  expect((await page.pointDrawn()).dots).toBe(vertices!.count)            // a dot on each of them
  expect(await page.point()).toBeNull()
  expect(await controls.field('Density').count()).toBe(0)                 // nothing to set before a vertex is selected

  // A click on the model selects the vertex that is nearest to the place under the mouse.
  const place = { x: x + 80, y: y + 50 }, under = await hitAt(page, place)
  await page.click(place)
  const selected = await page.point()
  expect(selected).not.toBeNull()
  const away = Math.hypot(...selected!.position.map((value, k) => value - under[k]))
  expect(away).toBeLessThan(0.02 * first.source!.diagonal)
  expect(selected!.values).toMatchObject({ density: 0, magnetism: 0, set: { density: false, magnetism: false, direction: false } })
  expect(await page.strokes()).toHaveLength(0)                            // selecting sets nothing
  expect((await page.state()).status).toBe('done')
  expect((await page.pointDrawn()).rings).toBeGreaterThanOrEqual(1)
  await expect.poll(() => controls.field('Density').inputValue()).toBe('0')

  // Whether a point starts on it in the first run decides what each end of the density does to it.
  const startsFirst = selected!.starts
  expect(startsFirst).not.toBeNull()

  // 100: a point starts on the vertex, and stays on it. Typed and entered, it is one step.
  await controls.field('Density').fill('100')
  const dense = await page.runAfter(() => controls.field('Density').press('Enter'), 'the run after the density')
  // Enter has left the field: the keys are those of the model again, and no second step comes of leaving it.
  expect(await page.page.evaluate(() => document.activeElement === document.body)).toBe(true)
  let strokes = await page.strokes()
  expect(strokes).toHaveLength(1)
  expect(strokes[0]).toMatchObject({ kind: 'density', amount: 1, single: true })
  expect(strokes[0].points).toEqual(selected!.position)
  let now = await page.point()
  expect(now!.vertex).toBe(selected!.vertex)
  expect(now!.starts).toBe(true)
  expect(now!.values).toMatchObject({ density: 1, set: { density: true, magnetism: false, direction: false } })
  expect(dense.points).toBe(first.stats!.points + (startsFirst ? 0 : 1))
  const result = await page.snapshot('result')
  const resting = rowsNear(result!, selected!.position, 1e-6)
  expect(resting).toHaveLength(1)
  expect(result!.kinds[resting[0]]).toBe(KIND.HELD)
  expect(await page.pointDrawn()).toMatchObject({ marks: 1, crosses: false })
  await page.screenshot('point-edit')

  // -100: no point starts on it.
  await controls.field('Density').fill('-100')
  const thin = await page.runAfter(() => controls.field('Density').press('Enter'), 'the run after the lower density')
  now = await page.point()
  expect(now!.starts).toBe(false)
  expect(now!.values!.density).toBe(-1)
  expect(thin.points).toBe(dense.points - 1)
  expect(rowsNear((await page.snapshot('start'))!, selected!.position, 1e-6)).toHaveLength(0)
  expect(await page.strokes()).toHaveLength(2)

  // Undo is one step back, and Reset lets go of all that is set: the vertex is as painted again, and the cloud as
  // it was at first, bit for bit.
  await page.runAfter(() => page.page.keyboard.press('Control+z'), 'the run after undo')
  expect((await page.point())!.values!.density).toBe(1)
  expect(await controls.resets.first().isEnabled()).toBe(true)
  const plain = await page.runAfter(() => controls.resets.first().click(), 'the run after Reset')
  strokes = await page.strokes()
  expect(strokes).toHaveLength(0)
  now = await page.point()
  expect(now!.values).toMatchObject({ density: 0, set: { density: false } })
  expect(now!.starts).toBe(startsFirst)
  expect(plain.points).toBe(first.stats!.points)
  expect(await page.pointDrawn()).toMatchObject({ marks: 0 })
  expect(await controls.resets.first().isEnabled()).toBe(false)

  // Esc puts the tool down: the dots go, the selection is kept for the next time.
  await page.page.keyboard.press('Escape')
  expect(await page.pointDrawn()).toMatchObject({ dots: 0, rings: 0 })
  await page.page.keyboard.press('p')
  expect((await page.point())!.vertex).toBe(selected!.vertex)
  expect((await page.pointDrawn()).dots).toBe(vertices!.count)
}))

it('the point edit sets magnetism and a direction on a vertex, with a slider and with the fields', () => app.open('point-values', async page => {
  await page.loadSample('cube')
  const first = await withQuads(page, 'the first result')
  const controls = pointPanel(page)
  await page.page.keyboard.press('p')
  await page.vertices()
  // A vertex that a point starts on: the place of the first free cube of the cloud.
  const cloud = await page.snapshot('start')
  const free = Array.from(cloud!.kinds).findIndex(kind => kind === KIND.FREE)
  expect(free).toBeGreaterThanOrEqual(0)
  const position = Array.from(cloud!.points.subarray(free * 3, free * 3 + 3)) as Vec3
  await page.page.evaluate(p => window.__app!.selectPoint!(p), position)
  const selected = await page.point()
  expect(selected!.position).toEqual(position)
  expect(selected!.starts).toBe(true)

  // Magnetism with the slider: shown while it moves, set once when it is let go.
  await controls.slider('Magnetism').fill('80')
  const held = await page.runAfter(() => Promise.resolve(), 'the run after the magnetism')
  let strokes = await page.strokes()
  expect(strokes).toHaveLength(1)
  expect(strokes[0]).toMatchObject({ kind: 'magnetism', amount: 0.8, single: true })
  const sticky = (await page.point())!.values!
  expect(sticky.magnetism).toBeCloseTo(0.8, 6)
  expect(sticky.set).toEqual({ density: false, magnetism: true, direction: false })
  expect(held.points).toBe(first.stats!.points)                           // magnetism adds no point
  expect(held.held).toBeGreaterThan(first.stats!.held)
  const result = await page.snapshot('result'), resting = rowsNear(result!, position, 1e-6)
  expect(resting).toHaveLength(1)
  expect(result!.kinds[resting[0]]).toBe(KIND.HELD)
  await expect.poll(() => controls.field('Magnetism').inputValue()).toBe('80')

  // A direction: turning the angle of a vertex without one gives it one that holds fully.
  await controls.field('Angle').fill('30')
  await page.runAfter(() => controls.field('Angle').press('Enter'), 'the run after the angle')
  const turned = await page.point()
  expect(turned!.values!.firmness).toBeCloseTo(1, 5)
  expect(turned!.angle).toBeCloseTo(30, 3)
  expect(turned!.values!.set).toEqual({ density: false, magnetism: true, direction: true })
  strokes = await page.strokes()
  expect(strokes).toHaveLength(2)
  expect(strokes[1]).toMatchObject({ kind: 'direction', amount: 1, single: true })
  expect(await page.pointDrawn()).toMatchObject({ marks: 1, crosses: true })      // the direction is the kind shown
  await expect.poll(() => controls.field('Direction').inputValue()).toBe('100')
  // The cube that is held on the vertex has turned with it: its rows run 30 degrees off where they ran.
  await page.screenshot('point-values')

  // Each kind is let go of by itself.
  await page.runAfter(() => controls.resets.nth(2).click(), 'the run after the direction is reset')
  expect((await page.point())!.values!.set).toEqual({ density: false, magnetism: true, direction: false })
  await page.runAfter(() => controls.resets.nth(1).click(), 'the run after the magnetism is reset')
  expect(await page.strokes()).toHaveLength(0)
  expect((await page.state()).stats!.held).toBe(first.stats!.held)
}))

it('with a mirror on, the point edit sets the vertex and its image in one step', () => app.open('point-symmetry', async page => {
  await page.loadSample('cube')
  const first = await withQuads(page, 'the first result')
  const box = await page.canvasBox(), x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.setSymmetry({ x: true })
  await page.page.keyboard.press('p')
  await page.vertices()
  expect((await page.pointDrawn()).planes).toBe(1)
  await page.click({ x: x + 90, y: y - 40 })
  const selected = await page.point()
  expect(selected!.position[0]).toBeGreaterThan(0.05)
  expect(selected!.mirrored).toHaveLength(1)
  expect(selected!.mirrored[0][0]).toBeCloseTo(-selected!.position[0], 5)
  expect(selected!.mirrored[0].slice(1)).toEqual(selected!.position.slice(1))
  expect((await page.pointDrawn()).rings).toBeGreaterThanOrEqual(2)       // around the vertex and around its image

  const controls = pointPanel(page)
  await controls.field('Density').fill('100')
  const dense = await page.runAfter(() => controls.field('Density').press('Enter'), 'the run after the density')
  const strokes = await page.strokes()
  expect(strokes).toHaveLength(2)
  expect(strokes.every(stroke => stroke.single && stroke.kind === 'density' && stroke.amount === 1)).toBe(true)
  expect(strokes[0].points).toEqual(selected!.position)
  expect(strokes[1].points).toEqual(selected!.mirrored[0])
  expect(await page.pointDrawn()).toMatchObject({ marks: 2 })
  const result = await page.snapshot('result')
  for (const at of [selected!.position, selected!.mirrored[0]]) {
    const resting = rowsNear(result!, at, 1e-6)
    expect(resting).toHaveLength(1)
    expect(result!.kinds[resting[0]]).toBe(KIND.HELD)
  }
  expect(dense.points).toBeGreaterThanOrEqual(first.stats!.points)
  await page.screenshot('point-symmetry')
  // One step: undo takes both away.
  await page.runAfter(() => page.page.keyboard.press('Control+z'), 'the run after undo')
  expect(await page.strokes()).toHaveLength(0)
}))

it('a brush of a thousandth of the size of the model paints, in a line without gaps', () => app.open('narrow-brush', async page => {
  await page.loadSample('blob')
  const first = await withQuads(page, 'the first result')
  const box = await page.canvasBox(), x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.setTool('density')

  // The radius field of the panel takes 0.1, and nothing less.
  const radius = page.page.locator('details', { has: page.page.locator('summary', { hasText: 'Brushes' }) })
    .getByRole('textbox', { name: 'Radius', exact: true })
  await radius.fill('0.01')
  await radius.press('Enter')
  await expect.poll(() => radius.inputValue()).toBe('0.1')
  await page.setBrush({ strength: 1 })

  // A dab.
  const place = { x: x + 40, y: y + 30 }, under = await hitAt(page, place)
  await page.runAfter(() => page.click(place), 'the run after the dab')
  let strokes = await page.strokes()
  expect(strokes).toHaveLength(1)
  expect(strokes[0]).toMatchObject({ kind: 'density', radius: 0.1, amount: 1 })
  const dab = await page.paintShown()
  expect(dab!.painted).toBeGreaterThanOrEqual(1)
  expect(dab!.painted).toBeLessThanOrEqual(3)             // the corners of the one triangle it stands on
  expect(dab!.max).toBeGreaterThan(0.3)
  expect(await page.paintAt(under)).toBeGreaterThan(0)

  // A fast drag: few moves of the mouse over a long way.
  const from = { x: x - 120, y: y - 30 }, to = { x: x + 120, y: y - 60 }
  await page.runAfter(() => page.drag(from, to, [], 4), 'the run after the line')
  strokes = await page.strokes()
  expect(strokes).toHaveLength(2)
  const line = strokes[1], D = first.source!.diagonal
  const points = Array.from({ length: line.points.length / 3 }, (_, i) => line.points.slice(i * 3, i * 3 + 3) as Vec3)
  expect(points.length).toBeGreaterThan(40)               // filled in between the four places the mouse was at
  // Paint all along the way the mouse went: under every place of it that is asked.
  let painted = 0
  const asked = 24
  for (let i = 0; i <= asked; i++) {
    const t = i / asked, at = await hitAt(page, { x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y) })
    if ((await page.paintAt(at))! > 0) painted++
  }
  expect(painted).toBeGreaterThanOrEqual(asked)           // at most one of them is nearest to an unpainted vertex
  const shown = await page.paintShown()
  expect(shown!.painted).toBeGreaterThan(dab!.painted + 40)
  // And narrow: nothing is painted three hundredths of the size away from it.
  const beside = await hitAt(page, { x, y: y + 120 })
  expect(Math.min(...points.map(point => Math.hypot(...point.map((value, k) => value - beside[k]))))).toBeGreaterThan(0.03 * D)
  expect(await page.paintAt(beside)).toBe(0)
  await page.pointerAway()
  await page.screenshot('narrow-brush')
}))

it('the cloud goes down to a tenth of a percent of the vertices', () => app.open('thin-cloud', async page => {
  const { vertices } = await page.loadSample('blob')
  await withQuads(page, 'the first result')
  // The Density field of the settings takes 0.1.
  const density = page.page.locator('details', { has: page.page.locator('summary', { hasText: 'Cloud' }) })
    .getByRole('textbox', { name: 'Density', exact: true })
  await density.fill('0.1')
  const thin = await page.runAfter(() => density.press('Enter'), 'the run with a tenth of a percent')
  expect(thin.points).toBe(expectedPoints(vertices, 0.1))
  expect(thin.points).toBeLessThan(vertices / 500)
  expect(thin.quads).toBeGreaterThan(0)
  expect(thin.stopped).toBe('settled')
  await page.expectCanvasNotBlank()
  await page.screenshot('thin-cloud')
  // And nothing less: the field shows what is run with.
  await density.fill('0.01')
  await density.press('Enter')
  await expect.poll(() => density.inputValue()).toBe('0.1')
  // Half a percent, as a number between the whole ones.
  await density.fill('0.5')
  const half = await page.runAfter(() => density.press('Enter'), 'the run with half a percent')
  expect(half.points).toBe(expectedPoints(vertices, 0.5))
  expect(half.points).toBeGreaterThan(thin.points)
  expect(half.quads).toBeGreaterThan(thin.quads)
}))
