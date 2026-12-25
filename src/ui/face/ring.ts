// A loop that is laid by hand: a ring around the place that was pressed on the model, as large as the pointer is drawn
// out. It has the points that the loop of a found face has, in the same order, and with symmetry the same image.
import type { Mirror, SourceInfo, SourceInput, Vec3 } from '../../engine/types'
import { PARTS, POINTS, lift } from './outlines'
import type { FaceLoop, FacePart } from './outlines'
import { cross, dot, less, unit } from './vectors'

/** `long`: half the length of a ring, in heights of the face. For a size of 1 it goes `wide` to the sides and `high` up and
 *  down; `drop`: how much narrower it is at the top, and wider at the bottom; `rise`: how much of the way up its middle lies
 *  above the place pressed, for a nose is pressed at its tip. */
const RING: Readonly<Record<FacePart, { long: number; wide: number; high: number; drop: number; rise: number }>> = {
  eyes: { long: 0.14, wide: 1, high: 0.8, drop: 0, rise: 0 }, nose: { long: 0.115, wide: 0.8, high: 1, drop: 0.2, rise: 0.45 },
  mouth: { long: 0.2, wide: 1, high: 0.5, drop: 0, rise: 0 }, ears: { long: 0.25, wide: 0.7, high: 1, drop: 0, rise: 0 },
}
const LAY = {
  FACE: [0.55, 0.4],     // how high a face is that nothing is known of: a part of what the window shows, or of the model if that is less
  LEAST: 1.7,            // sides of a square: around a smaller ring there is no room for the squares,
  EASY: 3,               // and around one of this size they nearly always close: a tap gives no smaller one
  MOST: 0.5,             // of the model
  DEEP: 2,               // of the size of the ring: what lies this far behind the place pressed is not the same surface
  AROUND: 1.5,           // of its size: how far around it is looked which way the surface faces
  STRAIGHT: 0.75,        // seen this straight on (the cosine) the ring is laid as it is seen, else as straight on the surface
  APART: 1,              // side: an eye or an ear stays this far from the middle, so that a row fits between it and its image
  ALIKE: 0.5,            // percent: where the two sides of a model differ more, its middle need not be that of the face
  EDGE: 1e-6,            // how far beside a triangle still counts as on it: the points in the middle lie on its edges
} as const

/** What was pressed: the place on the model, from where it is seen, which way is up there, and how much of the model the window shows. */
export interface Press { place: Vec3; eye: Vec3; up: Vec3; view: number }
/** `side`: of the squares of the fluid. */
export interface Ground { mesh: SourceInput; info: SourceInfo; mirror: Mirror | null; loops: readonly FaceLoop[]; side: number }
export interface Ring {
  /** The size that it has when the pointer is not drawn out. */
  usual: number
  /** The size with which it goes through the pointer, when that has gone this far. */
  sizeAt(gone: Vec3): number
  /** The loop, with its image if there is symmetry; nothing where the model has no surface for it. */
  loops(size: number): FaceLoop[]
}

const middleOf = (points: readonly Vec3[]): Vec3 => [0, 1, 2].map(k => points.reduce((s, p) => s + p[k], 0) / points.length) as Vec3
const halfOf = (points: readonly Vec3[]): number => Math.max(...points.flatMap(p => points.map(q => Math.hypot(...less(p, q))))) / 2

/** The way that the points around a place face: `like` that, and not away from it. */
function facing(points: readonly Vec3[], like: Vec3): Vec3 {
  const mid = middleOf(points), sum: Vec3 = [0, 0, 0]
  points.forEach((p, i) => cross(less(p, mid), less(points[(i + 1) % points.length], mid)).forEach((x, k) => { sum[k] += x }))
  const way = dot(sum, like)
  return way === 0 ? like : unit(sum.map(x => x * Math.sign(way)) as Vec3)
}

/** The surface around a place as it is seen from one side: x goes to the right from there and y upwards. */
class Patch {
  private readonly flat: Float32Array                  // x, y, and how high above the place, per vertex
  private readonly cells: number[][] = []              // the triangles over every cell of a grid
  private readonly wide = 64

