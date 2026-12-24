// The messages between the page and the worker: docs/DESIGN.md, section 3. Change it only by adding.
// `id` pairs a reply with its request. A new `run` cancels the one before it.
import type {
  Guides, PaintAt, PaintKind, PaintSurface, PaintValues, Params, Snapshot, SourceInfo, SourceInput, Stats, Vec3,
  VertexSet,
} from '../engine/types'

export type ToWorker =
  | { type: 'loadSource'; id: number; input: SourceInput }
  // `incremental`: the run may build on the last one that came to its end (RunOptions).
  | { type: 'run'; id: number; params: Params; guides: Guides; incremental?: boolean }
  | { type: 'cancel'; id: number }
  | { type: 'exportObj'; id: number }
  // Both are answered at once, also in the middle of a run: they do not wait in the queue of runs.
  | { type: 'paintSurface'; id: number }
  | { type: 'paint'; id: number; kind: PaintKind; guides: Guides }
  // For the point edit: the vertices that can be selected, and the values of one. Answered at once, as paint is.
  | { type: 'vertices'; id: number; params: Params }
  | { type: 'paintAt'; id: number; params: Params; guides: Guides; point: Vec3 }
  // One message per interactive edit goes here: small, and at most one in flight.

export type FromWorker =
  | { type: 'sourceReady'; id: number; info: SourceInfo }
  | { type: 'progress'; id: number; stage: string; fraction: number }
  | { type: 'snapshot'; id: number; pass: number; final: boolean; mesh: Snapshot; stats: Stats }
  | { type: 'obj'; id: number; text: string }
  | { type: 'error'; id: number; message: string }
  | { type: 'paintSurface'; id: number; surface: PaintSurface | null }
  | { type: 'paint'; id: number; values: PaintValues | null }
  | { type: 'vertices'; id: number; vertices: VertexSet | null }
  | { type: 'paintAt'; id: number; values: PaintAt | null }
  // One patch message per interactive edit goes here: only what changed and, optionally, fresh stats.
