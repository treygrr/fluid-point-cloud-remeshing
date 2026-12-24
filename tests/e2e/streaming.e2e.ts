import { afterAll, beforeAll, expect, it } from 'vitest'
import { startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

it('gets the result pass by pass', () => app.open('streaming', async page => {
  await page.loadSample('blob')
  const stats = await page.run()

  const all = await page.snapshots()
  const last = all.filter(s => s.final && s.points === stats.points).at(-1)
  if (!last) throw new Error(`No worker sent the final snapshot. Seen: ${JSON.stringify(all)}`)
  const ofRun = all.filter(s => s.id === last.id)
  expect(ofRun.at(-1)).toEqual(last)
  expect(last.pass).toBe(stats.passes)
  const early = ofRun.slice(0, -1)
  expect(early.length).toBeGreaterThanOrEqual(1)
  expect(early.every(s => !s.final)).toBe(true)
  expect(early[0].pass).toBe(0)
  expect(early.every((s, i) => s.pass <= (early[i + 1] ?? last).pass)).toBe(true)
}))
