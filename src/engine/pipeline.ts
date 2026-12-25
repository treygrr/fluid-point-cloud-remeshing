// createSession: ties the engine together and streams snapshots (docs/DESIGN.md).
//
// Only the order of the steps is decided here. What a step does is in its own file under remesh/, and what it may rely
// on is in remesh/contract.ts.
import { alone, bake, type Finished } from './bake/bake'
import { writeFiles } from './bake/files'
import type { Painted } from './bake/paint'
import { ZERO_STATS } from './defaults'
import { exportResultObj } from './io/obj'
import { Growth } from './remesh/bonds'
import { B, drag, follow, grab, keep, relax, restore, save, type Grab, type Saved } from './remesh/brush'
import { newCache, prepareContext } from './remesh/context'
import { Cloud, toSnapshot, type RunContext } from './remesh/contract'
import { Ease } from './remesh/ease'
import { measureQuads } from './remesh/measure'
import { buildPlan } from './remesh/plan'
import { rebuild } from './remesh/rebuild'
import { seed } from './remesh/seed'
import { Fluid, filmOf, linksOf, type Film } from './remesh/tension'
import { prepareSource, type PreparedSource } from './source'
import type { BrushTool, RunEvent, Session, Snapshot, Stats } from './types'

const PLANNING = 'Planning the Squares'
const SIMULATING = 'Simulating Surface Tension'
const RELAXING = 'Relaxing the Film'

/** The stages that a run reports, in their order, each with where it begins on the way from 0 to 1 that the fraction
 *  of a progress event goes. A stage that the session still holds from an earlier run is not reported. */
export const STAGES: readonly (readonly [string, number])[] = [
  ['Reading the Surface', 0], ['Finding Long Gaps', 0.03], ['Ordering the Vertices', 0.06], ['Laying Directions', 0.08],
  [PLANNING, 0.1], [SIMULATING, 0.6], [RELAXING, 0.9],
]

/** Between two snapshots of the rounds at least this many ms pass: a page draws no more often. */
const SNAPSHOT_EVERY = 30

/** Gives the snapshot of a film at rest its anchors and what its spheres are connected to. Returns the share of the
 *  spheres that have something on all four sides. */
function dress(mesh: Snapshot, cloud: Cloud, film: Film, fluid: Fluid): number {
  const links = linksOf(cloud, fluid)
  mesh.anchors = film.anchors
  mesh.links = links.pairs
  mesh.open = links.open
  return cloud.count ? links.whole / cloud.count : 0
}

/** A film at rest, and what it was simulated with: what the rebuild starts from. */
interface Settled {
  ctx: RunContext; cloud: Cloud; film: Film; fluid: Fluid
  /** The strokes that can be taken back and done again, and the stroke that is being made. */
  undo: Saved[]; redo: Saved[]
  stroke: { tool: BrushTool; radius: number; strength: number; held: Grab | null } | null
}

