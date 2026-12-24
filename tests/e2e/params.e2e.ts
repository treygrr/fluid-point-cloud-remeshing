import { afterAll, beforeAll, expect, it } from 'vitest'
import { expectedPoints } from '../../src/engine/invariants'
import { startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

it('runs again with another density', () => app.open('params', async page => {
  const { vertices } = await page.loadSample('blob')
  await page.setParams({ density: 10 })
  const thin = await page.run()
  await page.setParams({ density: 60 })
  const dense = await page.run()

  for (const stats of [thin, dense]) expect(stats.stopped).not.toBe('cancelled')
  expect(thin.points).toBe(expectedPoints(vertices, 10))
  expect(dense.points).toBe(expectedPoints(vertices, 60))
  expect(dense.points).toBeGreaterThan(thin.points)
  expect((await page.state()).status).toBe('done')
}))

it('runs by itself a moment after a setting has changed', () => app.open('params-auto', async page => {
  const { vertices } = await page.loadSample('cube')
  // Auto Run is on in a fresh profile: loading the model has started the first run.
  const first = await page.waitFor(s => s.status === 'done' && s.stats !== null, 'the first result')
  expect(first.stats?.points).toBe(expectedPoints(vertices, 30))
  await page.setParams({ density: 80 })
  const state = await page.waitFor(
    s => s.status === 'done' && s.stats?.points === expectedPoints(vertices, 80), 'the run that the change started')
  expect(state.error).toBeNull()
}))
