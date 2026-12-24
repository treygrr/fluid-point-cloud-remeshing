// What a run knows before its first step, and what a session keeps of it between runs (docs/DESIGN.md, sections 2 and
// 3.4). Most of it depends on the model alone, or on the model and a few settings, and is made once: the field
// surface per model, the candidates with their rank and lines per gap settings, the paint per list of strokes, the
// cross field per lines and direction strokes. Only share and spacing are worked out for every run.
import type { PreparedSource } from '../source'
import { buildField } from '../source/field'
import type { Guides, Mirror, PaintAt, Params, Stroke, Vec3 } from '../types'
import { buildCandidates } from './candidates'
import {
  K, pointsFor, type Candidates, type FieldSurface, type Lines, type PaintFields, type RunContext,
} from './contract'
import { buildCross } from './cross'
import type { PointGrid } from './grid'
import { mergeLines } from './merge'
import { buildSeams, newNumbers, type SeamNumbers } from './seams'
import { buildLines } from './lines'
import { paintStrokes } from './paint'
import { buildPins, nearestVertex, paintAtVertex, vertexGrid } from './pins'
import { buildRank } from './rank'
import { buildSizing } from './sizing'

/** What a session keeps between runs. */
export interface ContextCache {
  source: PreparedSource | null
  field: FieldSurface | null
  gapKey: string; candidates: Candidates | null; rank: Uint32Array | null; lines: Lines | null
  /** A grid over `gridFor`, made when a vertex is first looked for. */
  grid: PointGrid | null; gridFor: Candidates | null
  paint: PaintFields | null
  crossKey: string; cross: Float32Array | null
  restKey: string; rest: Float32Array | null       // the cross field without the seams and flows, while there are some
  seamNumbers: SeamNumbers
}

export function newCache(): ContextCache {
  return {
    source: null, field: null, gapKey: '', candidates: null, rank: null, lines: null, grid: null, gridFor: null,
    paint: null, crossKey: '', cross: null, restKey: '', rest: null, seamNumbers: newNumbers(),
  }
}

/** Makes the cache that of this source: what it holds of another one is let go. */
function keepFor(source: PreparedSource, cache: ContextCache): void {
  if (cache.source !== source) Object.assign(cache, newCache(), { source })
}

/** F of the source, made on first use. */
export function fieldOf(source: PreparedSource, cache: ContextCache): FieldSurface {
  keepFor(source, cache)
  return cache.field ??= buildField(source)
}

/** A plane of a mirror as a number that is equal only for equal planes: none is NaN, which Object.is finds equal. */
const planeOf = (mirror: Mirror | undefined, axis: number): number => {
  const place = mirror ? mirror[axis] : null
  return typeof place === 'number' && Number.isFinite(place) ? place : NaN
}

function sameStroke(a: Stroke, b: Stroke): boolean {
  if (a.id !== b.id || a.kind !== b.kind || a.radius !== b.radius || a.amount !== b.amount) return false
  if (!a.single !== !b.single || !a.erase !== !b.erase || !a.closed !== !b.closed) return false
  for (let axis = 0; axis < 3; axis++) if (!Object.is(planeOf(a.mirror, axis), planeOf(b.mirror, axis))) return false
  if (a.points.length !== b.points.length) return false
  for (let i = 0; i < a.points.length; i++) if (a.points[i] !== b.points[i]) return false
  return true
}

/** How many strokes the two lists have in common from their start. */
function commonStart(a: readonly Stroke[], b: readonly Stroke[]): number {
  let n = 0
  while (n < a.length && n < b.length && sameStroke(a[n], b[n])) n++
  return n
}

/** The paint of a list of strokes: from the cache when it holds the same list, else replayed from the longest
 *  common start. Stores it in the cache. Two strokes are the same if id, kind, radius, amount and all points are.
 *  The cache holds the fields of one list, as they are at its end: that is a start to replay from when the new list
 *  only extends it, and any other list is replayed from nothing. */
export function paintOf(source: PreparedSource, strokes: readonly Stroke[], cache: ContextCache): PaintFields {
  const field = fieldOf(source, cache), held = cache.paint
  const start = held && commonStart(held.strokes, strokes) === held.strokes.length ? held : null
  if (start && start.strokes.length === strokes.length) return start
  return cache.paint = paintStrokes(source, field, strokes, start)
}

/** The strokes that the cross field follows, as a text that is equal only for equal lists. */
function directionKey(strokes: readonly Stroke[]): string {
  let key = ''
  for (const stroke of strokes) {
    if (stroke.kind !== 'direction') continue
    const planes = [0, 1, 2].map(axis => planeOf(stroke.mirror, axis))
    key += `;${JSON.stringify([stroke.id, stroke.radius, stroke.amount, stroke.points, !!stroke.single, planes])}`
  }
  return key
}

/** The settings of the long gaps as they are used, and a text that is equal only for equal ones. */
function gapsOf(params: Params): { gapLength: number; gapKey: string } {
  const gapLength = Math.max(params.gapLength, K.GAP_LENGTH_MIN)
  return { gapLength, gapKey: `${params.fillGaps ? 'filled' : 'bare'}:${gapLength}` }
}

/** The candidates for these settings: those of the cache, or made now and kept there with their lines, as a run
 *  would. What the cache holds for other settings is let go. */
export function candidatesOf(source: PreparedSource, params: Params, cache: ContextCache): Candidates {
  const field = fieldOf(source, cache), { gapLength, gapKey } = gapsOf(params)
  if (cache.gapKey === gapKey && cache.candidates && cache.lines) return cache.candidates
  const candidates = buildCandidates(source, field, params.fillGaps, gapLength)
  cache.gapKey = gapKey; cache.candidates = candidates; cache.lines = buildLines(source, candidates)
  cache.rank = null; cache.crossKey = ''; cache.cross = null; cache.restKey = ''; cache.rest = null
  return candidates
}

