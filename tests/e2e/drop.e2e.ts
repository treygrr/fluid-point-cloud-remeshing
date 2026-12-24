import { afterAll, beforeAll, expect, it } from 'vitest'
import { writeSourceObj } from '../../src/engine/io/obj'
import { blobSmall } from '../../src/engine/testmeshes'
import { startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

it('makes a dropped OBJ file the source', () => app.open('drop', async page => {
  // Another source first, so that the dropped one has something to replace.
  expect((await page.loadSample('cube')).triangles).toBe(19200)

  await page.dropFile('small-blob.obj', writeSourceObj(blobSmall()))
  const state = await page.waitFor(
    s => s.status === 'error' || (s.status !== 'loading' && s.source?.triangles === 5120), 'the dropped file')
  expect(state.error).toBeNull()
  expect(state.source).toMatchObject({ name: 'small-blob.obj', triangles: 5120, vertices: 2562, closed: true, components: 1 })

  const stats = await page.run()
  expect(stats.points).toBe(769)
  await page.screenshot('drop')
  await page.expectCanvasNotBlank()
}))

it('says what is wrong with a file it cannot read, and keeps the model it had', () => app.open('drop-error', async page => {
  await page.loadSample('cube')
  await page.dropFile('notes.txt', 'not a model')
  const state = await page.waitFor(s => s.status === 'error', 'the refusal')
  expect(state.error).toContain('"notes.txt" is not a model file this app can read')
  expect(state.source?.triangles).toBe(19200)
  expect((await page.run()).points).toBeGreaterThan(0)
}))
