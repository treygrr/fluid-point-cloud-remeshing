// What a run gives on the page: a cloud that starts on vertices of the model, and at the end quads only, which is
// what Export writes (docs/DESIGN.md, section 5, items 2 and 9).
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { blob } from '../../src/engine/testmeshes'
import { rowsOf, startApp, type App } from './harness'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

/** The kind of a row that is no cube: a vertex that joining added. */
const ADDED = 4

it('ends a run with quads only, from a cloud that started on vertices of the model', () => app.open('quads', async page => {
  await page.loadSample('blob')
  const stats = await page.run()
  expect(stats.stopped).toBe('settled')

  // The result: four different rows per quad, and it is what the page shows.
  const result = await page.snapshot('result')
  if (!result) throw new Error('The page holds no result.')
  const rows = result.points.length / 3
  expect(result.quads.length).toBeGreaterThan(0)
  expect(result.quads.length % 4).toBe(0)
  expect(result.quads.length).toBe(stats.quads * 4)
  expect(rows).toBe(stats.vertices)
  expect(rows).toBe(stats.points + stats.added)
  for (let q = 0; q < result.quads.length; q += 4) {
    const corners = result.quads.subarray(q, q + 4)
    if (new Set(corners).size !== 4 || corners.some(row => row >= rows)) throw new Error(`Quad ${q / 4} is ${corners}.`)
  }
  // The rows that joining added follow the cubes, and are marked as such.
  const added = [...result.kinds].flatMap((kind, row) => kind === ADDED ? [row] : [])
  expect(added).toEqual(Array.from({ length: stats.added }, (_, i) => stats.points + i))
  expect((await page.snapshot('mesh'))?.digest).toBe(result.digest)

  // The start: every cube bit for bit on a vertex of the model, no two on the same one, and no quads yet.
  const start = await page.snapshot('start')
  if (!start) throw new Error('The page holds no start of the cloud.')
  const vertices = new Set(rowsOf(blob().positions)), cubes = rowsOf(start.points)
  expect(cubes).toHaveLength(stats.points)
  expect(start.quads).toHaveLength(0)
  expect(cubes.filter(row => !vertices.has(row))).toEqual([])
  expect(new Set(cubes).size).toBe(cubes.length)
  // It is the start and not the end: at rest the cubes have left their vertices.
  const atRest = rowsOf(result.points.subarray(0, start.points.length))
  expect(atRest.filter((row, i) => row === cubes[i]).length).toBeLessThan(cubes.length / 2)

  await page.screenshot('quads')
  await page.expectCanvasNotBlank()
}))

it('keeps the last result while the next run streams', () => app.open('quads-kept', async page => {
  await page.loadSample('blob')
  await page.run()
  const earlier = (await page.snapshot('result'))!.digest
  const before = (await page.snapshots()).at(-1)!.id

  const later = await page.runAfter(async () => {
    await page.setParams({ density: 20 })
    // In the middle of the run that this starts: the cloud is drawn without quads, and the result is still there.
    await page.page.waitForFunction(
      id => window.__seenSnapshots!.some(s => s.id > id && !s.final && s.pass > 0), before, { timeout: 60_000 })
    expect((await page.state()).status).toBe('running')
    expect((await page.snapshot('mesh'))!.quads).toHaveLength(0)
    expect((await page.snapshot('result'))!.digest).toBe(earlier)
    await page.screenshot('quads-kept')
  }, 'the run that the setting starts')

  const result = (await page.snapshot('result'))!
  expect(result.digest).not.toBe(earlier)
  expect(result.quads).toHaveLength(later.quads * 4)
  expect((await page.snapshot('mesh'))!.digest).toBe(result.digest)
}))

it('exports the quads as faces of four', () => app.open('quads-export', async page => {
  await page.loadSample('cube')
  const stats = await page.run()
  const result = (await page.snapshot('result'))!

  const [download] = await Promise.all([
    page.page.waitForEvent('download'), page.page.getByRole('button', { name: 'Export OBJ' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('cube_quads.obj')
  const lines = (await readFile(await download.path(), 'utf8')).split('\n')
  const vertices = lines.filter(line => line.startsWith('v '))
  const faces = lines.filter(line => line.startsWith('f ')).map(line => line.split(' ').slice(1).map(Number))

  expect(vertices).toHaveLength(stats.vertices)
  expect(faces).toHaveLength(stats.quads)
  expect(faces.length).toBeGreaterThan(0)
  expect(faces.filter(face => face.length !== 4)).toEqual([])
  // The faces are the quads of the result, counted from 1, and the vertices its rows.
  expect(faces.flat().map(corner => corner - 1)).toEqual([...result.quads])
  expect(new Float32Array(vertices.flatMap(line => line.split(' ').slice(1).map(Number)))).toEqual(result.points)
  expect(lines.filter(line => line !== '' && !/^[vfo] /.test(line))).toEqual([])
  await page.screenshot('quads-export')
}))
