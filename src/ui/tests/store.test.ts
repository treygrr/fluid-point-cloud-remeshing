// The store without a browser: strokes with undo and redo, the brush, what is painted, and what is kept of a run
// while the next one streams. The engine is a session in the test's own thread: see fakeEngine.ts.
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession } from '../../engine/pipeline'
import type { Session, Stroke } from '../../engine/types'
import { BRUSH_LIMITS, RUN_DELAY, STROKE_DELAY, parseBrush, useAppStore, useViewStore } from '../store'
import type { AppStore } from '../store'
import '../tools'
import { activateTool, activeTool, toolForShortcut } from '../tools/registry'
import { cubeOf, installFakeWorker, scriptedSession, until, wait } from './fakeEngine'
import type { Scripted } from './fakeEngine'

let scripted: Scripted
let makeSession: () => Session
const workers = installFakeWorker(() => makeSession())

const stroke = (id: string, kind: Stroke['kind'] = 'density', amount = 0.5): Stroke =>
  ({ id, kind, points: [0, 0, 1, 0.1, 0, 1], radius: 4, amount })
const ids = (store: AppStore): string => store.strokes.map(s => s.id).join(' ')

/** A store with a model, after the run that a new model starts by itself. */
async function loaded(rounds = 3, slow = 0): Promise<AppStore> {
  scripted = scriptedSession(rounds, slow)
  const store = useAppStore()
  await store.loadSample('cube')
  await until(() => store.status === 'done', 'the first run')
  return store
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  activateTool('orbit')
  makeSession = () => scripted.session
})
// A store that is left behind would go on following the tool of the bar.
afterEach(() => useAppStore().$dispose())

describe('strokes', () => {
  it('a new stroke starts a run after STROKE_DELAY, and strokes in quick succession start one', async () => {
    const store = await loaded()
    expect(scripted.log).toEqual(['load cube', 'run 1 with 0 strokes'])
    const at = performance.now()
    store.addStroke(stroke('a'))
    expect(store.status).toBe('done')                     // not at once
    await wait(STROKE_DELAY / 2)
    store.addStroke(stroke('b'))
    await wait(STROKE_DELAY / 4)
    expect(scripted.began).toHaveLength(1)                // the second stroke put the run off
    await until(() => scripted.began.length === 2, 'the run after the strokes')
    expect(scripted.began[1] - at).toBeGreaterThanOrEqual(STROKE_DELAY * 1.5 - 5)
    expect(scripted.began[1] - at).toBeLessThan(STROKE_DELAY * 1.5 + 200)
    expect(scripted.log.at(-1)).toBe('run 2 with 2 strokes')
    await until(() => store.status === 'done', 'its end')
    await wait(RUN_DELAY + 50)
    expect(scripted.began).toHaveLength(2)                // and no further one
    // The run that follows a change by itself builds on the run before; the run that is asked for is a whole one.
    await store.run()
    expect(scripted.incremental).toEqual([false, true, false])
  })

  it('with Auto Run off a stroke waits for Run', async () => {
    const store = await loaded()
    store.autoRun = false
    store.addStroke(stroke('a'))
    await wait(RUN_DELAY + 80)
    expect(scripted.began).toHaveLength(1)
    await store.run()
    expect(scripted.log.at(-1)).toBe('run 2 with 1 strokes')
  })

  it('undo and redo walk whole lists', async () => {
    const store = await loaded()
    expect([store.canUndo, store.canRedo]).toEqual([false, false])
    store.addStroke(stroke('a'))
    store.addStroke(stroke('b', 'magnetism'))
    store.addStroke(stroke('c'))
    const three = store.strokes
    expect(ids(store)).toBe('a b c')
    store.clearStrokes('density')                         // one step, however many strokes it takes
    expect(ids(store)).toBe('b')
    expect([store.canUndo, store.canRedo]).toEqual([true, false])

    store.undo()
    expect(store.strokes).toBe(three)                     // the list that was, not a copy with the same strokes
    expect(store.canRedo).toBe(true)
    store.undo()
    expect(ids(store)).toBe('a b')
    store.undo(); store.undo()
    expect(ids(store)).toBe('')
    expect(store.canUndo).toBe(false)
    store.undo()                                          // nothing to go back to
    expect(ids(store)).toBe('')

    store.redo(); store.redo(); store.redo(); store.redo()
    expect(ids(store)).toBe('b')
    expect(store.canRedo).toBe(false)
    store.redo()
    expect(ids(store)).toBe('b')

    store.undo(); store.undo()
    expect(ids(store)).toBe('a b')
    store.addStroke(stroke('d'))                          // a new stroke empties redo
    expect(store.canRedo).toBe(false)
    expect(ids(store)).toBe('a b d')
    store.clearStrokes()
    expect(ids(store)).toBe('')
    store.undo()
    expect(ids(store)).toBe('a b d')
    store.setStrokes([stroke('x')])                       // a list from outside is a step too
    store.undo()
    expect(ids(store)).toBe('a b d')
    const steps = store.strokes
    store.clearStrokes('direction')                       // nothing of that kind: no step
    expect(store.strokes).toBe(steps)
  })

  it('undo and redo each start a run with the list they bring back', async () => {
    const store = await loaded()
    store.addStroke(stroke('a'))
    store.addStroke(stroke('b'))
    expect((await store.run()).stopped).toBe('settled')
    expect(scripted.log.at(-1)).toBe('run 2 with 2 strokes')
    store.undo()
    await until(() => scripted.began.length === 3, 'the run after undo')
    expect(scripted.log.at(-1)).toBe('run 3 with 1 strokes')
    await until(() => store.status === 'done', 'its end')
    store.redo()
    await until(() => scripted.began.length === 4, 'the run after redo')
    expect(scripted.log.at(-1)).toBe('run 4 with 2 strokes')
    await until(() => store.status === 'done', 'its end')
  })
})