  constructor(private readonly mesh: SourceInput, private readonly at: Vec3, private readonly ways: readonly [Vec3, Vec3, Vec3], private readonly reach: number) {
    const { positions: p, indices } = mesh, flat = this.flat = new Float32Array(p.length)
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) flat[i + k] = (p[i] - at[0]) * ways[k][0] + (p[i + 1] - at[1]) * ways[k][1] + (p[i + 2] - at[2]) * ways[k][2]
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3
      const x0 = this.cell(Math.min(flat[a], flat[b], flat[c])), x1 = this.cell(Math.max(flat[a], flat[b], flat[c]))
      const y0 = this.cell(Math.min(flat[a + 1], flat[b + 1], flat[c + 1])), y1 = this.cell(Math.max(flat[a + 1], flat[b + 1], flat[c + 1]))
      for (let y = Math.max(0, y0); y <= Math.min(this.wide - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(this.wide - 1, x1); x++) (this.cells[y * this.wide + x] ??= []).push(t)
    }
  }

  private cell(x: number): number { return Math.floor(((x / this.reach + 1) / 2) * this.wide) }

  /** How high the surface is at a place, where it is seen first; not if that is further than `deep` from `level`. */
  height(x: number, y: number, level: number, deep: number): number | null {
    const { flat, mesh: { indices } } = this, i = this.cell(x), j = this.cell(y)
    let best = -Infinity
    if (i >= 0 && j >= 0 && i < this.wide && j < this.wide) for (const t of this.cells[j * this.wide + i] ?? []) {
      const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3
      const area = (flat[b] - flat[a]) * (flat[c + 1] - flat[a + 1]) - (flat[c] - flat[a]) * (flat[b + 1] - flat[a + 1])
      if (area === 0) continue
      const u = ((x - flat[a]) * (flat[c + 1] - flat[a + 1]) - (flat[c] - flat[a]) * (y - flat[a + 1])) / area
      const v = ((flat[b] - flat[a]) * (y - flat[a + 1]) - (x - flat[a]) * (flat[b + 1] - flat[a + 1])) / area
      if (u < -LAY.EDGE || v < -LAY.EDGE || u + v > 1 + LAY.EDGE) continue
      const h = flat[a + 2] + u * (flat[b + 2] - flat[a + 2]) + v * (flat[c + 2] - flat[a + 2])
      if (h > best && Math.abs(h - level) <= deep) best = h
    }
    return best > -Infinity ? best : null
  }

  /** The place on the surface at (x, y). Where the model ends before that, the last one on the way there. */
  near(x: number, y: number, level: number, deep: number): Vec3 | null {
    for (let part = 1; part >= 0; part -= 1 / 32) {
      const h = this.height(x * part, y * part, level, deep)
      if (h !== null) return this.at.map((o, k) => o + x * part * this.ways[0][k] + y * part * this.ways[1][k] + h * this.ways[2][k]) as Vec3
    }
    return null
  }
}

