// The messages between the page and the worker. `id` pairs a reply with its request. A new `run` cancels the one
// before it.
import type { Baked, BakeSettings, Material, Picture } from '../engine/bake/types'
import type { BrushEvent, Loop, Mirror, Params, Snapshot, SourceInfo, SourceInput, Stats } from '../engine/types'

export type ToWorker =
  | { type: 'loadSource'; id: number; input: SourceInput }
  | { type: 'symmetry'; id: number; mirror: Mirror | null }
  | { type: 'loops'; id: number; loops: Loop[] }
  | { type: 'run'; id: number; params: Params }
  | { type: 'cancel'; id: number }
  | { type: 'rebuild'; id: number }
  | { type: 'brush'; id: number; event: BrushEvent }
  | { type: 'history'; id: number; step: -1 | 1 }
  | { type: 'replay'; id: number; events: BrushEvent[] }
  | { type: 'setAside'; id: number }
  | { type: 'bringBack'; id: number; first: boolean }
  | { type: 'exportObj'; id: number }
  | { type: 'paint'; id: number; materials: Material[]; pictures: { at: number; picture: Picture }[] }
  | { type: 'bake'; id: number; settings: BakeSettings }
  | { type: 'bakeFiles'; id: number }

export type FromWorker =
  | { type: 'sourceReady'; id: number; info: SourceInfo }
  | { type: 'symmetric'; id: number; info: SourceInfo; shape: SourceInput }
  | { type: 'looped'; id: number }
  | { type: 'progress'; id: number; stage: string; fraction: number }
  | { type: 'snapshot'; id: number; pass: number; final: boolean; mesh: Snapshot; stats: Stats }
  | { type: 'rebuilt'; id: number; mesh: Snapshot; stats: Stats }
  | { type: 'brushed'; id: number; mesh: Snapshot; undo: number; redo: number; connected?: number }
  | { type: 'kept'; id: number }
  | { type: 'broughtBack'; id: number; mesh: Snapshot; stats: Stats; undo: number; redo: number }
  | { type: 'obj'; id: number; text: string }
  | { type: 'painted'; id: number }
  | { type: 'baked'; id: number; baked: Baked }
  | { type: 'files'; id: number; zip: Uint8Array<ArrayBuffer> }
  | { type: 'error'; id: number; message: string }

/** The buffers of a model, to be handed over with it. */
export const buffersOf = ({ positions, indices, skin }: SourceInput): ArrayBuffer[] =>
  [positions, indices, ...Object.values(skin ?? {}).filter(part => part !== null)].map(part => part.buffer as ArrayBuffer)