describe('what is kept of a run', () => {
  it('start is snapshot 0; the result survives while a new run streams and is replaced by its final snapshot', async () => {
    const store = await loaded(3, 25)
    const first = store.result
    expect(first?.points).toEqual(cubeOf(1, 3))
    expect(first?.quads).toHaveLength(4)
    expect(store.snapshot).toBe(first)
    expect(store.resultStats?.passes).toBe(3)
    expect(store.start?.points).toEqual(cubeOf(1, 0))
    expect(store.start?.quads).toHaveLength(0)

    const running = store.run()
    expect(store.result).toBe(first)
    await until(() => store.snapshot !== first, 'a snapshot of the second run')
    expect(store.status).toBe('running')
    expect(store.snapshot?.quads).toHaveLength(0)
    expect(store.snapshot?.points[0]).toBe(2)
    expect(store.start?.points).toEqual(cubeOf(2, 0))     // of the run that is shown
    expect(store.result).toBe(first)                      // still there
    expect(store.resultStats?.passes).toBe(3)
    await until(() => (store.snapshot?.points[1] ?? 0) >= 2, 'a later round')
    expect(store.result).toBe(first)
    expect(store.start?.points).toEqual(cubeOf(2, 0))

    expect((await running).quads).toBe(1)
    expect(store.result).not.toBe(first)
    expect(store.result?.points).toEqual(cubeOf(2, 3))
    expect(store.result).toBe(store.snapshot)
    expect(store.stats).toBe(store.resultStats)
  })

  it('a cancelled run leaves the result that was there', async () => {
    const store = await loaded(50, 10)
    const first = store.result
    expect(first?.quads).toHaveLength(4)
    const running = store.run()
    await until(() => (store.snapshot?.points[0] ?? 0) === 2 && (store.snapshot?.points[1] ?? 0) >= 2, 'the second run')
    store.cancel()
    expect((await running).stopped).toBe('cancelled')
    expect(store.snapshot?.quads).toHaveLength(0)
    expect(store.stats?.stopped).toBe('cancelled')
    expect(store.result).toBe(first)
    expect(store.resultStats?.stopped).toBe('settled')
    expect(store.start?.points).toEqual(cubeOf(2, 0))
  })

  it('a model change empties strokes, undo, redo, the result and the paint', async () => {
    const store = await loaded()
    store.setTool('density')
    store.addStroke(stroke('a'))
    store.addStroke(stroke('b'))
    store.undo()
    store.setStrokeInHand(stroke('hand'))
    await store.paintSettled()
    await store.run()
    expect([store.canUndo, store.canRedo]).toEqual([true, true])
    expect(store.paintSurface?.positions).toHaveLength(9)
    expect(store.paintValues?.values[0]).toBe(2)          // one in the list and the one in hand
    expect(store.result).not.toBeNull()
    const surface = store.paintSurface

    const loading = store.loadSample('plate')
    expect(ids(store)).toBe('a')                          // until the new model is there, the old one is
    await loading
    expect(store.source?.name).toBe('plate')
    expect(store.strokes).toEqual([])
    expect([store.canUndo, store.canRedo]).toEqual([false, false])
    expect(store.strokeInHand).toBeNull()
    expect([store.start, store.result, store.resultStats, store.snapshot, store.stats]).toEqual([null, null, null, null, null])
    expect([store.paintSurface, store.paintValues]).toEqual([null, null])
    store.undo(); store.redo()
    expect(store.strokes).toEqual([])

    // The brush is still selected: the surface of the new model is asked for, and its paint, which is none.
    await store.paintSettled()
    expect(store.tool).toBe('density')
    expect(store.paintSurface).not.toBeNull()
    expect(store.paintSurface).not.toBe(surface)
    expect(store.paintValues?.values[0]).toBe(0)
    await until(() => store.status === 'done', 'the run of the new model')
    const runs = scripted.log.slice(scripted.log.indexOf('load plate')).filter(line => line.startsWith('run'))
    expect(runs).toEqual(['run 3 with 0 strokes'])       // one run, without the strokes of the model before
  })
})

