// The outlines that the squares go along on a face: around each eye, the nose and the mouth. They begin with the points
// that the landmarker gives (https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker). Those of the eyes
// fit people and not the large eyes of a drawn figure, so an eye is looked for on the surface itself.
import type { Vec3 } from '../../engine/types'
import type { Places } from './shots'

type Point = [number, number]

export type FacePart = 'eyes' | 'nose' | 'mouth' | 'ears'
/** A closed line over the face through its points. `twin`: the loop that is its image in the mirror, itself for one that
 *  goes over the middle, whose first point lies there. Point i of an eye or an ear has its image at i of the other one; point i of
 *  the nose and the mouth at n - i of the same. */
export interface FaceLoop { name: string; part: FacePart; twin: string; points: Vec3[] }
/** What the parts are called. Of a pair there are two, a left and a right one. */
export const PARTS: readonly { part: FacePart; one: string; all: string; pair: boolean }[] = [
  { part: 'eyes', one: 'Eye', all: 'Eyes', pair: true }, { part: 'nose', one: 'Nose', all: 'Nose', pair: false },
  { part: 'mouth', one: 'Mouth', all: 'Mouth', pair: false }, { part: 'ears', one: 'Ear', all: 'Ears', pair: true },
]

const MOUTH = [0, 37, 39, 40, 185, 61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267]
// The bridge, one side of the nose and what is under it. The loop is the line around them all, as a drop with a
// round top: the waist that a nose has beside its bridge would leave the squares in it no room, and around a sharp tip they
// would fan out.
const NOSE = [6, 122, 196, 236, 198, 209, 49, 64, 98, 97, 2, 326, 327, 294, 279, 429, 420, 456, 419, 351]
// From the outer corner along the lower lid to the inner corner, and back along the upper one.
const RIGHT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]
const LEFT_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]
/** Forehead, chin, and the two sides of the face. */
export const FRAME = { top: 10, chin: 152, right: 234, left: 454 } as const

export const POINTS: Readonly<Record<FacePart, number>> = { eyes: 16, nose: 16, mouth: 20, ears: 16 }
/** All in heights of the face. */
const EAR = {
  WIDE: 0.15,            // an ear is narrower than twice this: what is, and stands out, may be one,
  OUT: 0.04,             // if it stands out this far
  LEAST: 0.012, MOST: 0.25,     // its area
  AROUND: 0.05,          // the loop goes this far around it, on the head
} as const
const EYE = {
  AROUND: 1.7,           // of the width of the eye found: how far from its middle the eyeball is looked for
  BENDS: [9, 13, 18, 25, 34],   // degrees over a few pixels: what is taken for its rim, tried one after another
  LEAST: 0.18, MOST: 5,  // of that width squared: its area
  ROUND: 0.8,            // how much of its outline it fills
  OFF: 0.05,             // of its size: how far it may be from a ball in the mean
  WIDER: 1.07,           // the loop goes this much around it: on the rim of the lids
} as const

/** Even steps along a closed line of points in the picture. The first stays the first. */
function evenly(line: Point[], count: number): Point[] {
  const n = line.length, sum = [0]
  for (let i = 0; i < n; i++) sum.push(sum[i] + Math.hypot(line[(i + 1) % n][0] - line[i][0], line[(i + 1) % n][1] - line[i][1]))
  const out: Point[] = []
  for (let k = 0, s = 0; k < count; k++) {
    const want = (k * sum[n]) / count
    while (s < n - 1 && sum[s + 1] < want) s++
    const t = (want - sum[s]) / Math.max(1e-9, sum[s + 1] - sum[s]), a = line[s], b = line[(s + 1) % n]
    out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
  }
  return out
}

/** The line around points, from the first of them, in the order that they have. */
function around(line: Point[]): Point[] {
  const n = line.length, out: Point[] = [line[0]]
  const side = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const turn = Math.sign(line.reduce((s, p, i) => s + p[0] * line[(i + 1) % n][1] - p[1] * line[(i + 1) % n][0], 0))
  for (let i = 1; i <= n; i++) {
    const p = line[i % n]
    while (out.length > 1 && side(out[out.length - 2], out[out.length - 1], p) * turn <= 0) out.pop()
    if (i < n) out.push(p)
  }
  return out
}

