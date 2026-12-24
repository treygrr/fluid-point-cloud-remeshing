// Strokes to paint, and what the page shows of it (docs/DESIGN.md, section 2.5, and section 5, item 19).
//
// Paint lives on the vertices of F. Most of these tests use samples that are fine all over, so they say the same
// whether F is the model cut to short edges or still the model as it is. Item 19 is about a long face without
// vertices of the model: it looks at F first, and its name says which of the two it met.
import { describe, expect, it } from 'vitest'
import { createSession } from '../../../src/engine/pipeline'
import { fieldOf, newCache } from '../../../src/engine/remesh/context'
import { K, type FieldSurface, type PaintFields } from '../../../src/engine/remesh/contract'
import { paintStrokes, showPaint } from '../../../src/engine/remesh/paint'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { blob, blobSmall, plate, torus, tube, TUBE } from '../../../src/engine/testmeshes'
import type { PaintKind, SourceInput, Stroke } from '../../../src/engine/types'

interface Model { source: PreparedSource; field: FieldSurface; D: number }

function model(input: SourceInput): Model {
  const source = prepareSource(input)
  return { source, field: fieldOf(source, newCache()), D: source.diagonal }
}

let strokeId = 0
function stroke(kind: PaintKind, points: number[], amount = 1, radius = 4): Stroke {
  return { id: `s${strokeId++}`, kind, points, radius, amount }
}

const paint = (m: Model, strokes: Stroke[], from: PaintFields | null = null): PaintFields =>
  paintStrokes(m.source, m.field, strokes, from)

/** The longest edge of F, as a share of the diagonal. */
function longestEdge(m: Model): number {
  let longest = 0
  for (let i = 0; i < m.field.adj.length; i++) longest = Math.max(longest, m.field.adjLength[i])
  return longest / m.D
}

/** Distance from vertex v of F to the line through the points of a stroke. */
function toLine(field: FieldSurface, v: number, points: number[]): number {
  const p = field.positions.subarray(v * 3, v * 3 + 3)
  if (points.length === 3) return Math.hypot(p[0] - points[0], p[1] - points[1], p[2] - points[2])
  let best = Infinity
  for (let s = 0; s + 5 < points.length; s += 3) {
    const a = points.slice(s, s + 3), b = [points[s + 3] - a[0], points[s + 4] - a[1], points[s + 5] - a[2]]
    const t = Math.min(1, Math.max(0,
      ((p[0] - a[0]) * b[0] + (p[1] - a[1]) * b[1] + (p[2] - a[2]) * b[2]) / (b[0] * b[0] + b[1] * b[1] + b[2] * b[2])))
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * b[0], p[1] - a[1] - t * b[1], p[2] - a[2] - t * b[2]))
  }
  return best
}

const sameBits = (a: Float32Array, b: Float32Array): boolean =>
  a.length === b.length && a.every((x, i) => Object.is(x, b[i]))

/** An angle between two directions that have no forward and may be a quarter turn apart: 0 to 45 degrees. */
function quarterAngle(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const cos = Math.abs(ax * bx + ay * by + az * bz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz))
  const degrees = (Math.acos(Math.min(1, cos)) * 180) / Math.PI
  return degrees > 45 ? 90 - degrees : degrees
}

