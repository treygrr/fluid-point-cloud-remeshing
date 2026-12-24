// An incremental run (docs/DESIGN.md, section 2.13): a run that builds on the last one that came to its end simulates
// only the cubes where something changed since, and every other cube stays where it came to rest, bit for bit.
// Whole runs through createSession, as the page runs them.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import {
  digest, modelFacts, quadsOnlyFaults, recordRun, surfaceFaults, ON_SURFACE, type SweepRun,
} from '../../../src/engine/invariants'
import { createSession } from '../../../src/engine/pipeline'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { cube, torus } from '../../../src/engine/testmeshes'
import type {
  Guides, Mirror, Params, RunEvent, Session, Snapshot, SourceInput, Stats, Stroke,
} from '../../../src/engine/types'

interface Run { start: Float32Array; mesh: Snapshot; stats: Stats; digests: string[]; record: SweepRun }
interface Model { session: Session; source: PreparedSource; middle: number[]; at(k: number): number[] }

async function loaded(make: () => SourceInput): Promise<Model> {
  const session = createSession(), info = await session.loadSource(make()), source = prepareSource(make())
  const samples = source.samples(97).positions
  return {
    session, source, middle: [0, 1, 2].map(a => (info.bboxMin[a] + info.bboxMax[a]) / 2),
    at: k => [...samples.subarray(((k * 7) % 97) * 3, ((k * 7) % 97) * 3 + 3)],
  }
}

/** A run followed to its end. `start` is where every cube started: snapshot 0, or what an incremental run says. */
async function run(
  { session, source }: Pick<Model, 'session' | 'source'>, guides: Guides, incremental: boolean,
  partial: Partial<Params> = {}, signal?: { cancelled: boolean }, cancelAt = -1,
): Promise<Run> {
  const seen: Extract<RunEvent, { kind: 'snapshot' }>[] = [], digests: string[] = [], params = makeParams(partial)
  async function* events(): AsyncGenerator<RunEvent> {
    for await (const event of session.run(params, guides, signal, incremental ? { incremental } : undefined)) {
      if (event.kind === 'snapshot') {
        seen.push(event)
        digests.push(digest(event.mesh))
        if (signal && event.pass === cancelAt) signal.cancelled = true
      }
      yield event
    }
  }
  const record = await recordRun(params, events(), source)
  const first = seen[0].mesh, last = seen[seen.length - 1]
  return { start: (first.starts ?? first.points).slice(), mesh: last.mesh, stats: last.stats, digests, record }
}

let made = 0
const stroke = (kind: Stroke['kind'], points: number[], radius: number, amount: number, more: Partial<Stroke> = {}): Stroke =>
  ({ id: `s${made++}`, kind, points, radius, amount, ...more })
/** A stroke along the surface from one place towards another, a tenth of the model long. */
function drawn(model: Model, kind: Stroke['kind'], from: number, radius: number, amount: number, more: Partial<Stroke> = {}): Stroke {
  const a = model.at(from), b = model.at(from + 1), hit = new SurfaceHit(), points: number[] = []
  const far = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1
  for (let i = 0; i <= 8; i++) {
    const t = ((i / 8) * 0.1 * model.source.diagonal) / far
    model.source.closest(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, hit)
    points.push(hit.x, hit.y, hit.z)
  }
  return stroke(kind, points, radius, amount, more)
}

const rowKey = (a: Float32Array, i: number): string => `${a[i * 3]},${a[i * 3 + 1]},${a[i * 3 + 2]}`
/** The cubes of `now` that rest bit for bit where the cube that started on the same vertex rested in `before`. */
function keptOf(before: Run, now: Run): number {
  const was = new Map<string, string>()
  for (let i = 0; i < before.stats.points; i++) was.set(rowKey(before.start, i), rowKey(before.mesh.points, i))
  let same = 0
  for (let i = 0; i < now.stats.points; i++) if (was.get(rowKey(now.start, i)) === rowKey(now.mesh.points, i)) same++
  return same
}
/** What the design asks of every result: quads only, the surface of the model, on it, none folded, at rest. */
function faultsOf(model: Model, now: Run): string[] {
  const faults = [...quadsOnlyFaults(now.record), ...surfaceFaults(now.record, modelFacts(model.source))]
  if (now.stats.folded > 0) faults.push(`${now.stats.folded} quads folded`)
  if (now.record.distMax > ON_SURFACE) faults.push(`off the surface by ${now.record.distMax}`)
  if (now.stats.stopped !== 'settled') faults.push(`stopped: ${now.stats.stopped}`)
  if (now.stats.dropped > 0) faults.push(`${now.stats.dropped} cubes dropped`)
  return faults
}