/** A closed line without sharp corners. */
function rounded(line: Point[]): Point[] {
  const n = 72
  let now = evenly(line, n)
  for (let pass = 0; pass < 30; pass++) now = now.map((p, i) => [0, 1].map(k => (now[(i + n - 1) % n][k] + 2 * p[k] + now[(i + 1) % n][k]) / 4) as Point)
  return now
}

function centre(line: Point[]): Point {
  return [line.reduce((s, p) => s + p[0], 0) / line.length, line.reduce((s, p) => s + p[1], 0) / line.length]
}

/** The normals of the surface behind the pixels of a window, and how much it bends within a few of them. */
function bends(places: Places, left: number, top: number, wide: number): { bend: Float32Array; seen: Uint8Array } {
  const normal = new Float32Array(wide * wide * 3), seen = new Uint8Array(wide * wide), bend = new Float32Array(wide * wide).fill(180)
  for (let j = 0; j < wide; j++) for (let i = 0; i < wide; i++) {
    const x = left + i, y = top + j
    if (!places.has(x - 2, y) || !places.has(x + 2, y) || !places.has(x, y - 2) || !places.has(x, y + 2)) continue
    const a = places.at(x - 2, y), b = places.at(x + 2, y), c = places.at(x, y + 2), d = places.at(x, y - 2)
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]]
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(n[0], n[1], n[2])
    if (!(l > 0)) continue
    seen[j * wide + i] = 1
    for (let q = 0; q < 3; q++) normal[(j * wide + i) * 3 + q] = n[q] / l
  }
  const far = 3
  for (let j = far; j < wide - far; j++) for (let i = far; i < wide - far; i++) {
    if (!seen[j * wide + i]) continue
    let least = 1
    for (const [dx, dy] of [[far, 0], [0, far], [2, 2], [2, -2]]) {
      const p = (j + dy) * wide + i + dx, q = (j - dy) * wide + i - dx
      if (!seen[p] || !seen[q]) { least = -1; break }
      least = Math.min(least, normal[p * 3] * normal[q * 3] + normal[p * 3 + 1] * normal[q * 3 + 1] + normal[p * 3 + 2] * normal[q * 3 + 2])
    }
    bend[j * wide + i] = (Math.acos(Math.max(-1, Math.min(1, least))) * 180) / Math.PI
  }
  return { bend, seen }
}

/** How far points are from the ball that fits them best, in the mean, as a part of `size`. */
function offBall(points: Vec3[], size: number): number {
  // x² + y² + z² = 2 a x + 2 b y + 2 c z + d, by least squares, around the middle of the points.
  const n = points.length, m = [0, 1, 2].map(k => points.reduce((s, p) => s + p[k], 0) / n)
  const A = Array.from({ length: 4 }, () => new Float64Array(5))
  for (const p of points) {
    const r = [(p[0] - m[0]) / size, (p[1] - m[1]) / size, (p[2] - m[2]) / size, 1], s = r[0] ** 2 + r[1] ** 2 + r[2] ** 2
    for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += r[i] * r[j]; A[i][4] += r[i] * s }
  }
  for (let i = 0; i < 4; i++) A[i][i] += 1e-9 * n
  for (let i = 0; i < 4; i++) {
    let p = i
    for (let k = i + 1; k < 4; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k
    ;[A[i], A[p]] = [A[p], A[i]]
    for (let k = 0; k < 4; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let q = i; q < 5; q++) A[k][q] -= f * A[i][q] }
  }
  const [a, b, c, d] = [0, 1, 2, 3].map(i => A[i][4] / A[i][i]), x = a / 2, y = b / 2, z = c / 2, R = Math.sqrt(Math.max(0, d + x * x + y * y + z * z))
  return points.reduce((s, p) => s + Math.abs(Math.hypot((p[0] - m[0]) / size - x, (p[1] - m[1]) / size - y, (p[2] - m[2]) / size - z) - R), 0) / n
}

