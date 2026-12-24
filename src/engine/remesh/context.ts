// What a run is given: the tables of the model that every step reads. They are made once and kept by the session, so
// that a second run with another density only makes the spacing again.
import type { PreparedSource } from '../source'
import { buildField } from '../source/field'
import type { Params } from '../types'
import { buildCandidates } from './candidates'
import { K, pointsFor, type Candidates, type FieldSurface, type Lines, type RunContext } from './contract'
import { buildCross } from './cross'
import { evenFields } from './even'
import { buildLines } from './lines'
import { buildRank } from './rank'
import { buildSizing } from './sizing'

/** What a session keeps between runs. */
export interface ContextCache {
  source: PreparedSource | null
  field: FieldSurface | null
  gapKey: string; candidates: Candidates | null; rank: Uint32Array | null; lines: Lines | null
  cross: Float32Array | null
}

export function newCache(): ContextCache {
  return { source: null, field: null, gapKey: '', candidates: null, rank: null, lines: null, cross: null }
}

/** Makes what is missing or stale, yielding the name of the stage before each part: the field ('Reading the Surface');
 *  the candidates and the lines ('Finding Long Gaps', made again when fillGaps or gapLength changed); the rank
 *  ('Ordering the Vertices'); the cross field ('Laying Directions'); the spacing, and both fields at the size of the
 *  squares ('Evening the Fields', always). A new source empties the cache. A part that the cache holds gives no stage. */
export function* prepareContext(source: PreparedSource, params: Params, cache: ContextCache): Generator<string, RunContext> {
  if (cache.source !== source) Object.assign(cache, newCache(), { source })
  if (!cache.field) {
    yield 'Reading the Surface'
    cache.field = buildField(source)
  }
  const field = cache.field

  const gapLength = Math.max(params.gapLength, K.GAP_LENGTH_MIN)
  const gapKey = `${params.fillGaps ? 'filled' : 'bare'}:${gapLength}`
  if (cache.gapKey !== gapKey || !cache.candidates || !cache.lines) {
    yield 'Finding Long Gaps'
    const candidates = buildCandidates(source, field, params.fillGaps, gapLength)
    cache.gapKey = gapKey; cache.candidates = candidates; cache.lines = buildLines(source, candidates)
    // The rank and the cross field were made for the candidates and the lines that are now replaced.
    cache.rank = null; cache.cross = null
  }
  const candidates = cache.candidates, lines = cache.lines

  if (!cache.rank) {
    yield 'Ordering the Vertices'
    cache.rank = buildRank(candidates)
  }
  if (!cache.cross) {
    yield 'Laying Directions'
    cache.cross = buildCross(source, field, lines)
  }

  // At the size of the squares of this run: made again for every density.
  yield 'Evening the Fields'
  const targetCount = pointsFor(candidates.count, params.density)
  const evened = evenFields(source, field, candidates, cache.rank, lines, cache.cross,
    buildSizing(source, field, candidates, params.density), targetCount)

  return {
    source, params,
    percentOfD: source.diagonal / 100, percentOfS: source.area / 100,
    targetCount,
    field, candidates, rank: cache.rank, lines, cross: evened.cross,
    sizing: evened.sizing,
  }
}

/** prepareContext() run to its end: for tests and scripts. */
export function contextOf(source: PreparedSource, params: Params, cache: ContextCache = newCache()): RunContext {
  const steps = prepareContext(source, params, cache)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}
