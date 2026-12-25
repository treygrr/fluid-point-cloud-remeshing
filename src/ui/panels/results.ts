// What the info of a view and the overview say: every figure as a line with its unit, in groups, and which of them warn.
import type { Baked, MapKind } from '../../engine/bake/types'
import type { SourceInfo, Stats } from '../../engine/types'
import { count, milliseconds, percent, ratio, short } from '../format'
import type { ViewName } from '../steps'

export interface ResultLine { label: string; value: string; help?: string; warn?: boolean }
export interface ResultSection { title: string; lines: ResultLine[] }

export const MAP_LABELS: Record<MapKind, string> = {
  normal: 'Normals', distance: 'Distance', occlusion: 'Occlusion', color: 'Color', roughness: 'Roughness', metalness: 'Metalness', emissive: 'Glow',
}

/** Shown for a figure that there is none of yet, so that the lines are there from the start and nothing jumps. */
export const NONE = '–'

const STOPPED: Record<Stats['stopped'], string> = { settled: 'At rest', cancelled: 'Cancelled' }

const OF_SIZE = 'In percent of the size of the model.'

/** What is known about what a view shows. `rebuilt` says whether the figures of the mesh are there; `running` while the
 *  rounds of a run still come in. */
export function viewSections(view: ViewName, source: SourceInfo | null, stats: Stats | null, rebuilt: boolean, baked: Baked | null, running: boolean): ResultSection[] {
  const from = (s: Stats | null) =>
    (label: string, read: (s: Stats) => string, help?: string, warn?: (s: Stats) => boolean): ResultLine =>
      ({ label, value: s ? read(s) : NONE, help, warn: s ? warn?.(s) ?? false : false })
  const fluid = from(stats), mesh = from(rebuilt ? stats : null), run = from(stats)
  if (view === 'base') return [{ title: 'Model', lines: modelLines(source, stats) }]
  if (view === 'baked') return [{ title: 'Baked Maps', lines: bakedLines(baked) }]
  const meshed: ResultSection[] = [
    { title: 'New Mesh', lines: [
      mesh('Quads', s => count(s.quads)),
      mesh('Vertices', s => count(s.vertices)),
      mesh('Anchors bonded', s => percent(s.bonded),
        'Anchors that lie with three others, or on a hold: there four squares meet in one vertex.'),
      mesh('Squares kept', s => percent(s.whole), 'Squares of the fluid that are a face of the mesh as they are.'),
      mesh('Regular', s => percent(s.regular), 'Inner vertices with four edges.'),
      mesh('Squareness', s => ratio(s.sineMean, 3),
        'The mean over the quads of the sine of their sharpest corner: 1 is all right angles.'),
      mesh('Weak', s => percent(s.weak), 'Quads with a corner sharper than 30 degrees or flatter than 150.'),
      mesh('Folded', s => count(s.folded), 'Quads that face against the model.', s => s.folded > 0),
      // A model that is open itself has open edges for that reason.
      mesh('Open edges', s => count(s.open), 'Edges with only one quad: the end of the mesh, or a hole in it.', s => s.open > 0 && source?.closed === true),
      ...(rebuilt && stats && stats.crowded > 0 ? [mesh('Crowded edges', s => count(s.crowded), 'Edges that more than two quads share. There the mesh is no surface.', () => true)] : []),
      mesh('Off the surface', s => `${short(s.distMax)} % of size`,
        `The vertex furthest from the surface of the model. ${OF_SIZE}`),
      mesh('Built in', s => milliseconds(s.msRebuild)),
    ] },
  ]
  const flowing: ResultSection[] = [
    { title: 'Fluid', lines: [
      fluid('Spheres', s => count(s.spheres), 'The spheres of the fluid. Each holds a square, and its four anchors are the corners of the square.'),
      fluid('In the film', s => s.spheres > 0 ? percent(1 - s.loose / s.spheres) : NONE,
        'Spheres that are connected into the film. The others are still loose, on the vertex they started on.'),
      fluid('Candidates', s => count(s.candidates),
        'Vertices a sphere could start on: those of the model and those filled into long gaps.'),
      fluid('Filled into gaps', s => count(s.filled), 'Of the candidates, the vertices put into long gaps.'),
      fluid('Holds', s => count(s.holds),
        'Places on the hard edges and corners of the model where the film is held: anchors lie there, and stay.'),
      fluid('Face loops', s => count(s.loops),
        'Loops around the eyes, the nose, the mouth and the ears that the squares go along. One that is too small for squares of this size, or too near to another, is left out. With symmetry an eye and an ear count once.'),
      fluid('Travel', s => `${ratio(s.travelMean)} sides`,
        'How far a sphere is from the vertex it started on, in the mean, in sides of its square.'),
      fluid('Added for gaps', s => count(s.added),
        'Spheres made for a planned place that no loose sphere was near. Each starts on the vertex of the model nearest to its place.'),
      fluid('Left out', s => count(s.dropped), 'Spheres that no planned place was left for. The density is a target: the plan decides how many squares fit.'),
      fluid('Relax Passes', s => count(s.relaxed), 'Passes of Relax over the whole film after the simulation was complete.'),
      fluid('Fully connected', s => percent(s.connected),
        'Spheres connected to another sphere, or to an end of the model, on all four sides of their square.'),
    ] },
    { title: 'Run', lines: [
      running
        ? { label: 'Ended', value: NONE, warn: false }
        : run('Ended', s => STOPPED[s.stopped], undefined, s => s.stopped !== 'settled'),
      run('Rounds', s => count(s.rounds)),
      run('Last move', s => `${short(s.restMove)} % of a side`,
        'The furthest move of a sphere in the last round.'),
      run('Time', s => milliseconds(s.ms)),
      run('Preparing', s => milliseconds(s.msFields),
        'Surface, long gaps, order and directions, which are done once per model, and the plan of the squares, which is made for every density.'),
      run('Simulating', s => milliseconds(s.msFluid)),
    ] },
  ]
  return view === 'mesh' ? meshed : flowing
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

const bakedLines = (baked: Baked | null): ResultLine[] => {
  const read = (value: (b: Baked) => string): string => baked ? value(baked) : NONE
  return [
    { label: 'Maps', value: read(b => Object.keys(b.maps).length.toString()), help: baked ? Object.keys(baked.maps).map(kind => MAP_LABELS[kind as MapKind]).join(', ') : undefined },
    { label: 'Map size', value: read(b => `${b.size} × ${b.size}`) },
    { label: 'Pieces', value: read(b => count(b.charts)), help: 'The pieces that the mesh was cut into to lie flat on the texture.' },
    { label: 'Texture used', value: read(b => percent(b.used)), help: 'The share of the texture that the mesh covers.' },
    { label: 'Rays that missed', value: read(b => percent(b.missed)),
      help: 'Texels for which no ray met the original, so that the nearest place of it was taken. If this is high, set a larger Ray Reach.' },
    { label: 'Baked in', value: read(b => milliseconds(b.ms)) },
  ]
}