describe('paint', () => {
  it('asks for the surface once per model, when a brush is first selected, and for the paint at every change', async () => {
    const store = await loaded()
    const asked = (type: string): number => workers.sent().filter(message => message.type === type).length
    const surfaces = asked('paintSurface'), paints = asked('paint')
    store.addStroke(stroke('a'))
    store.addStroke(stroke('m', 'magnetism'))
    await store.paintSettled()
    expect([asked('paintSurface') - surfaces, asked('paint') - paints]).toEqual([0, 0])     // no brush, no paint
    expect([store.paintSurface, store.paintValues]).toEqual([null, null])

    store.setTool('density')
    await store.paintSettled()
    expect(asked('paintSurface') - surfaces).toBe(1)
    expect(store.paintSurface).toEqual(scripted.surface)
    expect(store.paintValues).toEqual({ kind: 'density', values: new Float32Array([1, 2, 0]), directions: new Float32Array(0) })

    store.addStroke(stroke('b'))                          // the strokes change
    await store.paintSettled()
    expect([...store.paintValues!.values]).toEqual([2, 3, 0])
    store.setTool('magnetism')                            // the brush changes
    await store.paintSettled()
    expect(store.paintValues?.kind).toBe('magnetism')
    expect([...store.paintValues!.values]).toEqual([1, 3, 0])
    store.undo()
    await store.paintSettled()
    expect([...store.paintValues!.values]).toEqual([1, 2, 0])
    expect(asked('paintSurface') - surfaces).toBe(1)      // still the one surface

    store.setTool(null)
    expect(store.paintValues).toBeNull()
    await store.paintSettled()
    expect(store.paintValues).toBeNull()
    expect(store.paintSurface).not.toBeNull()             // kept for the next brush
    await until(() => store.status === 'done', 'the last run')
  })

  it('paints the stroke in hand as the last of the list, with one request on its way at a time', async () => {
    const store = await loaded()
    store.autoRun = false
    store.setTool('density')
    store.addStroke(stroke('a'))
    await store.paintSettled()
    const before = workers.sent().filter(message => message.type === 'paint').length
    let seen = 0
    for (let n = 1; n <= 60; n++) {                       // a drag: a longer stroke at every move
      store.setStrokeInHand({ ...stroke('hand'), points: Array.from({ length: n * 3 }, (_, i) => i) })
      if (n % 3 === 0) await wait(1)
      if ((store.paintValues?.values[0] ?? 0) === 2) seen++
    }
    expect(seen).toBeGreaterThan(0)                       // shown while the drag goes on, not only after it
    expect(store.strokes).toHaveLength(1)                 // it is not in the list
    await store.paintSettled()
    expect([...store.paintValues!.values]).toEqual([2, 2, 0])
    const last = workers.sent().filter(message => message.type === 'paint').at(-1)
    expect(last?.type === 'paint' && last.guides.strokes.at(-1)?.points).toHaveLength(180)
    expect(workers.paintsAtOnce()).toBe(1)
    expect(workers.sent().filter(message => message.type === 'paint').length - before).toBeLessThan(60)

    // It joins the list and leaves the hand in one go: the paint stays as it is.
    store.addStroke(store.strokeInHand!)
    store.setStrokeInHand(null)
    expect([...store.paintValues!.values]).toEqual([2, 2, 0])
    await store.paintSettled()
    expect([...store.paintValues!.values]).toEqual([2, 2, 0])
    expect(scripted.began).toHaveLength(1)                // a stroke in hand started no run
  })

  it('does not wait for a run', async () => {
    const store = await loaded(200, 5)
    const running = store.run()
    await until(() => (store.snapshot?.points[0] ?? 0) === 2, 'the second run')
    store.setTool('direction')
    await store.paintSettled()
    expect(store.status).toBe('running')
    expect(store.paintValues?.kind).toBe('direction')
    store.cancel()
    await running
  })
})

