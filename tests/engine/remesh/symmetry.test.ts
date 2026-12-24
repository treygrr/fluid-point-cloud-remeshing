// Strokes with mirror planes, and brushes narrower than the triangles of F (docs/DESIGN.md, section 2.5).
import { describe, expect, it } from 'vitest'
import { createSession } from '../../../src/engine/pipeline'
import { fieldOf, newCache } from '../../../src/engine/remesh/context'
import { type FieldSurface, type PaintFields } from '../../../src/engine/remesh/contract'
import { paintStrokes, showPaint } from '../../../src/engine/remesh/paint'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { cube, plate, torus } from '../../../src/engine/testmeshes'
import type { Mirror, PaintKind, SourceInput, Stroke } from '../../../src/engine/types'

interface Model { source: PreparedSource; field: FieldSurface; D: number }

function model(input: SourceInput): Model {
  const source = prepareSource(input)
  return { source, field: fieldOf(source, newCache()), D: source.diagonal }
}

let strokeId = 0
function stroke(kind: PaintKind, points: number[], amount = 1, radius = 4, mirror?: Mirror): Stroke {
  return { id: `s${strokeId++}`, kind, points, radius, amount, ...(mirror ? { mirror } : {}) }
}
const paint = (m: Model, strokes: Stroke[], from: PaintFields | null = null): PaintFields =>
  paintStrokes(m.source, m.field, strokes, from)
const sameBits = (a: Float32Array, b: Float32Array): boolean =>
  a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
const painted = (values: Float32Array): number => values.reduce((n, x) => n + (x !== 0 ? 1 : 0), 0)

/** `points` mirrored across the planes named by `signs`: -1 flips that axis around 0. */
const flipped = (points: number[], signs: number[]): number[] => points.map((x, i) => x * signs[i % 3])

/** The vertex of F at a place, or -1. */
function vertexAt(field: FieldSurface, x: number, y: number, z: number, D: number): number {
  let found = -1
  field.near(x, y, z, 1e-7 * D, v => { found = v })
  return found
}

/** What F shows at a place: the values of the corners of the triangle there, by their shares. */
function shownAt(field: FieldSurface, values: Float32Array, x: number, y: number, z: number): number {
  const hit = new SurfaceHit()
  field.closest(x, y, z, hit)
  const t = hit.triangle * 3, i = field.indices
  return hit.u * values[i[t]] + hit.v * values[i[t + 1]] + hit.w * values[i[t + 2]]
}

