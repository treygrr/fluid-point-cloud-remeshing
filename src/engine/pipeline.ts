// createSession: ties the engine together and streams snapshots (docs/DESIGN.md, sections 2 and 3).
//
// Only the order of the steps is decided here. What a step does is in its own file under remesh/, and what it may rely
// on is in remesh/contract.ts.
import { ZERO_STATS } from './defaults'
import { exportResultObj } from './io/obj'
import { candidatesOf, fieldOf, newCache, paintOf, prepareContext, vertexPaint } from './remesh/context'
import { Cloud, K, toSnapshot, type Joined, type RunContext } from './remesh/contract'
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

export function createSession(): Session {
  let source: PreparedSource | null = null
  let result: { mesh: Snapshot; stats: Stats } | null = null
  // What is kept between the runs on one model. A new model gets a new one, so a run that is still going keeps its own.
  let cache = newCache()

  return {
    async loadSource(input, onProgress) {
      result = null
      source = null
      cache = newCache()
      source = prepareSource(input, { onProgress })
      return source.info
    },

    async *run(params, guides, signal) {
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
      const cloud = new Cloud()
      timed('msFields', () => seed(ctx, cloud))

      // `pass` counts the rounds of the simulation that are done. Snapshot 0 is the start of the cloud.
      let pass = 0, restMove = 0
      const snapshot = (final: boolean, stopped: Stats['stopped'], joined: Joined | null = null): RunEvent => {
        const { candidates } = ctx
        // The figures of the mesh stay 0 until there is one, and are read from the mesh itself: of what the join
        // says about it, only what cannot be seen in the result is taken.
        const measured = joined
          ? { points: cloud.count, ...measureQuads(ctx, joined.mesh, cloud.count), dropped: joined.dropped,
              splitParts: joined.splitParts }
          : measure(ctx, cloud)
        const stats: Stats = {
          ...ZERO_STATS,
          candidates: candidates.count, filled: candidates.filled, typicalEdge: candidates.typicalEdge / ctx.percentOfD,
          ...measured, ...measureCloud(ctx, cloud), restMove,
          ...times, passes: pass, ms: performance.now() - began, stopped,
        }
        const mesh = joined ? joined.mesh : toSnapshot(cloud)
        // The result of the session is that of its model: a run on a model that is gone does not bring it back.
        if (source === model) result = { mesh, stats }
        return { kind: 'snapshot', pass, final, mesh, stats }
      }
      // A cancelled run gives the cloud as it is, without quads.
      const cancelled = (): boolean => signal?.cancelled === true

      if (cancelled()) { yield snapshot(true, 'cancelled'); return }
      yield snapshot(false, 'settled')
      if (cancelled()) { yield snapshot(true, 'cancelled'); return }

      // The plan writes the cloud at its very end, so a run cancelled between two of its growths still has the cloud
      // of its start.
      const planning = plan(ctx, cloud)
      for (let step = timed('msPlan', () => planning.next()); !step.done; step = timed('msPlan', () => planning.next())) {
        yield progress(step.value)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
      }

      // The round in which the cloud comes to rest, or the last one allowed, gives its snapshot after joining: that
      // is the final one.
      let stopped: Stats['stopped'] = 'maxPasses'
      const before = new Float32Array(cloud.count * 3)
      while (pass < MAX_PASSES) {
        yield progress(SETTLING, pass / MAX_PASSES)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        before.set(cloud.positions.subarray(0, cloud.count * 3))
        const atRest = timed('msSettle', () => settle(ctx, cloud) === 0)
        pass++
        restMove = furthestMove(cloud, before)
        if (atRest) { stopped = 'settled'; break }
        if (pass < MAX_PASSES) {
          yield snapshot(false, 'settled')
          if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        }
      }

      const joining = join(ctx, cloud)
      let joined = timed('msJoin', () => joining.next())
      while (!joined.done) {
        yield progress(joined.value)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        joined = timed('msJoin', () => joining.next())
      }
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