describe('strokes to paint, on the blob', () => {
  const m = model(blob()), { source, field, D } = m, r = 0.04 * D, hit = new SurfaceHit()
  /** The point of the blob seen from its middle in a direction. */
  const seen = (dx: number, dy: number, dz: number): number[] => {
    expect(source.raycast(0, 0, 0, dx, dy, dz, hit)).toBe(true)
    return [hit.x, hit.y, hit.z]
  }
  /** A line over the blob of `steps` segments: around it from one angle to another, rising or falling on the way. */
  const arc = (steps: number, from = 0.2, to = 1.0, lift = 0.4, liftTo = lift): number[] => {
    const points: number[] = []
    for (let k = 0; k <= steps; k++) {
      const t = from + ((to - from) * k) / steps
      points.push(...seen(Math.cos(t), Math.sin(t), lift + ((liftTo - lift) * k) / steps))
    }
    return points
  }
  const dab = seen(0.3, -0.5, 0.6)

  it('a dab paints a round spot of its own kind: all of the amount in the middle, nothing from the radius on', () => {
    for (const kind of ['density', 'magnetism'] as const) {
      for (const amount of [1, 0.5, -0.8]) {
        const fields = paint(m, [stroke(kind, dab, amount)]), values = fields[kind]
        let inside = 0, strongest = 0
        for (let v = 0; v < field.vertexCount; v++) {
          const d = toLine(field, v, dab)
          const expected = d < r ? amount * (1 - (d / r) ** 2) ** 2 : 0
          expect(Math.abs(values[v] - expected), `${kind} ${amount} at vertex ${v}`).toBeLessThan(1e-5)
          if (d >= r) expect(values[v]).toBe(0)
          else inside++
          strongest = Math.max(strongest, Math.abs(values[v]))
        }
        expect(inside).toBeGreaterThan(30)
        expect(strongest).toBeGreaterThan(0.9 * Math.abs(amount))
        // The other two kinds are left alone.
        const others = kind === 'density' ? fields.magnetism : fields.density
        expect(others.every(x => x === 0)).toBe(true)
        expect(fields.direction.every(x => x === 0)).toBe(true)
      }
    }
  })

  it('a brush is never narrower than K.BRUSH_MIN, and an amount never more than all', () => {
    const narrow = paint(m, [stroke('density', dab, 1, 0.01)]), least = paint(m, [stroke('density', dab, 1, K.BRUSH_MIN)])
    expect(sameBits(narrow.density, least.density)).toBe(true)
    expect(sameBits(paint(m, [stroke('density', dab, 1, 0)]).density, least.density)).toBe(true)
    expect(narrow.density.some(x => x > 0.5)).toBe(true)
    const much = paint(m, [stroke('density', dab, 7)]), all = paint(m, [stroke('density', dab, 1)])
    expect(sameBits(much.density, all.density)).toBe(true)
    // A stroke that says nothing paints nothing, and is kept in the list all the same.
    const idle = [stroke('density', dab, 0), stroke('density', [], 1), stroke('magnetism', dab, NaN),
      stroke('density', dab, 1, NaN), stroke('density', [NaN, 0, 0], 1)]
    const none = paint(m, idle)
    expect(none.density.every(x => x === 0) && none.magnetism.every(x => x === 0)).toBe(true)
    expect(none.strokes).toEqual(idle)
  })

  it('adds and takes away, kept between -1 and 1 after every stroke: the brush that takes away always works', () => {
    for (const kind of ['density', 'magnetism'] as const) {
      const full = stroke(kind, dab, 1), away = stroke(kind, dab, -1)
      const once = paint(m, [full])[kind], five = paint(m, [full, full, full, full, full])[kind]
      const taken = paint(m, [full, full, full, full, full, away])[kind]
      let reached = 0
      for (let v = 0; v < field.vertexCount; v++) {
        if (once[v] === 0) { expect(five[v]).toBe(0); continue }
        reached++
        expect(five[v]).toBeGreaterThanOrEqual(once[v])
        expect(five[v]).toBeLessThanOrEqual(1)
        // One stroke of -1 takes its whole step from what five strokes of +1 left: they left 1 at the most, not 5.
        expect(taken[v]).toBeCloseTo(Math.max(-1, five[v] - once[v]), 6)
        if (once[v] > 0.5) expect(taken[v]).toBeLessThan(0.5)
      }
      expect(reached).toBeGreaterThan(30)
      // And the other way round.
      const low = paint(m, [away, away, away, away, away, full])[kind]
      for (let v = 0; v < field.vertexCount; v++) if (once[v] > 0.5) expect(low[v]).toBeGreaterThan(-0.5)
    }
  })

  it('an eraser brings paint back to nothing and never past it, and leaves the paint of the other side alone', () => {
    const m = model(torus()), at = Array.from(m.field.positions.subarray(0, 3)), erase = true
    for (const side of [1, -1]) {
      const laid = stroke('density', at, 0.5 * side, 6), once = paint(m, [laid]).density
      expect(once.some(x => x !== 0)).toBe(true)
      const half = paint(m, [laid, { ...stroke('density', at, -0.25 * side, 6), erase }]).density
      expect(Math.max(...half.map(Math.abs))).toBeCloseTo(0.25, 5)
      // Harder than what lies there, and over bare surface around it: nothing is left, and nothing of the other side.
      expect(paint(m, [laid, { ...stroke('density', at, -side, 9), erase }]).density.every(x => x === 0)).toBe(true)
      expect(paint(m, [laid, { ...stroke('density', at, side, 9), erase }]).density).toEqual(once)
    }
  })

  it('a stroke and then the same stroke with the opposite amount leave nothing, to the last bit', () => {
    const line = arc(24)
    for (const kind of ['density', 'magnetism'] as const) {
      for (const amount of [1, 0.37]) {
        for (const points of [dab, line]) {
          const one = paint(m, [stroke(kind, points, amount)])[kind]
          expect(one.some(x => x !== 0)).toBe(true)
          const both = paint(m, [stroke(kind, points, amount), stroke(kind, points, -amount)])[kind]
          expect(both.every(x => Object.is(x, 0)), `${kind} ${amount}`).toBe(true)
          const reversed = paint(m, [stroke(kind, points, -amount), stroke(kind, points, amount)])[kind]
          expect(reversed.every(x => Object.is(x, 0)), `${kind} ${-amount}`).toBe(true)
        }
      }
    }
  })

  it('a stroke counts once per vertex however slowly it is drawn', () => {
    // The same line with ten times the points, the new ones on the old segments: nothing changes but rounding.
    const coarse = arc(24), split: number[] = []
    for (let s = 0; s + 5 < coarse.length; s += 3) {
      for (let k = 0; k < 10; k++) {
        for (let c = 0; c < 3; c++) split.push(coarse[s + c] + ((coarse[s + 3 + c] - coarse[s + c]) * k) / 10)
      }
    }
    split.push(...coarse.slice(-3))
    // The same line drawn slowly over the surface: ten times the points, each on the blob.
    const slow = arc(240)
    expect(slow.length).toBe(241 * 3)
    for (const kind of ['density', 'magnetism'] as const) {
      const amount = 0.6
      const fast = paint(m, [stroke(kind, coarse, amount)])[kind]
      const cut = paint(m, [stroke(kind, split, amount)])[kind], drawn = paint(m, [stroke(kind, slow, amount)])[kind]
      let total = 0, totalDrawn = 0, worstCut = 0, worstDrawn = 0, reached = 0
      for (let v = 0; v < field.vertexCount; v++) {
        // Once: no vertex has more than one stroke gives.
        expect(drawn[v]).toBeLessThanOrEqual(Math.fround(amount))
        worstCut = Math.max(worstCut, Math.abs(cut[v] - fast[v]))
        worstDrawn = Math.max(worstDrawn, Math.abs(drawn[v] - fast[v]))
        total += fast[v]; totalDrawn += drawn[v]
        if (fast[v] !== 0) reached++
      }
      expect(reached).toBeGreaterThan(300)
      expect(worstCut).toBeLessThan(1e-5)
      expect(worstDrawn).toBeLessThan(0.01 * amount)             // within 1%
      expect(Math.abs(totalDrawn / total - 1)).toBeLessThan(0.01)
    }
    // A direction stroke too: how firmly it is painted does not grow with the points.
    const fast = showPaint(field, paint(m, [stroke('direction', coarse, 0.6)]), 'direction')
    const drawn = showPaint(field, paint(m, [stroke('direction', slow, 0.6)]), 'direction')
    for (let v = 0; v < field.vertexCount; v++) {
      expect(drawn.values[v]).toBeLessThanOrEqual(0.6 + 1e-6)
      expect(Math.abs(drawn.values[v] - fast.values[v])).toBeLessThan(0.01)
    }
  })

  it('extending a list by one stroke gives the bits of painting the whole list, and leaves the earlier fields untouched', () => {
    const list = [
      stroke('density', arc(20), 0.8), stroke('magnetism', dab, 1), stroke('direction', arc(20, 0.3, 0.9, 0.5), 1),
      stroke('density', arc(20, 0.1, 0.7, 0.45), -0.6), stroke('direction', arc(12, 0.5, 1.2, 0.3), 0.7),
      stroke('direction', arc(8, 0.4, 0.8, 0.5), -0.5), stroke('magnetism', arc(20), -1),
    ]
    let held = paint(m, list.slice(0, 1))
    for (let count = 2; count <= list.length; count++) {
      const before = structuredClone(held)
      const extended = paint(m, list.slice(0, count), held), whole = paint(m, list.slice(0, count))
      for (const kind of ['density', 'magnetism', 'direction'] as const) {
        expect(sameBits(extended[kind], whole[kind]), `${kind} after ${count} strokes`).toBe(true)
        expect(extended[kind]).not.toBe(held[kind])
        expect(extended[kind].buffer).not.toBe(held[kind].buffer)
      }
      expect(extended.strokes).toEqual(list.slice(0, count))
      // What was handed out before is as it was.
      expect(held).toEqual(before)
      for (const kind of ['density', 'magnetism', 'direction'] as const) expect(sameBits(held[kind], before[kind])).toBe(true)
      held = extended
    }
    // Every kind was painted by then.
    expect(held.density.some(x => x !== 0) && held.magnetism.some(x => x !== 0) && held.direction.some(x => x !== 0)).toBe(true)
    // Fields of a longer list are no start for a shorter one: it is painted from nothing.
    const short = paint(m, list.slice(0, 2), held), fresh = paint(m, list.slice(0, 2))
    for (const kind of ['density', 'magnetism', 'direction'] as const) expect(sameBits(short[kind], fresh[kind])).toBe(true)
    expect(short.strokes).toEqual(list.slice(0, 2))
  })

  it('keeps copies of the strokes: changing a stroke afterwards does not change what is kept', () => {
    const mine = stroke('density', dab.slice(), 1), fields = paint(m, [mine])
    expect(fields.strokes).toEqual([mine])
    expect(fields.strokes[0]).not.toBe(mine)
    mine.points[0] += 1
    mine.amount = -1
    expect(fields.strokes[0].points).toEqual(dab)
    expect(fields.strokes[0].amount).toBe(1)
    // A list that goes on from them keeps the same copies.
    const more = paint(m, [fields.strokes[0], stroke('magnetism', dab)], fields)
    expect(more.strokes[0]).toBe(fields.strokes[0])
    expect(more.strokes).toHaveLength(2)
  })

  it('gives the same bits every time', () => {
    const list = [stroke('density', arc(30), 0.8), stroke('direction', arc(30), 1), stroke('magnetism', dab, -0.4)]
    const first = paint(m, list), second = paint(m, structuredClone(list))
    for (const kind of ['density', 'magnetism', 'direction'] as const) expect(sameBits(first[kind], second[kind])).toBe(true)
  })

  it('a direction stroke lays its direction up to quarter turns, drawn back over itself says it again, and a dab says nothing', () => {
    const line = arc(30), back: number[] = []
    for (let k = line.length - 3; k >= 0; k -= 3) back.push(line[k], line[k + 1], line[k + 2])
    const forth = showPaint(field, paint(m, [stroke('direction', line)]), 'direction')
    const both = showPaint(field, paint(m, [stroke('direction', line), stroke('direction', back)]), 'direction')
    let under = 0, worst = 0
    for (let v = 0; v < field.vertexCount; v++) {
      const d = toLine(field, v, line)
      expect(forth.values[v]).toBeGreaterThanOrEqual(0)
      expect(forth.values[v]).toBeLessThanOrEqual(1)
      if (d >= r) { expect(forth.values[v]).toBe(0); continue }
      // There and back is firmer, not weaker: the two do not cancel.
      expect(both.values[v]).toBeGreaterThanOrEqual(forth.values[v] - 1e-6)
      expect(forth.values[v]).toBeCloseTo((1 - (d / r) ** 2) ** 2, 4)
      const o = v * 3, n = field.vertexNormals
      expect(Math.hypot(forth.directions[o], forth.directions[o + 1], forth.directions[o + 2])).toBeCloseTo(1, 5)
      expect(Math.abs(forth.directions[o] * n[o] + forth.directions[o + 1] * n[o + 1] + forth.directions[o + 2] * n[o + 2]))
        .toBeLessThan(1e-5)
      if (d > 0.5 * r) continue
      under++
      // The nearest segment of the line, and the direction shown, both ways of drawing it.
      let nearest = 0, least = Infinity
      for (let s = 0; s + 5 < line.length; s += 3) {
        const one = toLine(field, v, line.slice(s, s + 6))
        if (one < least) { least = one; nearest = s }
      }
      // That segment as the vertex sees it: put into its own tangent plane.
      const along = [line[nearest + 3] - line[nearest], line[nearest + 4] - line[nearest + 1], line[nearest + 5] - line[nearest + 2]]
      const lean = along[0] * n[o] + along[1] * n[o + 1] + along[2] * n[o + 2]
      for (const shown of [forth, both]) {
        worst = Math.max(worst, quarterAngle(shown.directions[o], shown.directions[o + 1], shown.directions[o + 2],
          along[0] - lean * n[o], along[1] - lean * n[o + 1], along[2] - lean * n[o + 2]))
      }
    }
    expect(under).toBeGreaterThan(200)
    // Where two segments meet, the way back may take the other one: they differ by 1.5 degrees.
    expect(worst).toBeLessThan(1)

    const dabbed = paint(m, [stroke('direction', dab)])
    expect(dabbed.direction.every(x => x === 0)).toBe(true)
  })

  it('a direction stroke with an amount below 0 erases painted direction, whichever way it runs', () => {
    const line = arc(30), across = arc(30, 0.3, 0.9, 0.2, 0.6)
    const laid = showPaint(field, paint(m, [stroke('direction', line)]), 'direction')
    const erased = showPaint(field, paint(m, [stroke('direction', line), stroke('direction', across, -1)]), 'direction')
    let lower = 0
    for (let v = 0; v < field.vertexCount; v++) {
      const d = toLine(field, v, across)
      // It takes what the same stroke would lay, down to nothing.
      const expected = d < r ? Math.max(0, laid.values[v] - (1 - (d / r) ** 2) ** 2) : laid.values[v]
      expect(erased.values[v]).toBeCloseTo(expected, 4)
      if (erased.values[v] < laid.values[v] - 0.1) {
        lower++
        // What is left points where it did.
        if (erased.values[v] > 0.01) {
          const o = v * 3, a = laid.directions, b = erased.directions
          expect(quarterAngle(a[o], a[o + 1], a[o + 2], b[o], b[o + 1], b[o + 2])).toBeLessThan(0.1)
        }
      }
    }
    expect(lower).toBeGreaterThan(100)
    // Where nothing is painted there is nothing to erase.
    expect(paint(m, [stroke('direction', line, -1)]).direction.every(x => x === 0)).toBe(true)
  })

  it('the same direction stroke with the opposite amount takes all of it away again', () => {
    for (const amount of [1, 0.5, 0.05]) {
      const line = arc(30)
      const laid = paint(m, [stroke('direction', line, amount)])
      expect(laid.direction.some(x => x !== 0)).toBe(true)
      const gone = paint(m, [stroke('direction', line, amount), stroke('direction', line, -amount)])
      expect(gone.direction.every(x => x === 0)).toBe(true)
      // Half of the amount leaves the direction half as firm everywhere.
      const half = showPaint(field, paint(m, [stroke('direction', line, amount), stroke('direction', line, -amount / 2)]), 'direction')
      const full = showPaint(field, laid, 'direction')
      for (let v = 0; v < field.vertexCount; v++) expect(half.values[v]).toBeCloseTo(full.values[v] / 2, 5)
    }
  })

  it('shows copies: what the page is given is not the memory of the fields', () => {
    const fields = paint(m, [stroke('density', dab, 0.7), stroke('magnetism', dab, -0.3), stroke('direction', arc(10))])
    for (const kind of ['density', 'magnetism'] as const) {
      const shown = showPaint(field, fields, kind)
      expect(shown.kind).toBe(kind)
      expect(sameBits(shown.values, fields[kind])).toBe(true)
      expect(shown.values.buffer).not.toBe(fields[kind].buffer)
      expect(shown.directions).toHaveLength(0)
    }
    const shown = showPaint(field, fields, 'direction')
    expect(shown.kind).toBe('direction')
    expect(shown.values).toHaveLength(field.vertexCount)
    expect(shown.directions).toHaveLength(field.vertexCount * 3)
  })
})

