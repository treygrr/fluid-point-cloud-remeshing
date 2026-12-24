// Symmetry (docs/DESIGN.md, section 1, item 11): which mirrors are on, where their planes are, and the images of a
// place and of a direction in them.
import type { Mirror, SourceInfo, Vec3 } from '../../engine/types'

export type Axis = 'x' | 'y' | 'z'
export const AXES: readonly Axis[] = ['x', 'y', 'z']

/** Which mirrors are on: the mirror of an axis is the plane across that axis. */
export type Symmetry = Record<Axis, boolean>

export const NO_SYMMETRY: Symmetry = { x: false, y: false, z: false }

/** Reads stored symmetry; anything that is missing or makes no sense is off. */
export function parseSymmetry(text: string | null): Symmetry {
  const symmetry = { ...NO_SYMMETRY }
  try {
    const stored: unknown = JSON.parse(text ?? '{}')
    if (stored && typeof stored === 'object') {
      for (const axis of AXES) symmetry[axis] = (stored as Record<string, unknown>)[axis] === true
    }
  } catch { /* damaged storage: off */ }
  return symmetry
}

/** The planes of the mirrors that are on: through the middle of the model's box. Undefined when none is on, or
 *  there is no model. */
export function mirrorOf(symmetry: Symmetry, info: SourceInfo | null): Mirror | undefined {
  if (!info || !AXES.some(axis => symmetry[axis])) return undefined
  return [0, 1, 2].map(k => symmetry[AXES[k]] ? (info.bboxMin[k] + info.bboxMax[k]) / 2 : null) as Mirror
}

/** The images that the planes give, each as three signs: -1 where the image is flipped across that axis. The first
 *  is the thing itself; one plane gives two, two give four, three give eight. */
export function imagesOf(mirror: Mirror | undefined): Vec3[] {
  let images: Vec3[] = [[1, 1, 1]]
  for (let axis = 0; axis < 3; axis++) {
    const place = mirror?.[axis]
    if (typeof place !== 'number' || !Number.isFinite(place)) continue
    images = [...images, ...images.map(signs => signs.map((sign, k) => (k === axis ? -1 : sign)) as Vec3)]
  }
  return images
}

/** The image of a place. */
export function mirrorPoint(point: Vec3, signs: Vec3, mirror: Mirror | undefined): Vec3 {
  return point.map((x, k) => (signs[k] < 0 ? 2 * (mirror?.[k] ?? 0) - x : x)) as Vec3
}

/** The image of a direction, or of a normal. */
export function mirrorVector(vector: Vec3, signs: Vec3): Vec3 {
  return [vector[0] * signs[0], vector[1] * signs[1], vector[2] * signs[2]]
}