/** The outline of the eyeball near an eye that was found, from its outer corner along the lower lid; null when there is
 *  none that can be told from the skin around it. */
export function eyeball(places: Places, eye: Point[]): Point[] | null {
  const mid = centre(eye), width = Math.hypot(eye[8][0] - eye[0][0], eye[8][1] - eye[0][1])
  if (!(width > 12)) return null
  const half = Math.round(EYE.AROUND * width), wide = half * 2 + 1, left = Math.round(mid[0]) - half, top = Math.round(mid[1]) - half
  const { bend } = bends(places, left, top, wide)
  let best: number[] | null = null, most = 0
  for (const limit of EYE.BENDS) {
    const of = new Int32Array(wide * wide)
    for (let first = 0, name = 1; first < of.length; first++) {
      if (of[first] || bend[first] > limit) continue
      const list = [first]
      let edge = false
      of[first] = name
      for (let h = 0; h < list.length; h++) {
        const p = list[h], i = p % wide, j = (p / wide) | 0
        if (i < 5 || j < 5 || i > wide - 6 || j > wide - 6) edge = true
        for (const q of [p - 1, p + 1, p - wide, p + wide]) if (q >= 0 && q < of.length && !of[q] && bend[q] <= limit) { of[q] = name; list.push(q) }
      }
      name++
      const area = list.length / (width * width)
      if (edge || area < EYE.LEAST || area > EYE.MOST) continue
      const ring = rim(list, wide), c: Point = [list.reduce((s, p) => s + (p % wide), 0) / list.length, list.reduce((s, p) => s + ((p / wide) | 0), 0) / list.length]
      let filled = 0
      for (let k = 0; k < ring.length; k++) { const a = ring[k], b = ring[(k + 1) % ring.length]; filled += (a * b * Math.sin((2 * Math.PI) / ring.length)) / 2 }
      const round = list.length / filled
      const some = list.filter((_, k) => k % Math.max(1, Math.floor(list.length / 400)) === 0).map(p => places.at(left + (p % wide), top + ((p / wide) | 0)))
      const a = places.at(left + (list[0] % wide), top + ((list[0] / wide) | 0)), b = places.at(left + (list[list.length - 1] % wide), top + ((list[list.length - 1] / wide) | 0))
      const unit = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) || 1, off = offBall(some, unit)
      if (round < EYE.ROUND || off > EYE.OFF) continue
      const away = Math.hypot(c[0] - half, c[1] - half) / width, score = Math.sqrt(area) * round * Math.exp(-away * away) * (1 - off / EYE.OFF / 2)
      if (score > most) { most = score; best = list }
    }
  }
  if (!best) return null
  const c: Point = [best.reduce((s, p) => s + (p % wide), 0) / best.length, best.reduce((s, p) => s + ((p / wide) | 0), 0) / best.length]
  const ring = soften(rim(best, wide)), n = ring.length
  // From the outer corner downwards: the way that the points of the landmarker go.
  const outer = eye[0][0] < eye[8][0] ? -1 : 1, line: Point[] = []
  for (let k = 0; k < 64; k++) {
    const turn = (k / 64) * 2 * Math.PI, x = outer * Math.cos(turn), y = Math.sin(turn)
    const at = (((Math.atan2(y, x) / (2 * Math.PI)) * n) % n + n) % n, i = Math.floor(at), r = ring[i % n] + (at - i) * (ring[(i + 1) % n] - ring[i % n])
    const R = (r + 4) * EYE.WIDER                // 4: the rim itself was left out, where it bends
    line.push([left + c[0] + x * R, top + c[1] + y * R])
  }
  return line
}