/** A ring for a part of the face, where the model was pressed; null where it cannot be laid. */
export function startRing(part: FacePart, { place, eye, up: above, view }: Press, { mesh, info, mirror, loops, side }: Ground): Ring | null {
  const { long, wide, high, drop, rise } = RING[part], { one, pair } = PARTS.find(p => p.part === part)!, count = POINTS[part]
  // As large as it is on the face that the other loops are of.
  const faces = loops.map(l => halfOf(l.points) / RING[l.part].long)
  const face = faces.length > 0 ? faces.reduce((s, x) => s + x, 0) / faces.length : Math.min(LAY.FACE[0] * view, LAY.FACE[1] * info.diagonal)
  const most = LAY.MOST * info.diagonal, fit = (size: number): number => Math.min(most, Math.max(LAY.LEAST * side, size)), alone = fit(Math.max(LAY.EASY * side, long * face))

  // It lies on what is seen of the model from the eye. A nose or a mouth in the mirror lies over the middle, and is seen from
  // straight before it, or if it was pressed from the side, from outside of the model.
  const at = [...place] as Vec3, own = mirror && !pair ? mirror.axis : null
  if (own !== null) at[own] = mirror!.at
  const straight = (way: Vec3): Vec3 => way.map((x, k) => (k === own ? 0 : x)) as Vec3
  const waysOf = (front: Vec3): [Vec3, Vec3, Vec3] => {
    const right = unit(cross(above, front))
    if (own !== null) right.forEach((x, k) => { right[k] = k !== own ? 0 : x < 0 ? -1 : 1 })
    return [right, cross(front, right), front]
  }
  const seen = straight(unit(less(eye, place))), out = straight(less(at, info.bboxMin.map((x, k) => (x + info.bboxMax[k]) / 2) as Vec3))
  const ways = waysOf(unit(Math.hypot(...seen) < 0.3 ? out : seen)), [right, up, front] = ways
  const patch = new Patch(mesh, at, ways, most), level = own === null ? 0 : patch.height(0, 0, 0, most)
  if (level === null) return null
  // Where the surface is seen askew, the ring is not: it is as wide and as high as on a surface seen straight on.
  const far = LAY.AROUND * alone, around = Array.from({ length: 32 }, (_, k) => patch.near(far * Math.cos((k / 16) * Math.PI), far * Math.sin((k / 16) * Math.PI), level, LAY.DEEP * far))
  const way = unit(straight(facing(around.filter(p => p !== null), front))), [sideways, upwards] = dot(way, front) < LAY.STRAIGHT ? waysOf(way) : ways
  const [xx, xy, yx, yy] = [dot(sideways, right), dot(upwards, right), dot(sideways, up), dot(upwards, up)], flat = Math.max(0.2, xx * yy - xy * yx)

  // Of a pair it is the one on its side of the middle: where the model is most alike on both sides, across the view for an
  // eye, and across the surface for an ear.
  const across = part === 'ears' ? way : right, guesses = info.symmetry?.length ? info.symmetry : [0, 1, 2].map(axis => ({ axis, at: (info.bboxMin[axis] + info.bboxMax[axis]) / 2, off: 1 }))
  const halves = mirror ? { ...mirror, off: 0 } : [...guesses].sort((a, b) => (a.off + 0.1) / (Math.abs(across[a.axis]) + 0.05) - (b.off + 0.1) / (Math.abs(across[b.axis]) + 0.05))[0]
  const { axis } = halves, sideOf = (l: FaceLoop): number => (middleOf(l.points)[axis] < middle ? -1 : 1) * (l.name.startsWith('Left') ? 1 : -1)
  let middle = halves.at
  const same = loops.filter(l => l.part === part), known = loops.find(l => l.twin !== l.name)
  // A head that is turned has both its eyes on one side of the model: there the one that is laid already tells.
  if (halves.off > LAY.ALIKE && same.length === 1 && Math.hypot(...less(middleOf(same[0].points), at)) > alone + halfOf(same[0].points)) middle = (middleOf(same[0].points)[axis] + at[axis]) / 2
  const here = at[axis] < middle ? -1 : 1, left = known ? sideOf(known) : part === 'eyes' ? Math.sign(right[axis]) || 1 : 1
  const names = pair ? [`Left ${one}`, `Right ${one}`] : [one, one]
  if (here !== left) names.reverse()
  // By itself it fits on its side. With symmetry it also stops before the middle when it is drawn out.
  const room = pair && halves.off <= LAY.ALIKE ? (Math.abs(at[axis] - middle) - LAY.APART * side) / (wide * Math.abs(right[axis]) + 1e-9) : most, usual = fit(Math.min(alone, room))

  const image = (p: Vec3): Vec3 => p.map((x, k) => (k === axis ? 2 * middle - x : x)) as Vec3
  return {
    usual,
    sizeAt(gone) {
      const v = less(place, at).map((x, k) => x + gone[k]) as Vec3, h = dot(v, right), w = dot(v, up)
      const x = (h * yy - w * xy) / flat / wide, y = (w * xx - h * yx) / flat / high, higher = 1 - rise * rise
      return fit((Math.sqrt((rise * y) ** 2 + higher * (x * x + y * y)) - rise * y) / higher)
    },
    loops(size) {
      // A pair begins at the outer corner and goes on downwards; what lies in the middle begins at the top.
      const outer = right[axis] * here < 0 ? -1 : 1, line = Array.from({ length: count }, (_, k): [number, number] => {
        const turn = (k / count) * 2 * Math.PI, c = Math.cos(turn), s = Math.sin(turn)
        const [x, y] = pair ? [outer * wide * size * c, high * size * (rise - s)] : [-wide * size * s * (1 - drop * c), high * size * (c + rise)]
        return [x * xx + y * xy, x * yx + y * yy]
      })
      const points = lift({ near: (x, y) => patch.near(x, y, level, LAY.DEEP * size) }, line, 0.1 * size)
      if (!points) return []
      const [name, twin] = names
      if (!mirror) return [{ name, part, twin, points }]
      if (pair) {
        points.forEach((p, i) => {
          if (here * (p[axis] - middle) >= LAY.APART * side) return
          p[axis] = middle + here * LAY.APART * side
          // Back onto the surface: it was moved along the plane that is seen.
          const off = less(p, at), on = patch.near(dot(off, right), dot(off, up), level, most)
          if (on && here * (on[axis] - middle) > 0) points[i] = on
        })
        return [{ name, part, twin, points }, { name: twin, part, twin: name, points: points.map(image) }]
      }
      points[0][axis] = points[count / 2][axis] = middle
      for (let k = 1; k < count / 2; k++) points[count - k] = image(points[k])
      return [{ name, part, twin, points }]
    },
  }
}
