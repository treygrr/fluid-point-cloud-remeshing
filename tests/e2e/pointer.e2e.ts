// The two hooks that let a test aim a real mouse at the model, and the mouse itself.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startApp, type App, type PagePoint } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

it('finds the model under the pointer, and a real drag turns the view', () => app.open('pointer', async page => {
  const empty = await page.canvasBox()
  expect(await page.pick(empty.x + empty.width / 2, empty.y + empty.height / 2)).toBeNull()      // no model yet

  await page.loadSample('cube')
  await page.settle()
  const box = await page.canvasBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const hit = await page.pick(x, y)
  if (!hit) throw new Error('Nothing of the model is under the middle of the canvas.')
  expect(Math.max(...hit.point.map(Math.abs))).toBeCloseTo(1, 4)       // on a side of the cube from -1 to 1
  expect(Math.hypot(...hit.normal)).toBeCloseTo(1, 5)
  expect(hit.distance).toBeGreaterThan(0)
  const before = await page.project(hit.point)
  expect(Math.hypot(before.x - x, before.y - y)).toBeLessThan(1)
  expect(await page.pick(box.x + 3, box.y + 3)).toBeNull()             // the corner of the view is empty

  await page.page.mouse.move(x, y)
  await page.page.mouse.down()
  await page.page.mouse.move(x + 120, y + 40, { steps: 8 })
  await page.page.mouse.up()
  await page.settle()
  const after = await page.project(hit.point)
  expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(20)
  expect(await page.pick(x, y)).not.toBeNull()                         // it turned about the model
  await page.screenshot('pointer')
  await page.expectCanvasNotBlank()
}))

it('with a brush in the hand, a drag on the model paints and leaves the view alone', () => app.open('pointer-brush', async page => {
  await page.loadSample('cube')
  await page.waitFor(s => s.status === 'done' && s.stats !== null, 'the first result')
  const box = await page.canvasBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const hit = await page.pick(x, y)
  if (!hit) throw new Error('Nothing of the model is under the middle of the canvas.')
  const moved = async (from: PagePoint): Promise<number> => {
    await page.settle()
    const now = await page.project(hit.point)
    return Math.hypot(now.x - from.x, now.y - from.y)
  }

  await page.setTool('density')
  const start = await page.project(hit.point)
  await page.runAfter(() => page.drag({ x, y }, { x: x + 120, y: y + 40 }), 'the run that the stroke starts')
  expect(await page.strokes()).toHaveLength(1)
  expect(await moved(start)).toBeLessThan(0.5)

  // Beside the model the same drag turns the view, and paints nothing.
  const beside = { x: box.x + 30, y: box.y + 30 }
  expect(await page.pick(beside.x, beside.y)).toBeNull()
  await page.drag(beside, { x: beside.x + 120, y: beside.y + 40 })
  expect(await moved(start)).toBeGreaterThan(20)
  expect(await page.strokes()).toHaveLength(1)
  expect(await page.activeTool()).toBe('density')

  // And so does the right button, also on the model.
  const turned = await page.project(hit.point)
  await page.page.mouse.move(x, y)
  await page.page.mouse.down({ button: 'right' })
  await page.page.mouse.move(x - 100, y + 30, { steps: 8 })
  await page.page.mouse.up({ button: 'right' })
  expect(await moved(turned)).toBeGreaterThan(20)
  expect(await page.strokes()).toHaveLength(1)
  await page.pointerAway()
  await page.screenshot('pointer-brush')
}))