/** How far a patch of pixels reaches from its middle, in 96 directions. */
function rim(list: number[], wide: number): number[] {
  const cx = list.reduce((s, p) => s + (p % wide), 0) / list.length, cy = list.reduce((s, p) => s + ((p / wide) | 0), 0) / list.length
  const n = 96, out = new Array<number>(n).fill(0)
  for (const p of list) {
    const x = (p % wide) - cx, y = ((p / wide) | 0) - cy, k = ((Math.round((Math.atan2(y, x) / (2 * Math.PI)) * n) % n) + n) % n
    out[k] = Math.max(out[k], Math.hypot(x, y))
  }
  for (let k = 0; k < n; k++) if (out[k] === 0) out[k] = Math.max(out[(k + 1) % n], out[(k + n - 1) % n])
  return out
}

/** Without spikes, and round. */
function soften(ring: number[]): number[] {
  const n = ring.length
  let now = ring.map((_, k) => [-3, -2, -1, 0, 1, 2, 3].map(i => ring[(k + i + n) % n]).sort((a, b) => a - b)[3])
  for (let pass = 0; pass < 6; pass++) now = now.map((r, k) => (now[(k + n - 1) % n] + 2 * r + now[(k + 1) % n]) / 4)
  return now
}

/** The loop around an ear, in a picture of the side of the head: the landmarker knows no ears, so it is what stands out
 *  there. `out`: the way that the picture is taken against; `height`: of the face; `width`: of the model in the picture;
 *  `forward`: 1 if the face looks to the right in the picture, else -1. From the front of the ear downwards. */
export function earLoop(places: Places, out: Vec3, height: number, width: number, forward: 1 | -1): Vec3[] | null {
  const n = 128, step = places.size / n, cell = width / n, r = Math.round((EAR.WIDE * height) / cell), far = -1e9
  const high = new Float64Array(n * n).fill(far)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = Math.floor((i + 0.5) * step), y = Math.floor((j + 0.5) * step)
    if (places.has(x, y)) { const p = places.at(x, y); high[j * n + i] = p[0] * out[0] + p[1] * out[1] + p[2] * out[2] }
  }
  // The head without what is narrower than a disc: the lowest place under the disc, and of those the highest.
  const disc: [number, number][] = []
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r) disc.push([i, j])
  const over = (from: Float64Array, pick: (a: number, b: number) => number): Float64Array => {
    const to = new Float64Array(n * n)
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let x = from[j * n + i]
      for (const [a, b] of disc) if (i + a >= 0 && j + b >= 0 && i + a < n && j + b < n) x = pick(x, from[(j + b) * n + i + a])
      to[j * n + i] = x
    }
    return to
  }
  const head = over(over(high, Math.min), Math.max), of = new Uint8Array(n * n)
  let best: number[] | null = null, most = 0
  for (let first = 0; first < n * n; first++) {
    const stands = (p: number): boolean => high[p] > far && high[p] - head[p] > EAR.OUT * height && head[p] > far
    if (of[first] || !stands(first)) continue
    const list = [first]
    let edge = false
    of[first] = 1
    for (let h = 0; h < list.length; h++) {
      const p = list[h], i = p % n, j = (p / n) | 0
      if (i < 1 || j < 1 || i > n - 2 || j > n - 2) { edge = true; continue }
      for (const q of [p - 1, p + 1, p - n, p + n]) if (!of[q] && stands(q)) { of[q] = 1; list.push(q) }
    }
    const area = (list.length * cell * cell) / (height * height)
    if (edge || area < EAR.LEAST || area > EAR.MOST) continue
    // The picture has the place of the ear in its middle.
    const cx = list.reduce((s, p) => s + (p % n), 0) / list.length, cy = list.reduce((s, p) => s + ((p / n) | 0), 0) / list.length
    const away = (Math.hypot(cx - n / 2, cy - n / 2) * cell) / height, score = area * Math.exp(-((away / 0.3) ** 2))
    if (score > most) { most = score; best = list }
  }
  if (!best || most < 0.3 * EAR.LEAST) return null
  const cx = best.reduce((s, p) => s + (p % n), 0) / best.length, cy = best.reduce((s, p) => s + ((p / n) | 0), 0) / best.length
  const ring = soften(rim(best, n)), m = ring.length, line: Point[] = []
  for (let k = 0; k < 64; k++) {
    const turn = (k / 64) * 2 * Math.PI, x = forward * Math.cos(turn), y = Math.sin(turn)
    const at = (((Math.atan2(y, x) / (2 * Math.PI)) * m) % m + m) % m, i = Math.floor(at)
    const R = ring[i % m] + (at - i) * (ring[(i + 1) % m] - ring[i % m]) + 0.5 + (EAR.AROUND * height) / cell
    line.push([(cx + 0.5 + x * R) * step, (cy + 0.5 + y * R) * step])
  }
  return lift(places, evenly(line, POINTS.ears), 0.02 * height)
}

