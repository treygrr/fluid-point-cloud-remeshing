// The three brushes as the brush panel shows them: name, colour, key, and what each does in one line. Names, keys,
// colours and limits are those of tools/brush.ts; the lines are written here.
import type { PaintKind, Stroke } from '../../engine/types'
import { BRUSHES as TOOLS, BRUSH_LIMITS } from '../tools/brush'

export interface Brush {
  kind: PaintKind
  label: string
  key: string                // selects it; lower case
  color: string              // of its button and of its paint on the model
  line: string               // what it does, and what taking away does
}

/** The keys that make a brush take away while they are held. */
export const TAKE_AWAY_KEYS = 'Ctrl, Cmd or Alt'

/** What each brush does, and what taking away does, in the order of the panel. */
const LINES: Record<PaintKind, string> = {
  density: `Adds points, up to every vertex under the brush. Hold ${TAKE_AWAY_KEYS} to take points away.`,
  magnetism: 'Makes points sticky: they stay on their vertex, and their neighbours line up with them. '
    + `Hold ${TAKE_AWAY_KEYS} to take away: that erases painted magnetism, and beyond that does next to nothing.`,
  direction: 'Drag: the rows run the way of the stroke, and at right angles to it. '
    + `Hold ${TAKE_AWAY_KEYS} to erase painted direction.`,
}

export const BRUSHES: readonly Brush[] = (Object.keys(LINES) as PaintKind[]).map(kind => {
  const { label, shortcut, colour } = TOOLS[kind]
  return { kind, label, key: shortcut, color: colour, line: LINES[kind] }
})

/** The line under the brushes when none is selected. */
export const NO_BRUSH_LINE = 'No brush: the mouse turns the view. Choose a brush to paint on the model; Esc puts it down.'

export function brushOf(kind: PaintKind | null): Brush | null {
  return BRUSHES.find(brush => brush.kind === kind) ?? null
}

/** The line under the brushes while the point edit is in the hand. */
export const POINT_MODE_LINE = 'No brush: a click selects a vertex, for the point edit below. Choose a brush to paint on the model.'

export const brushLine = (kind: PaintKind | null, pointMode = false): string =>
  brushOf(kind)?.line ?? (pointMode ? POINT_MODE_LINE : NO_BRUSH_LINE)

/** The limits of the two numbers of the brush, as the store keeps them: the radius in percent of the model's size,
 *  the strength as the part of full paint that one stroke lays. */
const control = ({ min, max, default: initial }: { min: number; max: number; default: number }, step: number) =>
  ({ min, max, step, initial })
export const BRUSH_RADIUS = control(BRUSH_LIMITS.radius, 0.1)
export const BRUSH_STRENGTH = control(BRUSH_LIMITS.strength, 0.05)

/** How many strokes there are of each kind. A value set on a vertex is no stroke of a brush. */
export function strokeCounts(strokes: readonly Stroke[]): Record<PaintKind, number> {
  const counts: Record<PaintKind, number> = { density: 0, magnetism: 0, direction: 0 }
  for (const stroke of strokes) if (!stroke.single) counts[stroke.kind]++
  return counts
}

/** How many values are set on single vertices, of each kind: every one that is in the list. */
export function setCounts(strokes: readonly Stroke[]): Record<PaintKind, number> {
  const counts: Record<PaintKind, number> = { density: 0, magnetism: 0, direction: 0 }
  for (const stroke of strokes) if (stroke.single) counts[stroke.kind]++
  return counts
}

/** The mirrors of the symmetry, as the panel names them. */
export const MIRRORS: readonly { axis: 'x' | 'y' | 'z'; label: string; help: string }[] = [
  { axis: 'x', label: 'X', help: 'Mirrors left and right: across the plane through the middle of the model that faces along X.' },
  { axis: 'y', label: 'Y', help: 'Mirrors across the plane through the middle of the model that faces along Y.' },
  { axis: 'z', label: 'Z', help: 'Mirrors across the plane through the middle of the model that faces along Z.' },
]

/** What the point edit says in its panel, and what each of its values means for the selected vertex. */
export const POINT_LINES = {
  off: 'Selects one vertex, of the model or filled into a long gap, and sets its values for the three brushes.',
  none: 'Click a vertex on the model. Esc puts the tool down.',
  density: 'At 100 a point always starts on this vertex and stays on it; at -100 none ever does. In between it is '
    + 'the share of the vertices here that get a point.',
  magnetism: 'From 50 up, a point that starts on this vertex stays on it. A vertex without a point has nothing to hold.',
  direction: 'Which way the rows run through this vertex, and at right angles to it, and how firmly.',
} as const