describe('strokes to paint, where the model is thin or the line leaves it', () => {
  it('paints the same on the model 1,024 times as large, bit for bit', () => {
    const input = blobSmall(), small = model(input)
    const big = model({ ...input, positions: input.positions.map(x => x * 1024) })
    expect(big.D).toBe(small.D * 1024)
    if (big.field.vertexCount !== small.field.vertexCount) return             // F itself is another's to keep equal
    const p = small.source.positions, points = [...p.subarray(0, 3), ...p.subarray(30, 33), ...p.subarray(60, 63)]
    const strokes = (scale: number): Stroke[] => (['density', 'magnetism', 'direction'] as const).map(kind =>
      ({ id: kind, kind, points: points.map(x => x * scale), radius: 9, amount: 0.7 }))
    const a = paint(small, strokes(1)), b = paint(big, strokes(1024))
    for (const kind of ['density', 'magnetism', 'direction'] as const) {
      expect(a[kind].some(x => x !== 0), kind).toBe(true)
      expect(sameBits(a[kind], b[kind]), kind).toBe(true)
    }
  })

  it('nothing is painted through a thin wall', () => {
    // The plate is 0.04 thick and the brush reaches 0.11: a dab on its top lies within reach of its bottom.
    const m = model(plate()), { field, D } = m, r = 0.04 * D, at = [0.31, 0.17, 0.02]
    for (const kind of ['density', 'magnetism', 'direction'] as const) {
      const points = kind === 'direction' ? [...at, at[0] + 0.2, at[1] + 0.1, at[2]] : at
      const shown = showPaint(field, paint(m, [stroke(kind, points)]), kind)
      let top = 0, bottomInReach = 0
      for (let v = 0; v < field.vertexCount; v++) {
        const z = field.positions[v * 3 + 2], d = toLine(field, v, points)
        if (z < 0) {
          expect(shown.values[v], `${kind} at vertex ${v} on the other side`).toBe(0)
          if (d < r && z < -0.019) bottomInReach++
        } else if (z > 0.019 && d < 0.5 * r) {
          expect(shown.values[v]).toBeGreaterThan(0.5)
          top++
        }
      }
      expect(top).toBeGreaterThan(5)
      expect(bottomInReach).toBeGreaterThan(5)
    }
  })

  it('a long segment through air is skipped, one along the surface is not', () => {
    // Across the hole of the torus: from its outer rim to the far outer rim.
    const ring = model(torus()), r = 0.04 * ring.D, near = [1.4, 0, 0], far = [-1.4, 0, 0]
    expect(2.8).toBeGreaterThan(K.JUMP * r)
    expect(paint(ring, [stroke('density', [...near, ...far])]).density.every(x => x === 0)).toBe(true)
    // Its other segments are painted as they are.
    const on = [-1.4 * Math.cos(0.15), -1.4 * Math.sin(0.15), 0]
    const values = paint(ring, [stroke('density', [...near, ...far, ...on])]).density
    let atFar = 0
    for (let v = 0; v < ring.field.vertexCount; v++) {
      if (values[v] === 0) continue
      expect(ring.field.positions[v * 3]).toBeLessThan(0)
      expect(toLine(ring.field, v, [...far, ...on])).toBeLessThan(r)
      atFar++
    }
    expect(atFar).toBeGreaterThan(30)

    // Two points far apart on the flat top of the plate: the line between them lies on the surface.
    const flat = model(plate()), reach = 0.04 * flat.D, line = [-0.8, 0.1, 0.02, 0.8, 0.1, 0.02]
    expect(1.6).toBeGreaterThan(K.JUMP * reach)
    const painted = paint(flat, [stroke('magnetism', line)]).magnetism
    let middle = 0
    for (let v = 0; v < flat.field.vertexCount; v++) {
      const p = flat.field.positions.subarray(v * 3, v * 3 + 3)
      if (p[2] > 0.019 && Math.abs(p[0]) < 0.7 && Math.abs(p[1] - 0.1) < 0.3 * reach) {
        expect(painted[v]).toBeGreaterThan(0.8)
        middle++
      }
    }
    expect(middle).toBeGreaterThan(40)
  })

  it('a direction stroke that runs into the surface says nothing there', () => {
    // Straight down the side of the plate, from its top rim to its bottom rim. The side takes the direction; the top
    // and the bottom, which the line stands on, take none.
    const m = model(plate()), { field } = m, n = field.vertexNormals
    const shown = showPaint(field, paint(m, [stroke('direction', [1, 0.013, 0.02, 1, 0.013, -0.02], 1, 6)]), 'direction')
    let side = 0
    for (let v = 0; v < field.vertexCount; v++) {
      const p = field.positions.subarray(v * 3, v * 3 + 3), o = v * 3
      if (p[0] < 0.999) { expect(shown.values[v], `vertex ${v} on the top or the bottom`).toBe(0); continue }
      if (shown.values[v] === 0) continue
      side++
      // Down the side, as far as the vertex's own tangent plane lets it.
      const lean = n[o + 2]
      expect(quarterAngle(shown.directions[o], shown.directions[o + 1], shown.directions[o + 2],
        -lean * n[o], -lean * n[o + 1], 1 - lean * n[o + 2])).toBeLessThan(1e-2)
    }
    expect(side).toBeGreaterThan(4)
  })
})

