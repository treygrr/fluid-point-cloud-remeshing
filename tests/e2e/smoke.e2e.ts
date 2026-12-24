import { afterAll, beforeAll, expect, it } from 'vitest'
import { startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

it('loads the blob, runs, and shows it', () => app.open('smoke', async page => {
  expect(await page.state()).toMatchObject({ status: 'empty', source: null, stats: null, error: null })

  const source = await page.loadSample('blob')
  expect(source.triangles).toBe(81920)
  expect(source.vertices).toBe(40962)
  expect(source.closed).toBe(true)

  const stats = await page.run()
  expect(stats.stopped).not.toBe('cancelled')
  expect(stats.points).toBe(12289)                        // 30% of the vertices
  expect(stats.distMax).toBeLessThan(0.001)

  const state = await page.state()
  expect(state).toMatchObject({ status: 'done', error: null, source: { triangles: 81920 } })
  expect(state.stats?.points).toBe(stats.points)
  expect(state.passes).toBe(stats.passes)

  await page.screenshot('smoke')
  await page.expectCanvasNotBlank()
}))

it('says so when there is no such sample, and goes on', () => app.open('smoke-error', async page => {
  await expect(page.loadSample('nothing')).rejects.toThrow('There is no sample called "nothing".')
  expect(await page.state()).toMatchObject({ status: 'error', error: 'There is no sample called "nothing".' })
  expect((await page.loadSample('cube')).triangles).toBe(19200)
  expect((await page.run()).points).toBeGreaterThan(0)
  expect(await page.state()).toMatchObject({ status: 'done', error: null })
}))
