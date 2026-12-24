// Speed: docs/DESIGN.md, section 5, item 8, and the engine's side of item 20, on the blob of 81,920 triangles.
//
// The machine is shared with whatever else runs on it: a time asserted here is three times the design's limit, and a
// wait 1 s where the design asks for 250 ms. The bench (npm run bench) judges at the limits themselves.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { SPEED, timeRun, type SpeedRun } from '../../../src/engine/invariants'
import { createSession } from '../../../src/engine/pipeline'
import { prepareSource } from '../../../src/engine/source'
import { blob } from '../../../src/engine/testmeshes'
import type { Guides, Session, SourceInfo, Stats, Stroke } from '../../../src/engine/types'
import { line, NONE, onModel } from '../runs'

const SHARED = 3, WAIT = 1000
/** A session that has seen the blob and nothing else: the first run on it makes everything. */
async function fresh(): Promise<{ session: Session; info: SourceInfo }> {
  const session = createSession()
  return { session, info: await session.loadSource(blob()) }
}
const parts = (stats: Stats): number => stats.msFields + stats.msPlan + stats.msSettle + stats.msJoin
/** A stroke of each brush across the blob, as the page sends them while the last one is drawn: every point of a
 *  stroke lies on the model. */
function strokesOnTheBlob(): Guides {
  const source = prepareSource(blob())
  const drawn = (stroke: Stroke): Stroke => {
    const points: number[] = []
    for (let k = 0; k < stroke.points.length; k += 3) {
      points.push(...onModel(source, [stroke.points[k], stroke.points[k + 1], stroke.points[k + 2]]).point)
    }
    return { ...stroke, points }
  }
  return {
    strokes: [
      line('magnetism', [0, 2.5, 0], [1.5, 2, 0.5], 1), line('direction', [2.5, 0, 0], [2, 1.5, 0.5], 1),
      line('density', [0, 0, 2.5], [1.5, 0.5, 2], 1),
    ].map(drawn),
  }
}

describe('8: speed', () => {
  // Measured: 102 ms in the bench, 122 to 178 ms with the machine busy.
  it('the blob is prepared in under 1.5 s', async () => {
    const { session, info } = await fresh()
    expect(info.triangles).toBe(81920)
    expect(info.triangles).toBeGreaterThanOrEqual(SPEED.triangles)
    expect(SPEED.prepareMs).toBe(1500)
    expect(info.prepareMs).toBeGreaterThan(0)
    expect(info.prepareMs).toBeLessThan(SHARED * 1500)
    session.dispose()
  })

  // Measured in the bench: 2.1 s on a model seen for the first time (fields 0.39 s, plan 0.29 s, settle 0.98 s, join
  // 0.11 s), 1.6 s when it is run again; the longest wait 142 to 149 ms, while the directions are laid. With the
  // machine busy: 2.4 s and 163 ms.
  it('a whole run at 30%, 12,289 cubes: under 6 s, and no wait for an event longer than 250 ms', async () => {
    const { session } = await fresh()
    const first = await timeRun(session, makeParams(), NONE)
    expect(first.stats).toMatchObject({ points: 12289, stopped: 'settled' })
    expect(first.stats.quads).toBeGreaterThan(12000)
    expect(SPEED.runMs[30]).toBe(6000)
    expect(first.stats.ms).toBeLessThan(SHARED * 6000)
    expect(first.stretch).toBeLessThan(WAIT)
    // The time is the time of the whole run: its four parts, and what little lies between them.
    expect(parts(first.stats)).toBeLessThanOrEqual(first.stats.ms)
    expect(parts(first.stats)).toBeGreaterThan(0.8 * first.stats.ms)
    // Run again, the session has the fields of the model: no slower than within the same limit.
    const again = await timeRun(session, makeParams(), NONE)
    expect(again.stats.ms).toBeLessThan(SHARED * 6000)
    expect(again.stats.msFields).toBeLessThan(first.stats.msFields)
    expect(again.stretch).toBeLessThan(WAIT)
    session.dispose()
  })

  // Measured in the bench: 0.9 to 1.0 s on a model seen for the first time, 0.5 s again; the longest wait 134 to
  // 141 ms.
  it('a whole run at 100%, 40,962 cubes: under 30 s, and no wait for an event longer than 250 ms', async () => {
    const { session } = await fresh()
    const run = await timeRun(session, makeParams({ density: 100 }), NONE)
    expect(run.stats).toMatchObject({ points: 40962, stopped: 'settled', passes: 1 })
    expect(run.stats.quads).toBeGreaterThan(30000)
    expect(SPEED.runMs[100]).toBe(30000)
    expect(run.stats.ms).toBeLessThan(SHARED * 30000)
    expect([SPEED.stretchAt, SPEED.stretchMs]).toEqual([100, 250])
    expect(run.stretch).toBeLessThan(WAIT)
    session.dispose()
  })
})

describe('20: paint does not wait for a run', () => {
  // The worker answers a request for paint between two events of a run: it is heard when the event that the engine
  // is working on has been given, and answered at once. So the wait of a request is, at the worst, the wait for
  // that event and the time the answer takes.
  // Measured in the bench: 140 to 147 ms at the worst.
  it('a request during a run of the blob at 100% is answered before the run ends, within 250 ms, and the run is not disturbed', async () => {
    const { session } = await fresh(), params = makeParams({ density: 100 }), STROKES = strokesOnTheBlob()
    const asked: SpeedRun = await timeRun(session, params, NONE, STROKES)
    expect(asked.paintWait).not.toBeNull()
    expect(SPEED.paintMs).toBe(250)
    expect(asked.paintWait!).toBeLessThan(WAIT)
    expect(asked.stats).toMatchObject({ points: 40962, stopped: 'settled' })

    // The same by hand, on a session that has made nothing yet: every answer is the paint of the strokes, and all
    // but the one after the last event come before the run has ended.
    const other = await fresh(), kinds = ['density', 'magnetism', 'direction'] as const
    let from = performance.now(), worst = 0, answers = 0, beforeTheEnd = 0, ended = false
    const quads: number[] = []
    for await (const event of other.session.run(params, NONE)) {
      const waited = performance.now() - from
      if (event.kind === 'snapshot') { quads.push(event.stats.quads); ended = event.final }
      const kind = kinds[answers % 3], asking = performance.now()
      const answer = other.session.paint(kind, STROKES)!
      worst = Math.max(worst, waited + performance.now() - asking)
      expect(answer.kind).toBe(kind)
      expect(answer.values.some(value => value > 0.5)).toBe(true)
      answers++
      if (!ended) beforeTheEnd++
      from = performance.now()
    }
    expect(ended).toBe(true)
    expect(beforeTheEnd).toBeGreaterThanOrEqual(10)
    expect(worst).toBeLessThan(WAIT)
    // The run that was asked all the way is the run that was not.
    const quiet = await timeRun(other.session, params, NONE)
    expect(quads.at(-1)).toBe(quiet.stats.quads)
    expect(asked.stats.quads).toBe(quiet.stats.quads)
    session.dispose()
    other.session.dispose()
  })
})
