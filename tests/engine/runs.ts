// What the tests of whole runs share: a session with a model, a run followed to its end, the candidates that the cloud
// of a snapshot stands on, and counts around a point of the model.
import { makeParams } from '../../src/engine/defaults'
import { digest, recordRun, type SweepRun } from '../../src/engine/invariants'
import { createSession } from '../../src/engine/pipeline'
import { contextOf } from '../../src/engine/remesh/context'
import type { Candidates } from '../../src/engine/remesh/contract'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../src/engine/source'
import type { Guides, Params, RunEvent, Session, Snapshot, SourceInfo, SourceInput, Stroke, Vec3 } from '../../src/engine/types'

export type SnapshotEvent = Extract<RunEvent, { kind: 'snapshot' }>
export const NONE: Guides = { strokes: [] }

/** A model as a session holds it, and prepared once more to ask where its surface is. */
export interface Opened { session: Session; info: SourceInfo; source: PreparedSource; input: SourceInput }
export async function open(input: SourceInput): Promise<Opened> {
  const session = createSession(), info = await session.loadSource(input)
  return { session, info, source: prepareSource(input), input }
}

/** The snapshots of a run, followed to its end. */
export async function snapshotsOf(session: Session, partial: Partial<Params> = {}, guides: Guides = NONE): Promise<SnapshotEvent[]> {
  const seen: SnapshotEvent[] = []
  for await (const event of session.run(makeParams(partial), guides)) if (event.kind === 'snapshot') seen.push(event)
  return seen
}
/** The same, with what a sweep keeps of the run: the facts of its quads, judged against the model. */
export async function recorded(
  { session, source }: Opened, partial: Partial<Params> = {}, guides: Guides = NONE,
): Promise<{ seen: SnapshotEvent[]; run: SweepRun }> {
  const seen: SnapshotEvent[] = [], params = makeParams(partial)
  async function* events(): AsyncGenerator<RunEvent> {
    for await (const event of session.run(params, guides)) {
      if (event.kind === 'snapshot') seen.push(event)
      yield event
    }
  }
  return { run: await recordRun(params, events(), source), seen }
}
export const digestsOf = (seen: SnapshotEvent[]): string[] => seen.map(event => digest(event.mesh))

/** The point of the model nearest to `near`, and the normal there. */
export function onModel(source: PreparedSource, near: Vec3): { point: Vec3; normal: Vec3 } {
  const hit = new SurfaceHit()
  source.closest(near[0], near[1], near[2], hit)
  return { point: [hit.x, hit.y, hit.z], normal: [hit.nx, hit.ny, hit.nz] }
}

let strokes = 0
/** One dab: a stroke of one point. The radius is in percent of D. */
export function dab(kind: Stroke['kind'], point: ArrayLike<number>, amount: number, radius = 10): Stroke {
  return { id: `dab ${strokes++}`, kind, points: [point[0], point[1], point[2]], radius, amount }
}
/** A stroke along a straight line, in `steps` steps. */
export function line(kind: Stroke['kind'], from: Vec3, to: Vec3, amount: number, radius = 10, steps = 24): Stroke {
  const points: number[] = []
  for (let k = 0; k <= steps; k++) for (let c = 0; c < 3; c++) points.push(from[c] + ((to[c] - from[c]) * k) / steps)
  return { id: `line ${strokes++}`, kind, points, radius, amount }
}

export const distance = (p: ArrayLike<number>, i: number, at: ArrayLike<number>): number =>
  Math.hypot(p[i * 3] - at[0], p[i * 3 + 1] - at[1], p[i * 3 + 2] - at[2])

/** The candidates of a run with these settings. */
export function candidatesOf(source: PreparedSource, partial: Partial<Params> = {}): Candidates {
  return contextOf(source, makeParams(partial)).candidates
}
/** Per candidate, 1 if a cube of the snapshot stands on it. Every cube must stand on a candidate bit for bit, and no
 *  two on the same: anything else throws. */
export function pickedIn(candidates: Candidates, { mesh, stats }: SnapshotEvent): Uint8Array {
  const where = new Map<string, number>(), on = new Uint8Array(candidates.count)
  for (let v = 0; v < candidates.count; v++) where.set(candidates.positions.subarray(v * 3, v * 3 + 3).join(), v)
  for (let i = 0; i < stats.points; i++) {
    const v = where.get(mesh.points.subarray(i * 3, i * 3 + 3).join())
    if (v === undefined || on[v]) throw new Error(`cube ${i} of snapshot ${stats.passes} is on candidate ${v}`)
    on[v] = 1
  }
  return on
}

/** The rows of a snapshot nearer to `at` than `reach`: the first `count` of them, or all. */
export function rowsNear(mesh: Snapshot, at: ArrayLike<number>, reach: number, count = mesh.sizes.length): number[] {
  const near: number[] = []
  for (let i = 0; i < count; i++) if (distance(mesh.points, i, at) < reach) near.push(i)
  return near
}

/** Whether row `i` is in the same place, bit for bit, in both snapshots. */
export const sameRow = (a: Snapshot, b: Snapshot, i: number): boolean =>
  a.points[i * 3] === b.points[i * 3] && a.points[i * 3 + 1] === b.points[i * 3 + 1] && a.points[i * 3 + 2] === b.points[i * 3 + 2]

/** Every edge of the quads once: its two rows and its length. */
export function* quadEdges(mesh: Snapshot): Generator<[number, number, number]> {
  const { points: p, quads } = mesh, seen = new Set<number>(), rows = mesh.sizes.length
  for (let f = 0; f < quads.length; f += 4) {
    for (let k = 0; k < 4; k++) {
      const i = quads[f + k], j = quads[f + ((k + 1) & 3)], key = Math.min(i, j) * rows + Math.max(i, j)
      if (seen.has(key)) continue
      seen.add(key)
      yield [i, j, Math.hypot(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2])]
    }
  }
}
