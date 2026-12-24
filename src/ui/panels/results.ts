// What the results panel says: every figure of Stats as a line with its unit, in groups, and which of them warn.
import type { SourceInfo, Stats } from '../../engine/types'
import { count, milliseconds, percent, ratio, short } from '../format'

export interface ResultLine { label: string; value: string; help?: string; warn?: boolean }
export interface ResultSection { title: string; note?: string; lines: ResultLine[] }

/** Shown for a figure that there is none of yet, so that the lines are there from the start and nothing jumps. */
export const NONE = '–'

const STOPPED: Record<Stats['stopped'], string> = {
  settled: 'At rest', maxPasses: 'Pass limit reached', cancelled: 'Cancelled',
}

const OF_SIZE = 'In percent of the size of the model.'

/** The figures of the mesh are nothing until a run has joined its quads. Until then, and after a cancelled run, the
 *  last finished result is the one to read them from. */
export function meshStats(stats: Stats | null, resultStats: Stats | null): Stats | null {
  return stats && stats.quads > 0 ? stats : resultStats
}

/** The groups Cloud, Mesh and Run. `stats` are those of the newest snapshot, `resultStats` those of the last
 *  finished result; `running` while the passes of a run still come in. */
export function resultSections(stats: Stats | null, resultStats: Stats | null, running: boolean): ResultSection[] {
  const mesh = meshStats(stats, resultStats)
  const from = (s: Stats | null) =>
    (label: string, read: (s: Stats) => string, help?: string, warn?: (s: Stats) => boolean): ResultLine =>
      ({ label, value: s ? read(s) : NONE, help, warn: s ? warn?.(s) ?? false : false })
  const cloud = from(stats), quads = from(mesh), run = from(stats)
  return [
    { title: 'Cloud', lines: [
      cloud('Points', s => count(s.points), 'The cubes of the cloud.'),
      cloud('Candidates', s => count(s.candidates),
        'Vertices the cloud could start on: those of the model and those filled into long gaps.'),
      cloud('Filled into gaps', s => count(s.filled), 'Of the candidates, the vertices put into long gaps.'),
      cloud('Held', s => count(s.held),
        'Cubes that are held on their vertex: under magnetism paint, or at a density of 95 or more.'),
      cloud('On its vertex', s => percent(s.onVertex), 'Cubes that rest exactly where they started.'),
      cloud('Travel', s => `${ratio(s.travelMean)} sides`,
        'How far a cube rests from the vertex it started on, in the mean, in sides of a cube.'),
      cloud('Travel, furthest', s => `${ratio(s.travelMax)} sides`),
      cloud('Off the surface', s => `${short(s.distMax)} % of size`,
        `The point furthest from the surface of the model. ${OF_SIZE}`),
    ] },
    { title: 'Mesh', note: mesh && mesh !== stats ? 'of the last result' : undefined, lines: [
      quads('Quads', s => count(s.quads)),
      quads('Vertices', s => count(s.vertices), 'The cubes and the vertices that joining added.'),
      quads('Added', s => s.vertices > 0 ? `${count(s.added)} (${percent(s.added / s.vertices)})` : count(s.added),
        'Vertices that are not cubes: joining put them where a row had a place and no cube came.'),
      quads('Dropped', s => count(s.dropped), 'Cubes that became no vertex, because they lay on another.'),
      quads('Regular', s => percent(s.regular), 'Inner vertices with four edges.'),
      quads('Squareness', s => ratio(s.sineMean, 3),
        'The mean over the quads of the sine of their sharpest corner: 1 is all right angles.'),
      quads('Weak', s => percent(s.weak), 'Quads with a corner sharper than 30 degrees or flatter than 150.'),
      quads('Folded', s => count(s.folded), 'Quads that face against the model.', s => s.folded > 0),
      quads('Split parts', s => count(s.splitParts),
        'Parts whose faces had to be split to stay quads only. Anything but 0 is a fault.', s => s.splitParts > 0),
    ] },
    { title: 'Run', lines: [
      running
        ? { label: 'Ended', value: NONE, warn: false }      // each pass that comes in says why it would end there
        : run('Ended', s => STOPPED[s.stopped], undefined, s => s.stopped !== 'settled'),
      run('Passes', s => count(s.passes)),
      run('Simulated', s => s.simulated === undefined ? 'All cubes' : `${count(s.simulated)} of ${count(s.points)} cubes`,
        'The cubes that this run simulated. A run that follows a change by itself simulates only the cubes where '
        + 'something changed, and leaves the others where they came to rest; Run simulates all of them.'),
      run('Last move', s => `${short(s.restMove)} % of a side`,
        'The furthest move of a cube in the last pass. The cloud is at rest under 0.5.'),
      run('Time', s => milliseconds(s.ms)),
      run('Preparing', s => milliseconds(s.msFields),
        'Surface, long gaps, order, paint and directions. Most of it is done once per model.'),
      run('Planning rows', s => milliseconds(s.msPlan)),
      run('Settling', s => milliseconds(s.msSettle)),
      run('Joining into quads', s => milliseconds(s.msJoin)),
    ] },
  ]
}

/** What is known about the model. Its typical edge comes with the stats of a run. */
export function modelLines(source: SourceInfo | null, stats: Stats | null): ResultLine[] {
  const read = (value: (info: SourceInfo) => string): string => source ? value(source) : NONE
  return [
    { label: 'Triangles', value: read(i => count(i.triangles)) },
    { label: 'Vertices', value: read(i => count(i.vertices)) },
    { label: 'Size (diagonal)', value: read(i => short(i.diagonal)) },
    { label: 'Surface area', value: read(i => short(i.area)) },
    { label: 'Typical edge', value: stats ? `${short(stats.typicalEdge)} % of size` : NONE,
      help: `The edge that Long From counts in. ${OF_SIZE}` },
    { label: 'Open edges', value: read(i => i.closed ? 'None, closed' : count(i.boundaryEdges)) },
    { label: 'Parts', value: read(i => count(i.components)) },
    { label: 'Prepared in', value: read(i => milliseconds(i.prepareMs)) },
  ]
}