describe('the brush', () => {
  it('starts at radius 4 and strength 0.5, and stays within its limits', async () => {
    const store = await loaded()
    expect(store.brush).toEqual({ radius: 4, strength: 0.5 })
    store.setBrush({ radius: 10 })
    expect(store.brush).toEqual({ radius: 10, strength: 0.5 })
    store.setBrush({ radius: 99, strength: 0 })
    expect(store.brush).toEqual({ radius: 25, strength: 0.05 })
    store.setBrush({ radius: 0.01, strength: 7 })
    expect(store.brush).toEqual({ radius: 0.1, strength: 1 })
    store.setBrush({ radius: NaN, strength: 0.3 })
    expect(store.brush).toEqual({ radius: 0.1, strength: 0.3 })
    store.setBrush({ radius: 0.4 })                       // a narrow brush is a brush
    expect(store.brush.radius).toBe(0.4)
    store.brush.radius = 1000                             // written past setBrush
    expect(store.brush.radius).toBe(BRUSH_LIMITS.radius.max)
    expect(scripted.began).toHaveLength(1)                // the brush is no setting of a run
    await wait(RUN_DELAY + 50)
    expect(scripted.began).toHaveLength(1)
  })

  it('is kept in storage, and read back by the next page', async () => {
    const store = await loaded()
    store.setBrush({ radius: 12.5, strength: 0.8 })
    expect(parseBrush(localStorage.getItem('fpcr.brush'))).toEqual({ radius: 12.5, strength: 0.8 })
    store.$dispose()
    setActivePinia(createPinia())
    expect(useAppStore().brush).toEqual({ radius: 12.5, strength: 0.8 })
    expect(parseBrush('{')).toEqual({ radius: 4, strength: 0.5 })
    expect(parseBrush('null')).toEqual({ radius: 4, strength: 0.5 })
    expect(parseBrush(JSON.stringify({ radius: 'wide', strength: 3 }))).toEqual({ radius: 4, strength: 1 })
  })

  it('the selected brush and the tool of the bar are one thing', async () => {
    const store = await loaded()
    expect(store.tool).toBeNull()
    expect(activeTool.value.id).toBe('orbit')
    store.setTool('magnetism')
    expect(activeTool.value.id).toBe('magnetism')
    activateTool(toolForShortcut('f')!.id)
    expect(store.tool).toBe('direction')
    activateTool(toolForShortcut('D')!.id)
    expect(store.tool).toBe('density')
    activateTool('orbit')                                 // what Escape does
    expect(store.tool).toBeNull()
    store.setTool('density')
    store.setStrokeInHand(stroke('hand'))
    store.setTool(null)
    expect(activeTool.value.id).toBe('orbit')
    expect(store.strokeInHand).toBeNull()                 // a stroke does not outlast its brush
  })

  it('quads and paint are shown unless switched off', () => {
    expect(useViewStore().settings).toEqual({
      original: true, source: true, sourceEdges: false, sourceSmooth: false,
      fluid: true, quads: true, edges: true, smooth: false, cloud: true, cubesWhenDone: false, kept: true,
      paint: true, mirror: true, seams: true,
    })
  })
})

describe('with the engine itself', () => {
  it('a run ends with quads, starts on vertices of the model, and a stroke is painted and run', async () => {
    makeSession = createSession
    const store = useAppStore()
    const info = await store.loadSample('cube')
    await until(() => store.status === 'done', 'the first run', 30_000)
    expect(store.result?.quads.length).toBeGreaterThan(0)
    expect(store.result).toBe(store.snapshot)
    const vertices = new Set<string>(), p = store.sourceMesh!.positions
    for (let i = 0; i < p.length; i += 3) vertices.add(`${p[i]} ${p[i + 1]} ${p[i + 2]}`)
    const start = store.start!
    expect(start.points.length / 3).toBe(store.stats!.points)
    for (let i = 0; i < start.points.length; i += 3) {
      expect(vertices.has(`${start.points[i]} ${start.points[i + 1]} ${start.points[i + 2]}`)).toBe(true)
    }

    // A dab in the middle of the top of the cube, as wide as a tenth of the diagonal.
    const first = store.result
    store.setTool('density')
    store.addStroke({ id: 'dab', kind: 'density', points: [0, 0, 1], radius: 10, amount: 1 })
    await store.paintSettled()
    const surface = store.paintSurface!, values = store.paintValues!
    expect(values.values).toHaveLength(surface.positions.length / 3)
    const reach = info.diagonal * 0.1
    let painted = 0
    for (let v = 0; v < values.values.length; v++) {
      if (values.values[v] === 0) continue
      painted++
      const far = Math.hypot(surface.positions[v * 3], surface.positions[v * 3 + 1], surface.positions[v * 3 + 2] - 1)
      expect(far).toBeLessThanOrEqual(reach)
    }
    expect(painted).toBeGreaterThan(20)
    await until(() => store.status === 'running', 'the run that the stroke starts')
    await until(() => store.status === 'done', 'its end', 30_000)
    expect(store.result).not.toBe(first)
    expect(store.result!.quads.length).toBeGreaterThan(0)
    expect(store.stats!.points).toBeGreaterThan(start.points.length / 3)     // more points where it was painted
  })
})