/** The points of a line in the picture on the surface. A point that fell into a gap, as between the lips, comes back to
 *  where those before and after it are. */
export function lift(places: Pick<Places, 'near'>, line: Point[], unit: number): Vec3[] | null {
  const n = line.length, at = line.map(([x, y]) => places.near(x, y))
  if (at.some(p => !p)) return null
  const points = at as Vec3[]
  for (let round = 0; round < 3; round++) for (let i = 0; i < n; i++) {
    const a = points[(i + n - 1) % n], b = points[(i + 1) % n], p = points[i]
    const gap = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), off = Math.hypot(p[0] - (a[0] + b[0]) / 2, p[1] - (a[1] + b[1]) / 2, p[2] - (a[2] + b[2]) / 2)
    if (off > 0.75 * Math.max(gap, unit)) points[i] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  }
  return points
}

/** The loops of a face that fills a picture. `marks`: xyz per point of the landmarker. */
export function outlinesOf(places: Places, marks: Float32Array): FaceLoop[] {
  const at = (i: number): Point => [marks[i * 3] * places.size, marks[i * 3 + 1] * places.size], loops: FaceLoop[] = []
  const top = places.near(...at(FRAME.top)), chin = places.near(...at(FRAME.chin))
  const unit = top && chin ? 0.02 * Math.hypot(top[0] - chin[0], top[1] - chin[1], top[2] - chin[2]) : 0
  const add = (name: string, part: FacePart, twin: string, line: Point[]): void => {
    const points = lift(places, line, unit)
    if (points) loops.push({ name, part, twin, points })
  }
  const eyes = [RIGHT_EYE, LEFT_EYE].map(list => list.map(at)), balls = eyes.map(eye => eyeball(places, eye))
  // What was seen of one eye only is not trusted for a pair.
  const both = balls[0] !== null && balls[1] !== null
  ;['Right Eye', 'Left Eye'].forEach((name, i) => add(name, 'eyes', i === 0 ? 'Left Eye' : 'Right Eye', evenly(both ? balls[i]! : eyes[i], POINTS.eyes)))
  add('Mouth', 'mouth', 'Mouth', evenly(MOUTH.map(at), POINTS.mouth))
  add('Nose', 'nose', 'Nose', evenly(rounded(around(NOSE.map(at))), POINTS.nose))
  return loops
}

/** The same on both sides of the plane: each point halfway between where it is and where its image says it should be. */
export function evenOut(loops: FaceLoop[], axis: number, at: number): FaceLoop[] {
  return loops.map(loop => {
    const other = loops.find(l => l.name === loop.twin), n = loop.points.length
    if (!other || other.points.length !== n) return loop
    return { ...loop, points: loop.points.map((p, i) => {
      const q = other.points[other === loop ? (n - i) % n : i]
      return p.map((x, k) => (x + (k === axis ? 2 * at - q[k] : q[k])) / 2) as Vec3
    }) }
  })
}

/** Points close together along the closed curve through the points of a loop. */
export function curve(points: readonly Vec3[], each = 8): Vec3[] {
  const n = points.length, out: Vec3[] = []
  for (let i = 0; i < n; i++) {
    const a = points[(i + n - 1) % n], b = points[i], c = points[(i + 1) % n], d = points[(i + 2) % n]
    for (let k = 0; k < each; k++) {
      const t = k / each, t2 = t * t, t3 = t2 * t
      out.push([0, 1, 2].map(q => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t2 + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t3)) as Vec3)
    }
  }
  return out
}