describe('an incremental run', () => {
  it('simulates only the cubes around a small stroke, and leaves every other cube where it was, bit for bit', async () => {
    const model = await loaded(torus)
    const first = await run(model, { strokes: [] }, true)
    expect(first.stats.simulated).toBeUndefined()                 // nothing to build on: a whole run
    const dab = stroke('density', model.at(1), 4, 0.5)
    const now = await run(model, { strokes: [dab] }, true)
    const simulated = now.stats.simulated as number
    expect(simulated).toBeGreaterThan(0)
    expect(simulated).toBeLessThan(0.05 * now.stats.points)
    expect(keptOf(first, now)).toBeGreaterThanOrEqual(now.stats.points - simulated)
    expect(faultsOf(model, now)).toEqual([])

    // The cubes are those of a whole run with the same strokes: the same number, on the same vertices.
    const whole = await run(await loaded(torus), { strokes: [dab] }, false)
    expect(now.stats.points).toBe(whole.stats.points)
    const onVertex = new Set<string>()
    for (let i = 0; i < whole.stats.points; i++) onVertex.add(rowKey(whole.start, i))
    let onTheirs = 0
    for (let i = 0; i < now.stats.points; i++) if (onVertex.has(rowKey(now.start, i))) onTheirs++
    expect(onTheirs).toBe(whole.stats.points)
    expect(Math.abs(now.stats.regular - whole.stats.regular)).toBeLessThan(0.03)
  })

  it('leaves a run that is not asked to build on the last one whole, bit for bit', async () => {
    const strokes = [stroke('density', (await loaded(torus)).at(1), 4, 0.5)]
    const fresh = await run(await loaded(torus), { strokes }, false)
    const model = await loaded(torus)
    await run(model, { strokes: [] }, false)
    const local = await run(model, { strokes }, true)
    expect(local.stats.simulated).toBeGreaterThan(0)
    const again = await run(model, { strokes }, false)             // what the Run button asks for
    expect(again.stats.simulated).toBeUndefined()
    expect(again.digests).toEqual(fresh.digests)
    // And asked for with other settings, or other mirror planes, the run is a whole one all the same.
    expect((await run(model, { strokes }, true, { density: 40 })).stats.simulated).toBeUndefined()
    const planes: Mirror = [model.middle[0], null, null]
    expect((await run(model, { strokes, mirror: planes }, true, { density: 40 })).stats.simulated).toBeUndefined()
    expect((await run(model, { strokes, mirror: planes }, true, { density: 40 })).stats.simulated).toBeDefined()
  })

  it('gives the same result for the same steps, and never builds on a run that was cancelled', async () => {
    const a = await loaded(torus), b = await loaded(torus)
    const dab = stroke('density', a.at(1), 4, 0.5), sticky = stroke('magnetism', a.at(7), 4, 1)
    const lower = drawn(a, 'density', 15, 4, -0.5)
    const steps: Stroke[][] = [[], [dab], [dab, sticky], [dab, sticky, lower], [dab, lower]]
    let before: Run | null = null
    for (const [k, strokes] of steps.entries()) {
      // In b a run with one stroke more is cancelled before each step: it must leave no trace.
      if (k > 0) {
        const signal = { cancelled: false }
        const stopped = await run(b, { strokes: [...strokes, drawn(b, 'density', 30 + k, 6, 1)] }, true, {}, signal, 3)
        expect(stopped.stats.stopped).toBe('cancelled')
      }
      const one = await run(a, { strokes }, true), other = await run(b, { strokes }, true)
      expect(other.digests.at(-1)).toBe(one.digests.at(-1))
      expect(other.stats.simulated).toBe(one.stats.simulated)
      if (before) expect(keptOf(before, one)).toBeGreaterThanOrEqual(one.stats.points - (one.stats.simulated as number))
      expect(faultsOf(a, one)).toEqual([])
      before = one
    }
  })

  it('simulates nothing where a change changes no value: the result is the one that is kept', async () => {
    const model = await loaded(cube)
    const first = await run(model, { strokes: [] }, true)
    // An erasing stroke over bare surface takes nothing away.
    const now = await run(model, { strokes: [stroke('density', model.at(3), 6, -0.5, { erase: true })] }, true)
    expect(now.stats.simulated).toBe(0)
    expect(now.stats.quads).toBe(first.stats.quads)
    expect(now.digests.at(-1)).toBe(first.digests.at(-1))
  })

  it('gives back the result of a run that is kept, asked for its settings and strokes again: undo and redo', async () => {
    const model = await loaded(torus)
    const dab = stroke('density', model.at(1), 4, 0.5), lower = drawn(model, 'density', 15, 4, -0.5)
    const first = await run(model, { strokes: [] }, true)
    const one = await run(model, { strokes: [dab] }, true), two = await run(model, { strokes: [dab, lower] }, true)
    expect(two.digests.at(-1)).not.toBe(one.digests.at(-1))
    // Undo, redo, undo twice: each time the mesh that was there, bit for bit, and no cube simulated.
    for (const [strokes, was] of [[[dab], one], [[dab, lower], two], [[dab], one], [[], first]] as const) {
      const again = await run(model, { strokes: [...strokes] }, true)
      expect(again.digests.at(-1)).toBe(was.digests.at(-1))
      expect(again.stats.simulated).toBe(0)
      expect(again.stats.quads).toBe(was.stats.quads)
    }
    // The next run builds on the one that was given back.
    const sticky = await run(model, { strokes: [stroke('magnetism', model.at(7), 4, 1)] }, true)
    expect(sticky.stats.simulated).toBeGreaterThan(0)
    expect(keptOf(first, sticky)).toBeGreaterThanOrEqual(sticky.stats.points - (sticky.stats.simulated as number))
    // A whole run is asked for by the Run button: it is not given back from what is kept.
    const whole = await run(model, { strokes: [] }, false)
    expect(whole.stats.simulated).toBeUndefined()
    expect(whole.digests).toEqual(first.digests)
  })

  // Raise, lower, erase, magnetism, direction, merge, a value on a point, undo: on a model with sharp edges, whose lines
  // the strokes cut, and on a closed smooth one; with the cloud made symmetric and without.
  for (const [name, make, mirrored] of [['cube', cube, true], ['torus', torus, false]] as const) {
    it(`keeps the checks of the design over a series of edits: ${name}${mirrored ? ', symmetric' : ''}`, async () => {
      const model = await loaded(make), full = await loaded(make)
      const planes: Mirror | undefined = mirrored ? [model.middle[0], null, null] : undefined
      const guides = (strokes: Stroke[]): Guides => (planes ? { strokes, mirror: planes } : { strokes })
      const more = planes ? { mirror: planes } : {}
      const vertex = (k: number): number[] => {
        const hit = new SurfaceHit(), at = model.at(k)
        model.source.closest(at[0], at[1], at[2], hit)
        const t = hit.triangle * 3, v = model.source.indices[t] * 3
        return [...model.source.positions.subarray(v, v + 3)]
      }
      const raise = stroke('density', model.at(1), 4, 0.5, more), band = drawn(model, 'density', 3, 4, 0.5, more)
      const lower = stroke('density', model.at(5), 5, -0.5, more), sticky = stroke('magnetism', model.at(7), 4, 1, more)
      const turn = drawn(model, 'direction', 9, 4, 0.5, more)
      const point = stroke('density', vertex(11), 0, 1, { single: true })
      const erase = stroke('density', model.at(1), 4, -0.5, { ...more, erase: true })
      const merged = stroke('merge', model.at(13), 5, 1, more)
      const steps: [string, Stroke[]][] = [
        ['raise', [raise]], ['a raising stroke', [raise, band]], ['lower', [raise, band, lower]],
        ['magnetism', [raise, band, lower, sticky]], ['direction', [raise, band, lower, sticky, turn]],
        ['a value on a point', [raise, band, lower, sticky, turn, point]], ['undo', [raise, band, lower, sticky, turn]],
        ['erase', [raise, band, lower, sticky, turn, erase]], ['undo', [raise, band, lower, sticky, turn]],
        ['merge', [raise, band, lower, sticky, turn, merged]], ['undo', [raise, band, lower, sticky, turn]],
        ['clear the density', [sticky, turn]],
      ]
      let before = await run(model, guides([]), true), local = 0, drift = 0
      const shown = new Map<string, Run>()                           // by the strokes: the result that was there
      for (const [label, strokes] of steps) {
        const now = await run(model, guides(strokes), true), whole = await run(full, guides(strokes), false)
        expect(faultsOf(model, now), label).toEqual([])
        expect(now.stats.points, label).toBe(whole.stats.points)
        const list = strokes.map(s => s.id).join(), was = shown.get(list)
        if (was) {
          // Undo: the mesh that was there.
          local++
          expect(now.digests.at(-1), label).toBe(was.digests.at(-1))
        } else if (now.stats.simulated !== undefined) {
          local++
          expect(keptOf(before, now), label).toBeGreaterThanOrEqual(now.stats.points - now.stats.simulated)
        }
        shown.set(list, now)
        drift += now.stats.regular - whole.stats.regular
        expect(now.stats.sineMean, label).toBeGreaterThan(whole.stats.sineMean - 0.05)
        before = now
      }
      expect(local).toBeGreaterThanOrEqual(steps.length - 2)        // a direction may turn the rows of the whole model
      // The share of vertices with four edges stays near that of whole runs with the same strokes, in the mean.
      expect(drift / steps.length).toBeGreaterThan(-0.04)
    })
  }
})
