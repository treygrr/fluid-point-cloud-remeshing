// Tests of the harness itself, on a page that is not the app (tests/fixtures/page): it must see what is there, and it
// must fail when it should.
import { existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { OUT, startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp(fileURLToPath(new URL('../fixtures/page/', import.meta.url))) })
afterAll(() => app?.stop())

it('drives the hooks', () => app.open('harness', async page => {
  expect((await page.state()).source).toBeNull()
  expect(await page.loadSample('nothing')).toEqual({ name: 'nothing', triangles: 12 })
  await page.setParams({ density: 3 })
  expect(await page.run()).toEqual({ points: 108, distMax: 3 })
  expect(await page.snapshots()).toEqual([
    { id: 5, pass: 0, final: false, points: 54 }, { id: 5, pass: 1, final: true, points: 108 },
  ])
  expect(await page.state()).toMatchObject({ status: 'done', passes: 1, stats: { points: 108 } })
}))

it('aims at the model', () => app.open('harness', async page => {
  expect(await page.project([10, 20, 0])).toEqual({ x: 20, y: 40 })
  expect(await page.pick(20, 40)).toEqual({ point: [10, 20, 0], normal: [0, 0, 1], distance: 1 })
  expect(await page.pick(500, 40)).toBeNull()
  expect(await page.canvasBox()).toEqual({ x: 0, y: 0, width: 1000, height: 700 })
}))

it('drops a file', () => app.open('harness', async page => {
  await page.dropFile('three.obj', 'v 0 0 0\nf 1 1 1\nf 1 1 1\nf 1 1 1\n')
  const state = await page.waitFor(s => s.status === 'done', 'the drop')
  expect(state.source).toEqual({ name: 'three.obj', triangles: 3 })
  await expect(page.waitFor(s => s.status === 'error', 'what never comes', 200)).rejects.toThrow('what never comes')
}))

it('tells a blank canvas from a drawn one', () => app.open('harness', async page => {
  await expect(page.expectCanvasNotBlank(200)).rejects.toThrow('blank')
  await page.loadSample('shapes')
  await page.expectCanvasNotBlank()
}))

it.each([['consoleError', 'told on purpose'], ['lateError', 'thrown on purpose']])(
  'fails a test on a page error: %s', async (deed, message) => {
    await expect(app.open('harness', async page => { await page.loadSample(deed) })).rejects.toThrow(message)
    expect(existsSync(`${OUT}harness-failed.png`)).toBe(true)
    rmSync(`${OUT}harness-failed.png`)
  })

it('passes on the failure of the test itself', async () => {
  await expect(app.open('harness', async () => { throw new Error('the test failed') })).rejects.toThrow('the test failed')
  rmSync(`${OUT}harness-failed.png`)
})

it('stops, and frees its port', async () => {
  const other = await startApp(fileURLToPath(new URL('../fixtures/page/', import.meta.url)))
  expect(other.url).not.toBe(app.url)
  await other.stop()
  await expect(fetch(other.url)).rejects.toThrow()
})