/** A grid over these candidates: that of the cache when it is theirs, else a new one, kept when they are the
 *  candidates of the cache. */
function gridOf(candidates: Candidates, cache: ContextCache): PointGrid {
  if (cache.gridFor === candidates && cache.grid) return cache.grid
  const grid = vertexGrid(candidates)
  if (cache.candidates === candidates) { cache.grid = grid; cache.gridFor = candidates }
  return grid
}

/** The values of the vertex nearest to `point` for the three brushes, as a run with these settings and strokes
 *  reads them; null when there is no vertex. */
export function vertexPaint(
  source: PreparedSource, params: Params, guides: Guides, point: Vec3, cache: ContextCache,
): PaintAt | null {
  const field = fieldOf(source, cache), candidates = candidatesOf(source, params, cache)
  const grid = gridOf(candidates, cache), v = nearestVertex(candidates, grid, point[0], point[1], point[2])
  if (v < 0) return null
  const paint = paintOf(source, guides.strokes, cache)
  return paintAtVertex(field, candidates, paint, buildPins(candidates, guides.strokes, grid), v)
}

/** Makes what is missing or stale, in the order of section 2, yielding the stage name before each part:
 *  field ('Reading the Surface'); candidates and lines ('Finding Long Gaps'; key: fillGaps and gapLength as used);
 *  rank ('Ordering the Vertices'); paint ('Reading the Paint'); cross ('Laying Directions'; key: gapKey and the
 *  direction strokes); sizing (always). A new source empties the cache.
 *  A part that the cache holds gives no stage. While the caller waits at a stage, others may use the cache (a paint
 *  request, another run): after every stage it is asked again, and a part of this run that was pushed out of it in
 *  the meantime is used all the same, but not stored. */
export function* prepareContext(
  source: PreparedSource, params: Params, guides: Guides, cache: ContextCache,
): Generator<string, RunContext> {
  keepFor(source, cache)
  if (!cache.field) yield 'Reading the Surface'
  const field = fieldOf(source, cache)
  const ours = (): boolean => cache.source === source && cache.field === field

  const { gapLength, gapKey } = gapsOf(params)
  const gapsHeld = (): boolean => ours() && cache.gapKey === gapKey && cache.candidates !== null && cache.lines !== null
  if (!gapsHeld()) yield 'Finding Long Gaps'
  let candidates = gapsHeld() ? cache.candidates : null, lines = gapsHeld() ? cache.lines : null
  if (!candidates || !lines) {
    candidates = buildCandidates(source, field, params.fillGaps, gapLength)
    lines = buildLines(source, candidates)
    // The rank and the cross field were made for the candidates and the lines that are now replaced.
    if (ours()) {
      cache.gapKey = gapKey; cache.candidates = candidates; cache.lines = lines
      cache.rank = null; cache.crossKey = ''; cache.cross = null; cache.restKey = ''; cache.rest = null
    }
  }
  const held = (): boolean => ours() && cache.candidates === candidates

  if (!(held() && cache.rank)) yield 'Ordering the Vertices'
  let rank = held() ? cache.rank : null
  if (!rank) {
    rank = buildRank(candidates)
    if (held()) cache.rank = rank
  }

  const { strokes } = guides
  const paintHeld = cache.paint !== null && cache.paint.strokes.length === strokes.length
    && commonStart(cache.paint.strokes, strokes) === strokes.length
  if (!(ours() && paintHeld)) yield 'Reading the Paint'
  const paint = ours() ? paintOf(source, strokes, cache) : paintStrokes(source, field, strokes, null)

  const seams = buildSeams(source, field, strokes, guides.mirror, cache.seamNumbers)
  const crossKey = `${gapKey}${directionKey(strokes)}${seams ? seams.key : ''}`
  const crossHeld = (): boolean => held() && cache.crossKey === crossKey && cache.cross !== null
  if (!crossHeld()) yield 'Laying Directions'
  let cross = crossHeld() ? cache.cross : null
  if (!cross) {
    // With seams or flows the field without them comes first: it stays wherever they do not reach.
    const restKey = `${gapKey}${directionKey(strokes)}`
    let rest: Float32Array | null = null
    if (seams) {
      rest = held() && cache.restKey === restKey ? cache.rest : null
      if (!rest) {
        rest = cache.crossKey === restKey && held() && cache.cross ? cache.cross : buildCross(source, field, lines, paint, null)
        if (held()) { cache.restKey = restKey; cache.rest = rest }
        yield 'Laying Directions'
      }
    }
    cross = buildCross(source, field, lines, paint, seams, rest)
    if (held()) { cache.crossKey = crossKey; cache.cross = cross }
  }

  // What is set on single vertices: found again for every run, as it is little work.
  const pins = strokes.some(stroke => stroke.single) ? buildPins(candidates, strokes, gridOf(candidates, cache)) : null

  return {
    source, params, guides,
    percentOfD: source.diagonal / 100, percentOfS: source.area / 100,
    targetCount: pointsFor(candidates.count, params.density),
    field, candidates, rank, lines: mergeLines(source, candidates, lines, paint.merge), paint, cross, pins, seams,
    sizing: buildSizing(source, field, candidates, paint, params.density, pins),
  }
}

/** prepareContext() run to its end: for tests and scripts. */
export function contextOf(
  source: PreparedSource, params: Params, guides: Guides = { strokes: [] }, cache: ContextCache = newCache(),
): RunContext {
  const steps = prepareContext(source, params, guides, cache)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}