export function createSession(): Session {
  let source: PreparedSource | null = null
  let result: { fluid: Snapshot; mesh: Snapshot | null; stats: Stats } | null = null
  // What is kept between the runs on one model. A new model gets a new one, so a run that is still going keeps its own.
  let cache = newCache()
  // The film of the last run that came to rest. A run that was cancelled leaves none.
  let settled: Settled | null = null
  // What the file has besides the shape, for baking, and what the last bake left to write files from.
  let painted: Painted | null = null
  let finished: Finished | null = null

  return {
    async loadSource(input, onProgress) {
      result = null
      source = null
      settled = null
      painted = finished = null
      cache = newCache()
      source = prepareSource(input, { onProgress })
      if (input.skin) painted = { ...input.skin, positions: input.positions, indices: input.indices, materials: [], pictures: [] }
      return source.info
    },

    async *run(params, signal) {
      if (!source) throw new Error('No model is loaded.')
      const model = source, kept = cache
      const began = performance.now(), times = { msFields: 0, msFluid: 0 }
      const timed = <R>(part: keyof typeof times, work: () => R): R => {
        const from = performance.now()
        try {
          return work()
        } finally {
          times[part] += performance.now() - from
        }
      }

      let fraction = 0
      const progress = (stage: string, done = 0): RunEvent => {
        const at = STAGES.findIndex(([name]) => name === stage)
        if (at >= 0) {
          const from = STAGES[at][1], to = at + 1 < STAGES.length ? STAGES[at + 1][1] : 1
          fraction = Math.max(fraction, Math.min(1, from + (to - from) * done))
        }
        return { kind: 'progress', stage, fraction }
      }

      const preparing = prepareContext(model, params, kept)
      let prepared = timed('msFields', () => preparing.next())
      while (!prepared.done) {
        yield progress(prepared.value)
        prepared = timed('msFields', () => preparing.next())
      }
      const ctx: RunContext = prepared.value

      const cloud = new Cloud()
      timed('msFields', () => seed(ctx, cloud))
      const fluid = new Fluid(cloud.count)
      if (source === model) settled = null

      let pass = 0, restMove = 0, relaxed = 0, holds = 0
      const snapshot = (final: boolean, stopped: Stats['stopped'], film: Film | null = null): RunEvent => {
        const { candidates } = ctx, { count, positions: p, starts: s, sizes } = cloud
        let travel = 0
        for (let i = 0; i < count; i++) {
          const o = i * 3
          travel += Math.hypot(p[o] - s[o], p[o + 1] - s[o + 1], p[o + 2] - s[o + 2]) / sizes[i]
        }
        const mesh = toSnapshot(cloud)
        const connected = film ? timed('msFluid', () => dress(mesh, cloud, film, fluid)) : 0
        const stats: Stats = {
          ...ZERO_STATS,
          spheres: count, loose: fluid.loose, rounds: pass, ms: performance.now() - began, stopped,
          candidates: candidates.count, filled: candidates.filled, typicalEdge: candidates.typicalEdge / ctx.percentOfD,
          holds, restMove: restMove * 100, travelMean: count ? travel / count : 0,
          added: fluid.added, dropped: fluid.dropped, relaxed, connected, ...times,
        }
        if (source === model) result = { fluid: mesh, mesh: null, stats }
        return { kind: 'snapshot', pass, final, mesh, stats }
      }
      const cancelled = (): boolean => signal?.cancelled === true

      if (cancelled()) { yield snapshot(true, 'cancelled'); return }
      // Snapshot 0: every sphere on its vertex.
      yield snapshot(false, 'settled')
      let shown = performance.now()

      // Where every sphere will go, and what will be on its sides, for the whole model at once.
      const planning = timed('msFields', () => buildPlan(ctx, PLANNING))
      let planned = planning.next(), steps = 0
      while (!planned.done) {
        yield progress(planned.value, steps++ / 3)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        planned = timed('msFields', () => planning.next())
      }
      const plan = planned.value
      for (let k = 0; k < plan.knots; k++) if (!Number.isNaN(plan.held[k * 3])) holds++

      const growth = new Growth(ctx, cloud, plan, fluid)
      for (;;) {
        yield progress(SIMULATING, growth.fraction)
        if (cancelled()) { yield snapshot(true, 'cancelled'); return }
        restMove = timed('msFluid', () => growth.advance())
        pass++
        if (growth.done) break
        if (performance.now() - shown >= SNAPSHOT_EVERY) {
          yield snapshot(false, 'settled')
          shown = performance.now()
        }
      }

      // The simulation is complete. Now the whole film is relaxed, as many times as was asked for.
      const passes = Math.max(0, Math.round(params.relaxPasses))
      let film = timed('msFluid', () => filmOf(ctx, cloud, fluid))
      if (passes > 0) {
        const ease = timed('msFluid', () => new Ease(ctx, cloud, fluid, film))
        while (relaxed < passes) {
          yield progress(RELAXING, relaxed / passes)
          if (cancelled()) { yield snapshot(true, 'cancelled'); return }
          restMove = timed('msFluid', () => ease.pass())
          relaxed++
          if (performance.now() - shown >= SNAPSHOT_EVERY || relaxed === passes) {
            timed('msFluid', () => ease.settle())
            yield snapshot(false, 'settled')
            shown = performance.now()
          }
        }
        film = timed('msFluid', () => filmOf(ctx, cloud, fluid))
      }
      if (source === model) settled = { ctx, cloud, film, fluid, undo: [], redo: [], stroke: null }
      yield progress(RELAXING, 1)
      yield snapshot(true, 'settled', film)
    },

    async rebuild() {
      if (!settled || !result) throw new Error('There is no fluid at rest to rebuild from. Run the simulation first.')
      const { ctx, cloud, film, fluid } = settled, from = result
      const began = performance.now()
      const steps = rebuild(ctx, cloud, fluid, film)
      let step = steps.next()
      while (!step.done) step = steps.next()
      const { mesh, corner, direct } = step.value

      // The squares that are a face of the mesh as they are: the same four vertices.
      let whole = direct ? cloud.count : 0
      if (!direct) {
        const faces = new Set<string>(), key = (a: number, b: number, c: number, d: number): string =>
          [a, b, c, d].sort((x, y) => x - y).join(',')
        for (let q = 0; q + 3 < mesh.quads.length; q += 4) faces.add(key(mesh.quads[q], mesh.quads[q + 1], mesh.quads[q + 2], mesh.quads[q + 3]))
        for (let i = 0; i < cloud.count; i++) if (faces.has(key(corner[i * 4], corner[i * 4 + 1], corner[i * 4 + 2], corner[i * 4 + 3]))) whole++
      }
      // The anchors that lie with three others, or are held.
      const together = new Uint16Array(film.knots), anchors = cloud.count * 4
      for (let a = 0; a < anchors; a++) together[corner[a]]++
      let bonded = 0
      for (let a = 0; a < anchors; a++) if (together[corner[a]] >= 4 || film.held[corner[a]]) bonded++
      const stats: Stats = {
        ...from.stats,
        bonded: anchors ? bonded / anchors : 0,
        whole: cloud.count ? whole / cloud.count : 0,
        ...measureQuads(ctx, mesh),
        msRebuild: performance.now() - began,
      }
      if (result === from) result = { fluid: from.fluid, mesh, stats }
      return { mesh, stats }
    },

    brush(event) {
      if (!settled || !result) throw new Error('There is no fluid at rest to brush. Run the simulation first.')
      const s = settled, { ctx, cloud } = s
      if (event.phase === 'begin') {
        keep(s.undo, save(cloud))
        s.redo.length = 0
        const { tool, radius, strength } = event
        s.stroke = { tool, radius, strength, held: tool === 'move' ? grab(cloud, event.point, event.normal, radius) : null }
        if (tool === 'relax') relax(ctx, cloud, s.fluid, event.point, event.normal, radius, strength)
      } else if (event.phase === 'drag' && s.stroke) {
        const { tool, radius, strength, held } = s.stroke
        if (tool === 'move' && held) {
          drag(ctx, cloud, held, event.delta, strength)
          follow(ctx, cloud, s.fluid, held, event.point, event.normal, radius, B.FOLLOW_ROUNDS)
        }
        if (tool === 'relax') relax(ctx, cloud, s.fluid, event.point, event.normal, radius, strength)
      } else if (event.phase === 'end') {
        const { tool, radius, held } = s.stroke ?? { tool: 'relax', radius: 0, held: null }
        if (tool === 'move' && held) follow(ctx, cloud, s.fluid, held, event.point, event.normal, radius, B.SETTLE_ROUNDS)
        s.stroke = null
        s.film = filmOf(ctx, cloud, s.fluid)
      }
      const mesh = toSnapshot(cloud)
      if (event.phase !== 'end') {
        result = { fluid: mesh, mesh: null, stats: result.stats }
        return { mesh, undo: s.undo.length, redo: s.redo.length }
      }
      const connected = dress(mesh, cloud, s.film, s.fluid)
      result = { fluid: mesh, mesh: null, stats: { ...result.stats, connected } }
      return { mesh, undo: s.undo.length, redo: s.redo.length, connected }
    },

    history(step) {
      if (!settled || !result) throw new Error('There is no fluid at rest. Run the simulation first.')
      const s = settled, { ctx, cloud } = s
      const from = step < 0 ? s.undo : s.redo, to = step < 0 ? s.redo : s.undo
      const saved = from.pop()
      if (saved) {
        to.push(save(cloud))
        restore(cloud, saved)
        s.stroke = null
        s.film = filmOf(ctx, cloud, s.fluid)
      }
      const mesh = toSnapshot(cloud)
      const connected = dress(mesh, cloud, s.film, s.fluid)
      if (saved) result = { fluid: mesh, mesh: null, stats: { ...result.stats, connected } }
      return { mesh, undo: s.undo.length, redo: s.redo.length, connected }
    },

    current() {
      return result
    },

    setPaint(materials, pictures) {
      if (!painted) return
      painted.materials = materials
      for (const { at, picture } of pictures) painted.pictures[at] = picture
    },

    async bake(settings, { farm = alone, onProgress = () => undefined, signal } = {}) {
      if (!source || !result?.mesh) throw new Error('There is no mesh to bake onto. Rebuild it first.')
      finished = null
      const done = await bake(source, painted, result.mesh, settings, farm, onProgress, () => signal?.cancelled === true)
      finished = done.finished
      return done.baked
    },

    async bakeFiles() {
      if (!finished) throw new Error('Nothing has been baked yet.')
      return writeFiles(finished)
    },

    exportObj() {
      if (!result) throw new Error('There is nothing to export yet.')
      return exportResultObj(result.mesh ?? { points: result.fluid.points }, source?.info.name)
    },

    dispose() {
      source = null
      result = null
      settled = null
      painted = finished = null
      cache = newCache()
    },
  }
}
