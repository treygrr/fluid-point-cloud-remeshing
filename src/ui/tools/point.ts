// The point edit (docs/DESIGN.md, section 1, item 12): a click on the model selects the point of the cloud whose
// square is nearest to it, as the squares are drawn. The panel then shows the values of that point for the three
// brushes and sets them, on the vertex that the point starts on; that, and which points there are, is the store's
// business. Here is the tool of the bar, how the direction of a point is told as an angle, and how the values that
// were set together are named.
import type { Vec3 } from '../../engine/types'
import type { Tool } from './registry'

export const POINT_TOOL = 'point'

/** How near a value that is set lies to its vertex, in spacings of the vertices there: as the engine has it. */
export const SET_REACH = 0.5
/** A cube lies on the vertex that it starts on in the first snapshot of a run: this near, in spacings. */
export const START_REACH = 1e-3
/** A click selects the square nearest to it, when it is no further from it than this many of its sides. */
export const SQUARE_REACH = 1.5
/** The mirror image of a point is the point whose square lies this near to the image of its square, in sides. */
export const PARTNER_REACH = 0.5

/** The names of values set on points: `set-7` for the selected point, `set-7m1` for its image across x, `set-7m3`
 *  across x and y: a bit per axis. They say which were set together, and how each is mirrored. */
export function groupOf(id: string): { group: number; flip: number } | null {
  const parts = /^set-(\d+)(?:m([1-7]))?$/.exec(id)
  return parts ? { group: Number(parts[1]), flip: Number(parts[2] ?? 0) } : null
}
/** The signs of an image mirrored across the axes of `flip`: -1 for an axis that it is mirrored across. */
export const signsOf = (flip: number): Vec3 => [flip & 1 ? -1 : 1, flip & 2 ? -1 : 1, flip & 4 ? -1 : 1]

const unit = (v: Vec3): Vec3 => {
  const length = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** Where an angle of 0 points on the surface with this normal: along the world axis that the normal leans on least,
 *  as far as that lies in the surface. And the direction at a right angle to it, a quarter turn on. */
export function frameAt(normal: Vec3): { along: Vec3; across: Vec3 } {
  const n = unit(normal), a = n.map(Math.abs)
  const least = a[0] <= a[1] && a[0] <= a[2] ? 0 : a[1] <= a[2] ? 1 : 2
  const axis: Vec3 = [0, 0, 0]
  axis[least] = 1
  const along = unit([axis[0] - n[least] * n[0], axis[1] - n[least] * n[1], axis[2] - n[least] * n[2]])
  return { along, across: cross(n, along) }
}

/** The direction on the surface at an angle, in degrees. */
export function directionAt(normal: Vec3, degrees: number): Vec3 {
  const { along, across } = frameAt(normal), angle = (degrees * Math.PI) / 180, c = Math.cos(angle), s = Math.sin(angle)
  return [c * along[0] + s * across[0], c * along[1] + s * across[1], c * along[2] + s * across[2]]
}

/** The angle of a direction on the surface, in degrees from 0 up to 90: rows run both ways and across, so a
 *  direction is the same a quarter turn on. */
export function angleOf(normal: Vec3, direction: Vec3): number {
  const { along, across } = frameAt(normal)
  const x = direction[0] * along[0] + direction[1] * along[1] + direction[2] * along[2]
  const y = direction[0] * across[0] + direction[1] * across[1] + direction[2] * across[2]
  if (x === 0 && y === 0) return 0
  const degrees = ((Math.atan2(y, x) * 180) / Math.PI % 90 + 90) % 90
  return degrees > 89.9995 ? 0 : degrees
}

export const pointTool: Tool = {
  id: POINT_TOOL, label: 'Point', shortcut: 'p', cursor: 'crosshair',
  icon: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2v4M12 18v4M2 12h4M18 12h4',

  /** A press off the model is let go: it turns the view. */
  onDown(pointer, { store }) {
    if (!pointer.hit || !store.source) return false
    store.selectPoint(pointer.hit)
  },
  onMove(pointer, { store }) {
    store.hoverPoint(pointer.pressed ? null : pointer.hit)
  },
  onLeave({ store }) {
    store.hoverPoint(null)
  },
  onDeactivate({ store }) {
    store.hoverPoint(null)
  },
}