describe('a stroke with mirror planes', () => {
  const m = model(torus(32))
  // On top of the ring, well away from the three planes through the middle.
  const R = Math.max(...Array.from(m.field.positions).filter((_, i) => i % 3 === 0))
  const hit = new SurfaceHit()
  m.field.closest(R * 0.6, R * 0.45, R, hit)
  const dab = [hit.x, hit.y, hit.z]

  it('paints what the stroke and its image paint apart, where the two do not meet', () => {
    for (const kind of ['density', 'magnetism'] as const) {
      const one = paint(m, [stroke(kind, dab, 0.7, 5, [0, null, null])])
      const two = paint(m, [stroke(kind, dab, 0.7, 5), stroke(kind, flipped(dab, [-1, 1, 1]), 0.7, 5)])
      expect(painted(one[kind])).toBeGreaterThan(20)
      expect(sameBits(one[kind], two[kind])).toBe(true)
    }
  })

  it('has four images with two planes and eight with three', () => {
    for (const x of dab) expect(Math.abs(x)).toBeGreaterThan(0.05 * m.D)
    const alone = painted(paint(m, [stroke('density', dab, 1, 3)]).density)
    for (const [mirror, signs] of [
      [[0, 0, null], [[1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1]]],
      [[0, 0, 0], [[1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1], [1, 1, -1], [-1, 1, -1], [1, -1, -1], [-1, -1, -1]]],
    ] as [Mirror, number[][]][]) {
      const one = paint(m, [stroke('density', dab, 1, 3, mirror)])
      const apart = paint(m, signs.map(sign => stroke('density', flipped(dab, sign), 1, 3)))
      expect(sameBits(one.density, apart.density)).toBe(true)
      expect(painted(one.density)).toBeGreaterThan(alone * (signs.length - 1))
    }
  })

  it('counts once at a vertex where the stroke meets its own image', () => {
    // A dab close to the plane x = 0: wider than it is far from it.
    m.field.closest(0.01 * m.D, R, 0, hit)
    const near = [hit.x, hit.y, hit.z]
    const one = paint(m, [stroke('density', near, 0.5, 6, [0, null, null])]).density
    const left = paint(m, [stroke('density', near, 0.5, 6)]).density
    const right = paint(m, [stroke('density', flipped(near, [-1, 1, 1]), 0.5, 6)]).density
    let both = 0
    for (let v = 0; v < one.length; v++) {
      expect(one[v]).toBe(Math.max(left[v], right[v]))
      if (left[v] > 0 && right[v] > 0) both++
    }
    expect(both).toBeGreaterThan(10)
    // Never more than one stroke lays, also in the middle.
    expect(Math.max(...one)).toBeLessThanOrEqual(0.5)
  })

  it('takes away again what it laid, to the last bit', () => {
    const mirror: Mirror = [0, 0, null]
    const laid = stroke('density', dab, 0.5, 5, mirror), taken = stroke('density', dab, -0.5, 5, mirror)
    expect(paint(m, [laid, taken]).density.every(x => x === 0)).toBe(true)
  })

  it('is no mirror when its planes are no places', () => {
    const plain = paint(m, [stroke('density', dab, 1, 4)]).density
    for (const mirror of [[null, null, null], [NaN, null, null], [Infinity, null, null]] as Mirror[]) {
      expect(sameBits(paint(m, [stroke('density', dab, 1, 4, mirror)]).density, plain)).toBe(true)
    }
    const odd = { ...stroke('density', dab, 1, 4), mirror: 'x' as unknown as Mirror }
    expect(sameBits(paint(m, [odd]).density, plain)).toBe(true)
  })

  it('mirrors a plane that is not through the origin', () => {
    const at = 0.3 * R, image = [2 * at - dab[0], dab[1], dab[2]]
    const one = paint(m, [stroke('density', dab, 1, 3, [at, null, null])])
    const apart = paint(m, [stroke('density', dab, 1, 3), stroke('density', image, 1, 3)])
    expect(sameBits(one.density, apart.density)).toBe(true)
  })

  it('lays a direction on the other side as the mirror image of the direction', () => {
    const c = model(cube(16))
    // On the top face, on the side x > 0, a stroke that runs at 30 degrees to the x axis.
    const top = Math.max(...Array.from(c.field.positions).filter((_, i) => i % 3 === 1))
    const from = [0.3 * top, top, -0.2 * top], angle = Math.PI / 6
    const to = [from[0] + 0.4 * top * Math.cos(angle), top, from[2] + 0.4 * top * Math.sin(angle)]
    const fields = paint(c, [stroke('direction', [...from, ...to], 1, 6, [0, null, null])])
    const shown = showPaint(c.field, fields, 'direction')
    let compared = 0
    for (let v = 0; v < c.field.vertexCount; v++) {
      const p = c.field.positions.subarray(v * 3, v * 3 + 3)
      if (!(shown.values[v] > 0.3) || !(p[0] > 0.1 * top) || Math.abs(p[1] - top) > 1e-9) continue
      const other = vertexAt(c.field, -p[0], p[1], p[2], c.D)
      if (other < 0) continue
      expect(shown.values[other]).toBeCloseTo(shown.values[v], 5)
      // The direction there, mirrored back, is the direction here: up to quarter turns.
      const d = shown.directions.subarray(v * 3, v * 3 + 3), e = shown.directions.subarray(other * 3, other * 3 + 3)
      const cos = Math.abs(d[0] * -e[0] + d[1] * e[1] + d[2] * e[2])
      const degrees = (Math.acos(Math.min(1, cos)) * 180) / Math.PI
      expect(Math.min(degrees, 90 - degrees)).toBeLessThan(0.1)
      // And it is the direction that was drawn: 30 degrees off the x axis.
      const drawn = (Math.acos(Math.min(1, Math.abs(d[0]))) * 180) / Math.PI
      expect(Math.min(Math.abs(drawn - 30), Math.abs(drawn - 60))).toBeLessThan(0.1)
      compared++
    }
    expect(compared).toBeGreaterThan(5)
  })

  it('is told apart from the same stroke without them by a session that keeps its paint', async () => {
    const session = createSession()
    await session.loadSource(torus(32))
    const plain = stroke('density', dab, 1, 4)
    const before = painted(session.paint('density', { strokes: [plain] })!.values)
    const after = painted(session.paint('density', { strokes: [{ ...plain, mirror: [0, null, null] }] })!.values)
    expect(after).toBeGreaterThan(before * 1.9)
    expect(painted(session.paint('density', { strokes: [plain] })!.values)).toBe(before)
  })
})

