// What the strokes paint, per vertex of F (docs/DESIGN.md, section 2.5), and what the page shows of it.
//
// A stroke is a line of points on the surface, drawn with a round brush. A vertex of F takes from a stroke what its
// nearest point on that line gives it, once, however many points the line has: full under the line, falling to
// nothing at the radius of the brush. The line is only looked at where it lies on the vertex's side of the model, so
// a brush on one face of a thin wall leaves the other face alone.
//
// Density and magnetism are sums, kept between -1 and 1 after every stroke: a brush that takes away always finds
// something to take. A direction has no forward and no sideways, so it is kept as the number z = e^(i 4 angle) in
// the tangent basis of the vertex: a stroke drawn back over itself, or across itself at a right angle, says the same
// thing again. How firmly it is painted is the size of z; a stroke that takes away makes it smaller by what the same
// stroke lays, and leaves the direction as it is.
//
// A stroke with mirror planes is laid as itself and as its images, all as one line: a vertex still takes from the
// nearest point of all of them, once, so nothing is laid double where a stroke crosses its own mirror.
//
// A brush may be narrower than the triangles of F are wide. Then a vertex is seldom within its radius, and the paint
// would fall between the vertices. So where a brush is narrower than twice the longest edge of the triangle it stands
// on, the corners of that triangle take at least their share of the place under the brush: what F shows there is at
// least a third of the paint, and all of it on a vertex. A wider brush is as it always was.
//
// A `single` stroke is a value set on one vertex. Density and magnetism of F stay as they are under it: a run reads
// those from the vertex itself (pins.ts). A direction is a field, so that one is set on F, at the corners of the
// place of the vertex, after all strokes: whatever is painted there, the vertex has the direction it was given.
import { SurfaceHit } from '../source'
import type { Mirror, Stroke } from '../types'
import { K, type FieldSurface, type PaintStrokes, type ShowPaint } from './contract'

/** Two points of a stroke closer than this are one, of D. */
const SAME_POINT = 1e-6
/** A direction stroke says nothing to a vertex whose surface it runs into or out of: the part of its unit direction
 *  that lies in the vertex's tangent plane must be at least this long. */
const TANGENT_MIN = 0.1
/** A direction that is painted less firmly than this after a stroke took from it is not painted at all. */
const ERASED = 1e-6
/** What an eraser leaves of density or magnetism that is less than this is gone too. */
const DUST = 0.02
/** The size of a merged point, in radii of the brush: its width, and room for the neighbours that settle closer than
 *  their size. Measured on 32 dabs: 19 leave one point or none, 28 two at most; with the bare width 12 and 29. */
const MERGE_SIZE = 2.6
/** A corner of a triangle with less of a place than this has none of it. */
const SHARE_MIN = 1e-6
/** A segment is looked at in at most this many places for the triangles it runs over. */
const SAMPLES_MOST = 256

/** The longest edge of every triangle of F, squared, and the longest of all. Made once per F. */
const edgesOf = new WeakMap<FieldSurface, { longest2: Float32Array; most2: number }>()
function edges(field: FieldSurface): { longest2: Float32Array; most2: number } {
  let known = edgesOf.get(field)
  if (!known) {
    const { indices, positions: P } = field, triangles = indices.length / 3, longest2 = new Float32Array(triangles)
    let most2 = 0
    for (let t = 0; t < triangles; t++) {
      let longest = 0
      for (let k = 0; k < 3; k++) {
        const a = indices[t * 3 + k] * 3, b = indices[t * 3 + ((k + 1) % 3)] * 3
        longest = Math.max(longest, (P[a] - P[b]) ** 2 + (P[a + 1] - P[b + 1]) ** 2 + (P[a + 2] - P[b + 2]) ** 2)
      }
      longest2[t] = longest
      if (longest > most2) most2 = longest
    }
    edgesOf.set(field, known = { longest2, most2 })
  }
  return known
}

/** The images of a stroke: per image three signs and three places. A coordinate c of the image is c where the sign is
 *  1, and 2 x place - c where it is -1. The first image is the stroke itself. */
function imagesOf(mirror: Mirror | undefined): number[][] {
  const images: number[][] = [[1, 1, 1, 0, 0, 0]]
  if (!Array.isArray(mirror)) return images
  for (let axis = 0; axis < 3; axis++) {
    const place = mirror[axis]
    if (typeof place !== 'number' || !Number.isFinite(place)) continue
    for (let i = 0, n = images.length; i < n; i++) {
      const image = images[i].slice()
      image[axis] = -1
      image[3 + axis] = place
      images.push(image)
    }
  }
  return images
}

