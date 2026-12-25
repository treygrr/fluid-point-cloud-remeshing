// Default parameters, and what the settings panel needs to know about every field: docs/DESIGN.md, section 3.
import type { Params, Snapshot, Stats } from './types'

export const DEFAULT_PARAMS: Params = {
  density: 30,
  fillGaps: true,
  gapLength: 4,
  relaxPasses: 4,
}

/** A full, independent Params: the defaults with `partial` laid over them. */
export function makeParams(partial: Partial<Params> = {}): Params {
  return { ...DEFAULT_PARAMS, ...partial }
}

export interface NumberMeta {
  kind: 'number'
  label: string
  help: string
  min: number
  max: number
  step: number       // of the number field; a logarithmic slider moves evenly in log(value) instead
  log: boolean       // the slider is logarithmic
  integer: boolean
  unit: string       // shown after the number; '' for none
}

export interface EnumMeta<T extends string> {
  kind: 'enum'
  label: string
  help: string
  options: { value: T; label: string }[]
}

export interface ToggleMeta {
  kind: 'toggle'
  label: string
  help: string
}

type MetaFor<T> =
  T extends number ? NumberMeta :
  T extends boolean ? ToggleMeta :
  T extends string ? EnumMeta<T> : never

/** Non-distributive for enums and booleans, so that each field gets one meta type. */
type FieldMeta<T> = [T] extends [string] ? EnumMeta<T> : [T] extends [boolean] ? ToggleMeta : MetaFor<T>

/** The meta of every field of Params: a field without its meta does not compile. A field that is neither a number,
 *  a set of strings nor a boolean has its own controls, and is left out here with Exclude<keyof Params, ...>. */
export type ParamMeta = { [K in keyof Params]: FieldMeta<Params[K]> }

export const PARAM_META: ParamMeta = {
  density: {
    kind: 'number', label: 'Density', min: 0.1, max: 100, step: 0.1, log: true, integer: false, unit: '% vertices',
    help: 'How many spheres the fluid has, as a share of the vertices of the model, the filled ones included. Every '
      + 'sphere becomes about one vertex of the rebuilt mesh.',
  },
  fillGaps: {
    kind: 'toggle', label: 'Fill Long Gaps',
    help: 'Puts vertices along long edges and across long faces, at the spacing the rest of the model has. They count '
      + 'as vertices of the model: spheres start on them too. Off: a long face has no spheres of its own.',
  },
  gapLength: {
    kind: 'number', label: 'Long From', min: 2, max: 50, step: 0.5, log: true, integer: false, unit: '× edge',
    help: 'How far apart two neighbouring vertices must be to count as a long gap, in typical edges of the model.',
  },
  relaxPasses: {
    kind: 'number', label: 'Relax Passes', min: 0, max: 100, step: 1, log: false, integer: true, unit: 'passes',
    help: 'When the simulation is complete, the whole film is relaxed this many times: every corner slides to where '
      + 'the squares around it are squarer. 0 leaves the film as the simulation left it.',
  },
}

/** Stats with every figure at nothing: for a result that has none yet, for tests and for fakes. */
export const ZERO_STATS: Stats = {
  spheres: 0, loose: 0, rounds: 0, ms: 0, stopped: 'settled',
  candidates: 0, filled: 0, typicalEdge: 0, holds: 0, restMove: 0, travelMean: 0, added: 0, dropped: 0, loops: 0, loopNames: [], relaxed: 0, connected: 0,
  msFields: 0, msFluid: 0,
  bonded: 0, whole: 0, vertices: 0, quads: 0, regular: 0, open: 0, crowded: 0, sineMean: 0, weak: 0, folded: 0, distMax: 0, msRebuild: 0,
}

/** A Snapshot of `points` and `normals` with every other array empty or zero. */
export function emptySnapshot(points = new Float32Array(0), normals = new Float32Array(points.length)): Snapshot {
  const rows = points.length / 3
  return {
    points, normals, sizes: new Float32Array(rows), axes: new Float32Array(rows * 3), kinds: new Uint8Array(rows),
    quads: new Uint32Array(0),
  }
}