describe('a brush narrower than the triangles it stands on', () => {
  const m = model(plate(8))
  const { field, D } = m
  // A triangle of F in the middle of the plate, with edges of about 1% of D.
  const hit = new SurfaceHit()
  field.closest(0.013 * D, 0.021 * D, 10, hit)
  const t = hit.triangle * 3, corners = [field.indices[t], field.indices[t + 1], field.indices[t + 2]]
  const at = (v: number): number[] => Array.from(field.positions.subarray(v * 3, v * 3 + 3))
  const middle = [0, 1, 2].map(k => (at(corners[0])[k] + at(corners[1])[k] + at(corners[2])[k]) / 3)
  const edge = Math.hypot(...at(corners[0]).map((x, k) => x - at(corners[1])[k]))

  it('stands on triangles that are wider than it is', () => {
    expect(edge / D).toBeGreaterThan(0.004)
  })

  it('gives each corner its share of a dab between them', () => {
    const density = paint(m, [stroke('density', middle, 1, 0.1)]).density
    for (const v of corners) expect(density[v]).toBeCloseTo(1 / 3, 5)
    expect(painted(density)).toBe(3)
    expect(shownAt(field, density, middle[0], middle[1], middle[2])).toBeCloseTo(1 / 3, 5)
  })

  it('gives a vertex all of a dab that is on it, and no other vertex any', () => {
    const density = paint(m, [stroke('density', at(corners[0]), 0.8, 0.1)]).density
    expect(density[corners[0]]).toBeCloseTo(0.8, 6)
    expect(painted(density)).toBe(1)
  })

  it('paints every triangle that a long stroke runs over, however far apart its points are', () => {
    const from = at(corners[0]).map((x, k) => x - (k === 0 ? 0.07 * D : k === 1 ? 0.03 * D : 0))
    const to = at(corners[0]).map((x, k) => x + (k === 0 ? 0.08 * D : k === 1 ? 0.05 * D : 0))
    const density = paint(m, [stroke('density', [...from, ...to], 1, 0.1)]).density
    let least = Infinity
    for (let i = 0; i <= 200; i++) {
      const p = from.map((x, k) => x + (i / 200) * (to[k] - x))
      least = Math.min(least, shownAt(field, density, p[0], p[1], p[2]))
    }
    expect(least).toBeGreaterThan(0.3)
    // And nothing further from the line than a triangle is wide.
    for (let v = 0; v < field.vertexCount; v++) {
      if (density[v] === 0) continue
      const p = at(v), ab = to.map((x, k) => x - from[k]), ap = p.map((x, k) => x - from[k])
      const along = Math.min(1, Math.max(0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)))
      expect(Math.hypot(...ap.map((x, k) => x - along * ab[k]))).toBeLessThan(1.5 * edge)
    }
  })

  it('takes away again what it laid, to the last bit', () => {
    const line = [...middle, ...at(corners[1]).map((x, k) => x + (k === 0 ? 0.05 * D : 0))]
    const fields = paint(m, [stroke('magnetism', line, 0.5, 0.15), stroke('magnetism', line, -0.5, 0.15)])
    expect(fields.magnetism.every(x => x === 0)).toBe(true)
  })

  it('lays a direction too', () => {
    const line = [...middle, ...middle.map((x, k) => x + (k === 0 ? 0.04 * D : 0))]
    const shown = showPaint(field, paint(m, [stroke('direction', line, 1, 0.1)]), 'direction')
    for (const v of corners) {
      expect(shown.values[v]).toBeGreaterThan(0.2)
      const d = shown.directions.subarray(v * 3, v * 3 + 3)
      expect(Math.max(Math.abs(d[0]), Math.abs(d[1]))).toBeGreaterThan(0.9999)
    }
  })

  it('is as wide as it says where the triangles are small: a wide brush is as it always was', () => {
    // Twice the longest edge of F and more: every vertex on the brush's side of the plate has exactly what its
    // distance gives it. The plate is thinner than the brush is wide; its other side is not painted through.
    const radius = 3, r = (radius * D) / 100
    const density = paint(m, [stroke('density', middle, 1, radius)]).density
    let compared = 0
    for (let v = 0; v < field.vertexCount; v++) {
      const d = Math.hypot(...at(v).map((x, k) => x - middle[k])), fall = 1 - (d * d) / (r * r)
      const sameSide = field.vertexNormals[v * 3 + 2] * hit.nz > 0.5
      if (!sameSide && Math.abs(field.vertexNormals[v * 3 + 2]) > 0.5) expect(density[v]).toBe(0)
      if (!sameSide) continue
      expect(density[v]).toBe(d < r ? Math.fround(fall * fall) : 0)
      if (d < r) compared++
    }
    expect(compared).toBeGreaterThan(20)
  })
})
