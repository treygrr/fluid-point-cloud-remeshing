// createSession: ties the engine together and streams snapshots (docs/DESIGN.md, sections 2 and 3).
//
// Only the order of the steps is decided here. What a step does is in its own file under remesh/, and what it may rely
// on is in remesh/contract.ts.
import { ZERO_STATS } from './defaults'
import { exportResultObj } from './io/obj'
import { candidatesOf, fieldOf, newCache, paintOf, prepareContext, vertexPaint } from './remesh/context'
import { Cloud, K, toSnapshot, type Joined, type RunContext } from './remesh/contract'
import { LocalRun, buildsOn, remember, type Settled } from './remesh/incremental'
import { join } from './remesh/join'
import { measure, measureCloud, measureQuads } from './remesh/measure'
import { showPaint } from './remesh/paint'
import { plan } from './remesh/plan'
import { seed } from './remesh/seed'
import { settle } from './remesh/settle'
import { prepareSource, type PreparedSource } from './source'
import type { RunEvent, Session, Snapshot, Stats } from './types'

/** A cloud that is not at rest after this many rounds is joined as it is. */
export const MAX_PASSES = K.FLOW_ROUNDS + K.LATTICE_ROUNDS

/** The stages that a run reports, in their order, each with where it begins on the way from 0 to 1 that the fraction
 *  of a progress event goes. A stage that the session still holds from an earlier run is not reported. */
export const STAGES: readonly (readonly [string, number])[] = [
  ['Reading the Surface', 0], ['Finding Long Gaps', 0.02], ['Ordering the Vertices', 0.04], ['Reading the Paint', 0.06],
  ['Laying Directions', 0.07], ['Planning Rows', 0.1], ['Settling', 0.3], ['Joining into Quads', 0.9],
]
const SETTLING = 'Settling'

/** A stage that reports many times without knowing how often it will: after this many events it is half way. */
const HALF_WAY = 8

/** The runs that came to their end are kept, the newest ones, so that an incremental run with the settings and
 *  strokes of one of them gives that one back (2.13): this many at the most, */
const KEPT_RUNS = 12
/** and no more than this in bytes, the last one apart, which is always kept. */
const KEPT_BYTES = 256 * 1024 * 1024

interface KeptRun { key: string; settled: Settled; bytes: number }

/** What a run was asked for, as text: two runs with the same text have the same settings, strokes and planes. */
const askedFor = (params: unknown, guides: unknown): string => JSON.stringify([params, guides])

/** The bytes of the arrays that a kept run holds, each counted once. */
function bytesOf(settled: Settled): number {
  const seen = new Set<ArrayBufferLike>()
  let bytes = 0
  const count = (holder: object): void => {
    for (const value of Object.values(holder)) {
      if (!ArrayBuffer.isView(value) || seen.has(value.buffer)) continue
      seen.add(value.buffer)
      bytes += value.buffer.byteLength
    }
  }
  count(settled); count(settled.cloud); count(settled.joined); count(settled.joined.mesh)
  return bytes
}