/** A stroke as the fields keep it: its own copy. */
function copyOf(stroke: Stroke): Stroke {
  const copy: Stroke = {
    id: stroke.id, kind: stroke.kind, points: stroke.points.slice(), radius: stroke.radius, amount: stroke.amount,
  }
  if (stroke.mirror) copy.mirror = [stroke.mirror[0], stroke.mirror[1], stroke.mirror[2]]
  if (stroke.single) copy.single = true
  if (stroke.erase) copy.erase = true
  if (stroke.closed) copy.closed = true
  return copy
}

export const paintStrokes: PaintStrokes = (source, field, strokes, from) => {
  const n = field.vertexCount, D = source.diagonal
  // The fields of the strokes that are painted already are the start, as copies: what was handed out stays as it is.
  const start = from && from.density.length === n && from.strokes.length <= strokes.length ? from : null
  const density = start ? start.density.slice() : new Float32Array(n)
  const magnetism = start ? start.magnetism.slice() : new Float32Array(n)
  const direction = start ? start.direction.slice() : new Float32Array(n * 2)
  const merge = start ? start.merge.slice() : new Float32Array(n)
  const kept: Stroke[] = start ? start.strokes.slice() : []

  const P = field.positions, N = field.vertexNormals, faces = field.faceNormals
  // Per vertex, for the stroke in hand: which stroke last reached it, how near its nearest segment came (squared),
  // and which segment that was. `reached` lists the vertices of the stroke in hand.
  const stamp = new Uint32Array(n), nearest = new Float64Array(n), segmentOf = new Uint32Array(n)
  const reached = new Uint32Array(n)
  let count = 0, mark = 0
  // The points of the stroke in hand, image after image, and for each the normal of the face under it, the triangle
  // of F it lies on and its place in that triangle.
  let own = new Float64Array(192), points = new Float64Array(192), normals = new Float64Array(192)
  let under = new Uint32Array(64), shares = new Float64Array(192)
  const hit = new SurfaceHit(), basis = new Float64Array(6)
  const { indices } = field
  let narrow: { longest2: Float32Array; most2: number } | null = null

  // The segment in hand, from a to b, and the brush.
  let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0, length2 = 0, segment = 0, r2 = 0
  let nax = 0, nay = 0, naz = 0, nbx = 0, nby = 0, nbz = 0
  const visit = (v: number): void => {
    const o = v * 3, px = P[o] - ax, py = P[o + 1] - ay, pz = P[o + 2] - az
    const t = length2 > 0 ? Math.min(1, Math.max(0, (px * bx + py * by + pz * bz) / length2)) : 0
    const dx = px - t * bx, dy = py - t * by, dz = pz - t * bz, d2 = dx * dx + dy * dy + dz * dz
    if (!(d2 < r2)) return
    const known = stamp[v] === mark
    if (known && d2 >= nearest[v]) return
    // The stroke's side of the model there: the normals of its two ends, by how far along the nearest point is.
    const nx = nax + t * (nbx - nax), ny = nay + t * (nby - nay), nz = naz + t * (nbz - naz)
    const facing = nx * N[o] + ny * N[o + 1] + nz * N[o + 2]
    if (!(facing > K.THROUGH_DOT * Math.sqrt(nx * nx + ny * ny + nz * nz))) return
    if (!known) { stamp[v] = mark; reached[count++] = v }
    nearest[v] = d2
    segmentOf[v] = segment
  }
  /** The corners of triangle t take their share (u, v, w) of a place under a brush that is narrower than twice the
   *  longest edge of t: as a distance that gives exactly that share. */
  const share = (t: number, u: number, v: number, w: number): void => {
    if (!narrow || !(r2 < 4 * narrow.longest2[t])) return
    for (let k = 0; k < 3; k++) {
      const part = Math.min(1, k === 0 ? u : k === 1 ? v : w)
      if (!(part > SHARE_MIN)) continue
      const x = indices[t * 3 + k], d2 = r2 * (1 - Math.sqrt(part)), known = stamp[x] === mark
      if (known && d2 >= nearest[x]) continue
      if (!known) { stamp[x] = mark; reached[count++] = x }
      nearest[x] = d2
      segmentOf[x] = segment
    }
  }

  for (let s = kept.length; s < strokes.length; s++) {
    const stroke = strokes[s]
    kept.push(copyOf(stroke))
    if (stroke.single) continue                    // set on a vertex: not painted
    if (stroke.kind === 'seam' || stroke.kind === 'flow') continue             // a line: not paint (seams.ts)
    const r = (Math.max(stroke.radius, K.BRUSH_MIN) * D) / 100, a = Math.min(1, Math.max(-1, stroke.amount))
    if (!(r > 0) || !Number.isFinite(r) || !(a > 0 || a < 0)) continue

    // Its points, without those that lie on the one before.
    const given = Math.floor(stroke.points.length / 3), same = (SAME_POINT * D) ** 2
    if (own.length < given * 3) own = new Float64Array(given * 3)
    let m = 0
    for (let i = 0; i < given; i++) {
      const x = stroke.points[i * 3], y = stroke.points[i * 3 + 1], z = stroke.points[i * 3 + 2], o = m * 3
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      if (m > 0 && (x - own[o - 3]) ** 2 + (y - own[o - 2]) ** 2 + (z - own[o - 1]) ** 2 <= same) continue
      own[o] = x; own[o + 1] = y; own[o + 2] = z
      m++
    }
    // A single point is a dab. It has no direction.
    if (m === 0 || (stroke.kind === 'direction' && m < 2)) continue

    // The stroke and its mirror images, one after the other.
    const images = imagesOf(stroke.mirror), all = m * images.length
    if (points.length < all * 3) {
      points = new Float64Array(all * 3); normals = new Float64Array(all * 3)
      under = new Uint32Array(all); shares = new Float64Array(all * 3)
    }
    for (let g = 0; g < images.length; g++) {
      const image = images[g]
      for (let i = 0; i < m; i++) {
        const o = (g * m + i) * 3
        for (let k = 0; k < 3; k++) points[o + k] = image[k] > 0 ? own[i * 3 + k] : 2 * image[3 + k] - own[i * 3 + k]
        field.closest(points[o], points[o + 1], points[o + 2], hit)
        const f = hit.triangle * 3
        normals[o] = faces[f]; normals[o + 1] = faces[f + 1]; normals[o + 2] = faces[f + 2]
        under[g * m + i] = hit.triangle
        // A point that is not on the surface stands on no triangle.
        const on = hit.distance <= r
        shares[o] = on ? hit.u : 0; shares[o + 1] = on ? hit.v : 0; shares[o + 2] = on ? hit.w : 0
      }
    }

    // Every vertex in reach finds its nearest segment.
    mark++
    count = 0
    r2 = r * r
    // Only a brush that is narrower than twice the longest edge of F can be narrower than a triangle it stands on.
    narrow = null
    const known = edges(field)
    if (r2 < 4 * known.most2) narrow = known
    for (let g = 0; g < images.length; g++) {
      for (let part = 0; part < Math.max(1, m - 1); part++) {
        segment = g * m + part
        const from3 = segment * 3, to = g * m + Math.min(m - 1, part + 1), to3 = to * 3
        ax = points[from3]; ay = points[from3 + 1]; az = points[from3 + 2]
        bx = points[to3] - ax; by = points[to3 + 1] - ay; bz = points[to3 + 2] - az
        nax = normals[from3]; nay = normals[from3 + 1]; naz = normals[from3 + 2]
        nbx = normals[to3]; nby = normals[to3 + 1]; nbz = normals[to3 + 2]
        length2 = bx * bx + by * by + bz * bz
        const length = Math.sqrt(length2)
        // A long segment whose middle is off the surface is a chord through air, from one side of a rim to the other.
        if (length > K.JUMP * r) {
          field.closest(ax + bx / 2, ay + by / 2, az + bz / 2, hit)
          if (hit.distance > r / 2) continue
        }
        // The vertices around it, asked for in balls along it that are not much wider than the brush.
        const balls = Math.max(1, Math.ceil(length / (2 * r)))
        for (let q = 0; q < balls; q++) {
          const t = (q + 0.5) / balls
          field.near(ax + t * bx, ay + t * by, az + t * bz, length / (2 * balls) + r, visit)
        }
        if (!narrow) continue
        // The triangles it runs over: under its two ends, and under it every radius in between.
        share(under[segment], shares[from3], shares[from3 + 1], shares[from3 + 2])
        if (to !== segment) share(under[to], shares[to3], shares[to3 + 1], shares[to3 + 2])
        const places = Math.min(SAMPLES_MOST, Math.ceil(length / r))
        for (let q = 1; q < places; q++) {
          const t = q / places
          field.closest(ax + t * bx, ay + t * by, az + t * bz, hit)
          if (hit.distance <= r) share(hit.triangle, hit.u, hit.v, hit.w)
        }
      }
    }

    // Merging has no falloff: it holds for everything under the brush, and the widest brush counts.
    if (stroke.kind === 'merge') {
      for (let k = 0; k < count; k++) merge[reached[k]] = a > 0 ? Math.max(merge[reached[k]], MERGE_SIZE * r) : 0
      continue
    }

    // What the stroke gives each of them: all of it under the line, nothing at the radius.
    const values = stroke.kind === 'density' ? density : magnetism
    for (let k = 0; k < count; k++) {
      const v = reached[k], fall = 1 - nearest[v] / r2, f = fall * fall
      if (stroke.kind !== 'direction') {
        // The step is rounded as it is stored, so that the same stroke with the opposite amount takes it away again
        // to the last bit.
        const was = values[v], next = was + Math.fround(a * f)
        // An eraser works on what lies on its side of nothing, and stops there.
        if (!stroke.erase) values[v] = Math.min(1, Math.max(-1, next))
        else if (a < 0 ? was > 0 : was < 0) values[v] = (a < 0 ? next > DUST : next < -DUST) ? next : 0
        continue
      }
      const re = direction[v * 2], im = direction[v * 2 + 1]
      if (a < 0) {
        // Taking away: the direction stays and is painted less firmly, by as much as the same stroke would have
        // laid. What is left under a millionth is nothing, so a stroke laid on bare surface is taken away whole.
        const firm = Math.sqrt(re * re + im * im), left = firm + a * f
        const keep = left > ERASED ? left / firm : 0
        direction[v * 2] = keep * re; direction[v * 2 + 1] = keep * im
        continue
      }
      // The way the nearest segment runs, as an angle in the tangent basis of the vertex; then that angle four times.
      const o = segmentOf[v] * 3, tx = points[o + 3] - points[o], ty = points[o + 4] - points[o + 1]
      const tz = points[o + 5] - points[o + 2], tl2 = tx * tx + ty * ty + tz * tz
      field.basis(v, basis)
      const c = tx * basis[0] + ty * basis[1] + tz * basis[2], si = tx * basis[3] + ty * basis[4] + tz * basis[5]
      const l2 = c * c + si * si
      if (!(l2 >= TANGENT_MIN * TANGENT_MIN * tl2) || !(l2 > 0)) continue
      const c2 = (c * c - si * si) / l2, s2 = (2 * c * si) / l2, w = a * f
      direction[v * 2] = (1 - w) * re + w * (c2 * c2 - s2 * s2)
      direction[v * 2 + 1] = (1 - w) * im + w * 2 * c2 * s2
    }
  }

  // The directions that are set on single vertices, all of them again and in their order: they hold whatever was
  // painted over them since, and the last one for a vertex counts.
  for (const stroke of kept) {
    if (!stroke.single || stroke.kind !== 'direction') continue
    const p = stroke.points
    if (!(p.length >= 3) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue
    field.closest(p[0], p[1], p[2], hit)
    const a = Math.min(1, Math.max(0, stroke.amount)), t = hit.triangle * 3
    const tx = p.length >= 6 ? p[3] - p[0] : 0, ty = p.length >= 6 ? p[4] - p[1] : 0, tz = p.length >= 6 ? p[5] - p[2] : 0
    const tl2 = tx * tx + ty * ty + tz * tz
    for (let k = 0; k < 3; k++) {
      if (!((k === 0 ? hit.u : k === 1 ? hit.v : hit.w) > SHARE_MIN)) continue
      const v = indices[t + k]
      direction[v * 2] = 0; direction[v * 2 + 1] = 0
      if (!(a > 0) || !(tl2 > 0) || !Number.isFinite(tl2)) continue
      field.basis(v, basis)
      const c = tx * basis[0] + ty * basis[1] + tz * basis[2], si = tx * basis[3] + ty * basis[4] + tz * basis[5]
      const l2 = c * c + si * si
      if (!(l2 >= TANGENT_MIN * TANGENT_MIN * tl2) || !(l2 > 0)) continue
      const c2 = (c * c - si * si) / l2, s2 = (2 * c * si) / l2
      direction[v * 2] = a * (c2 * c2 - s2 * s2)
      direction[v * 2 + 1] = a * 2 * c2 * s2
    }
  }
  return { strokes: kept, density, magnetism, direction, merge }
}

export const showPaint: ShowPaint = (field, paint, kind) => {
  if (kind === 'merge') return { kind, values: paint.merge.map(width => (width > 0 ? 1 : 0)), directions: new Float32Array(0) }
  if (kind !== 'direction') {
    return { kind, values: (kind === 'density' ? paint.density : paint.magnetism).slice(), directions: new Float32Array(0) }
  }
  // A painted direction is a number z in the basis of its vertex: its size says how firmly it is painted, and a
  // quarter of its angle is the direction.
  const vertices = field.vertexCount, z = paint.direction, basis = new Float64Array(6)
  const values = new Float32Array(vertices), directions = new Float32Array(vertices * 3)
  for (let v = 0; v < vertices; v++) {
    const re = z[v * 2], im = z[v * 2 + 1], theta = Math.atan2(im, re) / 4, c = Math.cos(theta), s = Math.sin(theta)
    values[v] = Math.min(1, Math.sqrt(re * re + im * im))
    field.basis(v, basis)
    for (let k = 0; k < 3; k++) directions[v * 3 + k] = c * basis[k] + s * basis[3 + k]
  }
  return { kind, values, directions }
}
