// The brushes as the brush panel shows them: name, colour, key, and what each does in one line. Names, keys,
// colours and limits are those of tools/brush.ts; the lines are written here.
import type { PaintKind, Stroke } from '../../engine/types'
import { BRUSHES as TOOLS, BRUSH_LIMITS, brushFor, isPaint } from '../tools/brush'
import type { BrushId } from '../tools/brush'

export interface Brush {
  id: BrushId
  kind: PaintKind
  label: string
  key: string                // selects it; lower case
  color: string              // of its button and of its paint on the model
  line: string               // what it does, and what taking away does
  widthOnly: boolean         // its strength makes no difference
}

/** The keys that make a brush take away while they are held. */
export const TAKE_AWAY_KEYS = 'Ctrl, Cmd or Alt'

/** What each brush does, and what it does with the keys held, in the order of the panel. */
const LINES: Record<BrushId, string> = {
  density: `Paints more points, up to every vertex under the brush. Hold ${TAKE_AWAY_KEYS} to erase its green paint.`,
  'density-lower': 'Paints fewer points, down to none under the brush. '
    + `Hold ${TAKE_AWAY_KEYS} to erase its red paint.`,
  merge: 'Merges points: those closer together than the brush is wide become one, and fine creases go with them. A wider '
    + `brush merges more. Hold ${TAKE_AWAY_KEYS} to erase.`,
  magnetism: 'Makes points sticky: they stay on their vertex, and their neighbours line up with them. '
    + `Hold ${TAKE_AWAY_KEYS} to take away: that erases painted magnetism, and beyond that does next to nothing.`,
  direction: 'Drag: the rows run the way of the stroke, and at right angles to it. '
    + `Hold ${TAKE_AWAY_KEYS} to erase painted direction.`,
}

export const BRUSHES: readonly Brush[] = (Object.keys(LINES) as BrushId[]).map(id => {
  const { kind, label, shortcut, colour, widthOnly = false } = TOOLS[id]
  return { id, kind, label, key: shortcut, color: colour, line: LINES[id], widthOnly }
})

/** The line under the brushes when none is selected. */
export const NO_BRUSH_LINE = 'No brush: the mouse turns the view. Choose a brush to paint on the model; Esc puts it down.'

export function brushOf(id: BrushId | null): Brush | null {
  return BRUSHES.find(brush => brush.id === id) ?? null
}

/** The line under the brushes while the point edit is in the hand. */
export const POINT_MODE_LINE = 'No brush: a click selects a point of the cloud, for the point edit below. Choose a brush to paint on the model.'

export const brushLine = (id: BrushId | null, pointMode = false): string =>
  brushOf(id)?.line ?? (pointMode ? POINT_MODE_LINE : NO_BRUSH_LINE)

/** The limits of the two numbers of the brush, as the store keeps them: the radius in percent of the model's size,
 *  the strength as the part of full paint that one stroke lays. */
const control = ({ min, max, default: initial }: { min: number; max: number; default: number }, step: number) =>
  ({ min, max, step, initial })
export const BRUSH_RADIUS = control(BRUSH_LIMITS.radius, 0.1)
export const BRUSH_STRENGTH = control(BRUSH_LIMITS.strength, 0.05)

const none = (): Record<BrushId, number> => ({ density: 0, 'density-lower': 0, merge: 0, magnetism: 0, direction: 0 })

/** How many strokes there are of each brush. A value set on a vertex is no stroke of a brush. */
export function strokeCounts(strokes: readonly Stroke[]): Record<BrushId, number> {
  const counts = none()
  for (const stroke of strokes) if (!stroke.single && isPaint(stroke)) counts[brushFor(stroke)]++
  return counts
}

/** How many values are set on single vertices, by the brush that they are like: every one that is in the list. */
export function setCounts(strokes: readonly Stroke[]): Record<BrushId, number> {
  const counts = none()
  for (const stroke of strokes) if (stroke.single && isPaint(stroke)) counts[brushFor(stroke)]++
  return counts
}

/** The mirrors of the symmetry, as the panel names them. */
export const MIRRORS: readonly { axis: 'x' | 'y' | 'z'; label: string; help: string }[] = [
  { axis: 'x', label: 'X', help: 'Mirrors left and right: across the plane through the middle of the model that faces along X.' },
  { axis: 'y', label: 'Y', help: 'Mirrors across the plane through the middle of the model that faces along Y.' },
  { axis: 'z', label: 'Z', help: 'Mirrors across the plane through the middle of the model that faces along Z.' },
]

/** What the mirror of the cloud does, for its switch. */
export const MIRROR_CLOUD_HELP = 'Makes the cloud itself symmetric across the mirrors that are on: the points of one '
  + 'side are laid on the other as their mirror images, and stay images while they settle. Off: only what is '
  + 'painted and set is mirrored.'

/** What the point edit says in its panel, and what each of its values means for the selected point. */
export const POINT_LINES = {
  off: 'Selects one point of the cloud, a square on the model, and sets its values for the three brushes.',
  none: 'Click a square on the model. What is set on a point is kept on the vertex that it starts on. Esc puts the '
    + 'tool down.',
  noCloud: 'There is no cloud yet: run, then click a square on the model.',
  density: 'At 100 this point always starts on its vertex and stays on it; at -100 no point starts there. In '
    + 'between it is the share of the vertices here that get a point.',
  magnetism: 'From 50 up this point stays on the vertex that it starts on. Where no point starts there is nothing '
    + 'to hold.',
  direction: 'Which way the rows run through the vertex this point starts on, and at right angles to it, and how '
    + 'firmly.',
} as const