export function createSession(): Session {
  let source: PreparedSource | null = null
  let result: { mesh: Snapshot; stats: Stats } | null = null
  // What is kept between the runs on one model. A new model gets a new one, so a run that is still going keeps its own.
  let cache = newCache()
  // The last run on this model that came to its end: what an incremental run builds on. A run that was cancelled
  // is never kept.
  let settled: Settled | null = null
  // And the runs before it that came to their end, the newest last, `settled` among them: undo, redo and a setting
  // put back ask for what one of them was asked for, and get its result as it was.
  let runs: KeptRun[] = []
  const keep = (key: string, kept: Settled): void => {
    runs = runs.filter(run => run.key !== key && run.settled !== kept)
    runs.push({ key, settled: kept, bytes: bytesOf(kept) })
    let bytes = 0
    for (let i = runs.length - 1; i >= 0; i--) {
      bytes += runs[i].bytes
      if (i < runs.length - 1 && (runs.length - i > KEPT_RUNS || bytes > KEPT_BYTES)) { runs = runs.slice(i + 1); break }
    }
    settled = kept
  }

  return {
    async loadSource(input, onProgress) {
      result = null
      source = null
      settled = null
      runs = []
      cache = newCache()
      source = prepareSource(input, { onProgress })
      return source.info
    },

    async *run(params, guides, signal, options) {
      if (!source) throw new Error('No model is loaded.')
      // The model as it is now, and what is kept of it: a run goes on with these when another model is loaded meanwhile.
      const model = source, kept = cache
      const began = performance.now(), times = { msFields: 0, msPlan: 0, msSettle: 0, msJoin: 0 }
      // Only the work of the engine is timed, not what the caller does between two events.
      const timed = <T>(part: keyof typeof times, work: () => T): T => {
        const from = performance.now()
        try {
          return work()
        } finally {
          times[part] += performance.now() - from
        }
      }

      // The fraction never goes back. `done` is how far the stage is, 0 to 1; a stage that cannot know is half way
      // after HALF_WAY events and never quite at its end.
      let fraction = 0, stageNow = '', eventsOfStage = 0
      const progress = (stage: string, done?: number): RunEvent => {
        eventsOfStage = stage === stageNow ? eventsOfStage + 1 : 0
        stageNow = stage
        const at = STAGES.findIndex(([name]) => name === stage)
        if (at >= 0) {
          const from = STAGES[at][1], to = at + 1 < STAGES.length ? STAGES[at + 1][1] : 1
          const part = done ?? eventsOfStage / (eventsOfStage + HALF_WAY)
          fraction = Math.max(fraction, Math.min(1, from + (to - from) * part))
        }
        return { kind: 'progress', stage, fraction }
      }

      const preparing = prepareContext(model, params, guides, kept)
      let prepared = timed('msFields', () => preparing.next())
      while (!prepared.done) {
        yield progress(prepared.value)
        prepared = timed('msFields', () => preparing.next())
      }
      // The last of the fields is made. The caller is heard once more before the cloud is laid on its vertices.
      if (stageNow) yield progress(stageNow)
      const ctx: RunContext = prepared.value

      // An incremental run (2.13) builds on the last run that came to its end, when that was a run of this model
      // with the same vertices, density and mirror planes. `local` is the run of the part that changed since; it
      // is null for a whole run.
      // Asked for what a run that is kept was asked for, it gives that run's result back, bit for bit: undo brings
      // back the mesh that was there, and redo the later one.
      const asked = askedFor(params, guides), last = settled
      const begin = (on: Settled): LocalRun | null => {
        // Should the part not be made, the run is a whole one.
        try {
          return timed('msPlan', () => LocalRun.begin(ctx, on))
        } catch {
          return null
        }
      }
      let base: Settled | null = null, local: LocalRun | null = null
      if (options?.incremental) {
        const same = runs.find(run => run.key === asked && buildsOn(run.settled, ctx))
        if (same) {
          base = same.settled
          local = begin(base)
          if (!local?.idle) { base = null; local = null }
        }
        if (!base && last && buildsOn(last, ctx)) {
          base = last
          local = begin(base)
        }
      }
      let cloud = local ? local.cloud : new Cloud()

      // `pass` counts the rounds of the simulation that are done. Snapshot 0 is the start of the cloud.
      let pass = 0, restMove = 0
      const snapshot = (final: boolean, stopped: Stats['stopped'], joined: Joined | null = null): RunEvent => {
        const { candidates } = ctx
        // The figures of the mesh stay 0 until there is one, and are read from the mesh itself: of what the join
        // says about it, only what cannot be seen in the result is taken.
        const measured = joined
          ? { points: cloud.count, ...measureQuads(ctx, joined.mesh, cloud.count), dropped: joined.dropped,
              splitParts: joined.splitParts }
          : local ? { points: cloud.count, distMax: local.furthestOff() / ctx.percentOfD } : measure(ctx, cloud)
        const stats: Stats = {
          ...ZERO_STATS,
          candidates: candidates.count, filled: candidates.filled, typicalEdge: candidates.typicalEdge / ctx.percentOfD,
          ...measured, ...measureCloud(ctx, cloud), restMove,
          ...times, passes: pass, ms: performance.now() - began, stopped,
        }
        if (local) stats.simulated = local.simulated
        // Where the cubes of an incremental run started is not where they are before its first round. The mesh that
        // is kept is not written to: it gets a copy of its own.
        const mesh = joined ? (local && pass === 0 ? { ...joined.mesh } : joined.mesh) : toSnapshot(cloud)
        if (local && pass === 0) mesh.starts = local.starts()
        // The result of the session is that of its model: a run on a model that is gone does not bring it back.
        if (source === model) result = { mesh, stats }
        return { kind: 'snapshot', pass, final, mesh, stats }
      }
      // A cancelled run gives the cloud as it is, without quads.
      const cancelled = (): boolean => signal?.cancelled === true

      if (local && !local.idle) {
        // The places of the part are laid before the first snapshot: should that fail, the run is a whole one, and
        // nothing of the part was shown.
        const part = local, planning = part.plan()
        try {
          for (let step = timed('msPlan', () => planning.next()); !step.done; step = timed('msPlan', () => planning.next())) {
            yield progress(step.value)
            if (cancelled()) { yield snapshot(true, 'cancelled'); return }
          }
        } catch {
          local = null
          cloud = new Cloud()
        }
      }
      if (!local) timed('msFields', () => seed(ctx, cloud))

      if (cancelled()) { yield snapshot(true, 'cancelled'); return }
      yield snapshot(false, 'settled')
      if (cancelled()) { yield snapshot(true, 'cancelled'); return }

      if (local?.idle && base) {
        // Nothing changed where a cube is: the result is the one that is kept, and the next run builds on it.
        if (source === model) keep(asked, base)
        yield snapshot(true, 'settled', base.joined)
        return
      }

      // The plan writes the cloud at its very end, so a run cancelled between two of its growths still has the cloud
      // of its start.
      if (!local) {
        const planning = plan(ctx, cloud)
        for (let step = timed('msPlan', () => planning.next()); !step.done; step = timed('msPlan', () => planning.next())) {
          yield progress(step.value)
          if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        }
      }

      // The round in which the cloud comes to rest, or the last one allowed, gives its snapshot after joining: that
      // is the final one.
      let stopped: Stats['stopped'] = 'maxPasses'
      const part = local, before = new Float32Array(part ? 0 : cloud.count * 3)
      while (pass < MAX_PASSES) {
        yield progress(SETTLING, pass / MAX_PASSES)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        let atRest: boolean
        if (part) {
          const round = timed('msSettle', () => part.round())
          atRest = round.atRest
          restMove = round.restMove
        } else {
          before.set(cloud.positions.subarray(0, cloud.count * 3))
          atRest = timed('msSettle', () => settle(ctx, cloud) === 0)
          restMove = furthestMove(cloud, before)
        }
        pass++
        if (atRest) { stopped = 'settled'; break }
        if (pass < MAX_PASSES) {
          yield snapshot(false, 'settled')
          if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        }
      }

      const joining = join(ctx, cloud, part?.standing())
      let joined = timed('msJoin', () => joining.next())
      while (!joined.done) {
        yield progress(joined.value)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        joined = timed('msJoin', () => joining.next())
      }
      // This run came to its end: the next one may build on it.
      if (source === model) keep(asked, part ? part.remembered(joined.value) : remember(ctx, cloud, joined.value))
      yield snapshot(true, stopped, joined.value)
    },

    current() {
      return result
    },

    exportObj() {
      return result ? exportResultObj(result.mesh) : ''
    },

    paintSurface() {
      if (!source) return null
      const field = fieldOf(source, cache)
      return { positions: field.positions, normals: field.vertexNormals, indices: field.indices }
    },

    paint(kind, guides) {
      if (!source) return null
      return showPaint(fieldOf(source, cache), paintOf(source, guides.strokes, cache), kind)
    },

    vertices(params) {
      if (!source) return null
      const candidates = candidatesOf(source, params, cache)
      return {
        positions: candidates.positions, normals: candidates.normals, spacing: candidates.spacing,
        modelVertices: candidates.modelVertices,
      }
    },

    paintAt(params, guides, point) {
      if (!source) return null
      return vertexPaint(source, params, guides, point, cache)
    },

    dispose() {
      source = null
      result = null
      settled = null
      runs = []
      cache = newCache()
    },
  }
}

/** The furthest that a cube moved in a round, in percent of its own side. */
function furthestMove(cloud: Cloud, before: Float32Array): number {
  const p = cloud.positions
  let worst = 0
  for (let i = 0; i < cloud.count; i++) {
    const o = i * 3
    const moved = Math.hypot(p[o] - before[o], p[o + 1] - before[o + 1], p[o + 2] - before[o + 2]) / cloud.sizes[i]
    if (moved > worst) worst = moved
  }
  return worst * 100
}