// Item 19: paint is seen, also where the model has no vertices. The tube's long faces run 5 units without a vertex.
describe('item 19: paint in the middle of a long face of the tube', () => {
  const input = tube(), tubeModel = model(input), longest = longestEdge(tubeModel)
  // F cut to short edges has none much longer than K.FIELD_EDGE; the model as it is has edges of 5 units.
  const cut = longest <= 1.6 * K.FIELD_EDGE
  const state = cut
    ? `F is cut to short edges (longest ${(longest * 100).toFixed(2)}% of D)`
    : `F is still the model as it is (longest edge ${(longest * 100).toFixed(0)}% of D): only what holds without vertices there`
  const D = tubeModel.D, r = 0.04 * D
  /** A vertex of the inner wall: inside the tube, away from its two ends. */
  const onInnerWall = (p: ArrayLike<number>): boolean =>
    Math.max(Math.abs(p[0]), Math.abs(p[1])) < TUBE.inner + 1e-3 && Math.abs(p[2]) < TUBE.length / 2 - 1e-3

  async function shownBy(kind: PaintKind, points: number[]) {
    const session = createSession()
    await session.loadSource(input)
    const surface = session.paintSurface()!
    const values = session.paint(kind, { strokes: [stroke(kind, points)] })!
    expect(values.kind).toBe(kind)
    expect(values.values).toHaveLength(surface.positions.length / 3)
    // The surface the page draws is F.
    expect(sameBits(surface.positions, tubeModel.field.positions)).toBe(true)
    return { surface, values }
  }

  for (const kind of ['density', 'magnetism'] as const) {
    it(`a ${kind} dab of 4% of D is seen there, not beyond its radius, not on the inner wall; ${state}`, async () => {
      // The middle of the outer face at +x, between two rails of the model.
      const at = [TUBE.outer, 0.11, 0.3]
      expect(TUBE.outer - TUBE.inner).toBeLessThan(r)                  // the inner wall is within reach of the brush
      const { surface, values } = await shownBy(kind, at)
      let strong = 0, innerInReach = 0
      for (let v = 0; v < values.values.length; v++) {
        const p = surface.positions.subarray(v * 3, v * 3 + 3), d = Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2])
        if (values.values[v] > 0.5) strong++
        if (d >= r) expect(values.values[v], `vertex ${v}, ${(d / r).toFixed(2)} radii away`).toBe(0)
        if (onInnerWall(p)) {
          expect(values.values[v], `vertex ${v} on the inner wall`).toBe(0)
          if (d < r) innerInReach++
        }
      }
      if (!cut) return
      expect(strong).toBeGreaterThanOrEqual(20)
      // Vertices of the other side of the wall were in reach, and were left out.
      expect(innerInReach).toBeGreaterThan(100)
    })
  }

  it(`a direction stroke is seen there, and shows the way it was drawn; ${state}`, async () => {
    const line: number[] = []
    for (let k = 0; k <= 40; k++) line.push(TUBE.outer, 0.0137, -0.5 + k / 40)
    const { surface, values } = await shownBy('direction', line)
    let under = 0
    for (let v = 0; v < values.values.length; v++) {
      const p = surface.positions.subarray(v * 3, v * 3 + 3), d = toLine(tubeModel.field, v, line), o = v * 3
      if (d >= r) expect(values.values[v]).toBe(0)
      if (onInnerWall(p)) expect(values.values[v]).toBe(0)
      if (d > 0.4 * r) continue
      under++
      expect(values.values[v]).toBeGreaterThan(0.5)
      // Along the tube, or a quarter turn from it.
      expect(quarterAngle(values.directions[o], values.directions[o + 1], values.directions[o + 2], 0, 0, 1)).toBeLessThan(5)
    }
    if (cut) expect(under).toBeGreaterThanOrEqual(20)
  })

  it('a dab of any width leaves the wall behind it alone, and taken away again leaves nothing, to the last bit', () => {
    const at = [TUBE.outer, 0.11, 0.3], p = tubeModel.field.positions
    for (const radius of [4, 10, 25]) {
      for (const kind of ['density', 'magnetism'] as const) {
        const one = stroke(kind, at, 0.37, radius), values = paint(tubeModel, [one])[kind]
        let front = 0
        for (let v = 0; v < values.length; v++) {
          const x = p[v * 3]
          if (values[v] !== 0 && Math.abs(x - TUBE.outer) < 1e-3) front++
          // The inner wall behind the dab faces the other way; no width of brush reaches it.
          if (onInnerWall(p.subarray(v * 3, v * 3 + 3)) && Math.abs(x - TUBE.inner) < 1e-3) expect(values[v]).toBe(0)
        }
        expect(front).toBeGreaterThan(0)
        const both = paint(tubeModel, [one, stroke(kind, at, -0.37, radius)])[kind]
        expect(both.every(x => Object.is(x, 0)), `${kind}, radius ${radius}`).toBe(true)
      }
    }
  })
})
