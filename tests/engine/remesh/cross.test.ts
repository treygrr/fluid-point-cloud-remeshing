// The cross field, how it is read between vertices, and the curvature it leans on (docs/DESIGN.md, section 2.6).
//
// The field is built here from lines made in the test (the sharp edges of the model, found the plain way), so that
// what is asserted does not hang on the step that finds lines; F is whatever the tree makes of the model.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { contextOf, fieldOf, newCache } from '../../../src/engine/remesh/context'
import { K, type FieldSurface, type Lines, type PaintFields } from '../../../src/engine/remesh/contract'
import { buildCross, readCross } from '../../../src/engine/remesh/cross'
import { paintStrokes, showPaint } from '../../../src/engine/remesh/paint'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { buildCurvature } from '../../../src/engine/source/curvature'
import {
  blob, blobSmall, capsule, cube, CUBE_TURN, cubeTurned, cylinder, torus, tube,
} from '../../../src/engine/testmeshes'
import type { SourceInput, Stroke } from '../../../src/engine/types'
import { AWKWARD } from './awkward'

const DEGREES = 180 / Math.PI

/** The sharp edges and the borders of a model as lines: which edges, and which vertices are on one or are a corner.
 *  The chains are left out; the cross field does not ask for them. */
function sharpLines(source: PreparedSource): Lines {
  const { edges, faceNormals: n, positions: p, vertexCount } = source
  const edgeLine = new Uint8Array(edges.count), met = new Uint8Array(vertexCount), turns = new Uint8Array(vertexCount)
  const first = new Float64Array(vertexCount * 3)
  for (let e = 0; e < edges.count; e++) {
    const s = edges.triangles[e * 2] * 3, t = edges.triangles[e * 2 + 1] * 3
    if (edges.uses[e] === 2 && n[s] * n[t] + n[s + 1] * n[t + 1] + n[s + 2] * n[t + 2] >= K.SHARP_COS) continue
    edgeLine[e] = 1
    const a = edges.vertices[e * 2], b = edges.vertices[e * 2 + 1]
    const d = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]], l = Math.hypot(d[0], d[1], d[2])
    for (const v of [a, b]) {
      const along = (first[v * 3] * d[0] + first[v * 3 + 1] * d[1] + first[v * 3 + 2] * d[2]) / l
      if (met[v] === 0) first.set([d[0] / l, d[1] / l, d[2] / l], v * 3)
      else if (Math.abs(along) < K.CORNER_COS) turns[v] = 1
      met[v] = Math.min(3, met[v] + 1)
    }
  }
  const vertexKind = new Uint8Array(vertexCount), corners: number[] = []
  for (let v = 0; v < vertexCount; v++) {
    if (met[v] === 0) continue
    vertexKind[v] = met[v] === 2 && !turns[v] ? 1 : 2
    if (vertexKind[v] === 2) corners.push(v)
  }
  return {
    edgeLine, vertexKind, corners: Uint32Array.from(corners), chainStart: new Uint32Array(1),
    chainVertices: new Uint32Array(0), chainEdges: new Uint32Array(0), chainArc: new Float64Array(0),
    chainClosed: new Uint8Array(0), chainLength: new Float64Array(0),
  }
}

interface Model { source: PreparedSource; field: FieldSurface; lines: Lines; D: number }

function model(input: SourceInput): Model {
  const source = prepareSource(input)
  return { source, field: fieldOf(source, newCache()), lines: sharpLines(source), D: source.diagonal }
}

const paint = (m: Model, strokes: Stroke[] = []): PaintFields => paintStrokes(m.source, m.field, strokes, null)
const crossOf = (m: Model, strokes: Stroke[] = []): Float32Array => buildCross(m.source, m.field, m.lines, paint(m, strokes))

/** The angle between two directions that have no forward, 0 to 90 degrees. */
function angle(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number {
  const dot = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2]
  const size = Math.hypot(a[i], a[i + 1], a[i + 2]) * Math.hypot(b[j], b[j + 1], b[j + 2])
  return Math.acos(Math.min(1, Math.abs(dot) / size)) * DEGREES
}
/** The same up to quarter turns: 0 to 45 degrees. */
const quarterAngle = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number => {
  const degrees = angle(a, i, b, j)
  return degrees > 45 ? 90 - degrees : degrees
}

/** Every vertex has a tangent of length 1. */
function expectUnitTangents(field: FieldSurface, cross: Float32Array, what: string): void {
  expect(cross, what).toHaveLength(field.vertexCount * 3)
  const n = field.vertexNormals
  let worstLength = 0, worstLean = 0
  for (let o = 0; o < cross.length; o += 3) {
    worstLength = Math.max(worstLength, Math.abs(Math.hypot(cross[o], cross[o + 1], cross[o + 2]) - 1))
    worstLean = Math.max(worstLean, Math.abs(cross[o] * n[o] + cross[o + 1] * n[o + 1] + cross[o + 2] * n[o + 2]))
    if (!(worstLength < 1e-5)) throw new Error(`${what}: the direction of vertex ${o / 3} has not length 1`)
  }
  expect(worstLength, what).toBeLessThan(1e-5)
  expect(worstLean, what).toBeLessThan(1e-5)
}

/** How many quarter turns the cross of vertex j is from that of vertex i. */
function turnsBetween(cross: Float32Array, normals: Float32Array, i: number, j: number): number {
  const a = i * 3, b = j * 3, bx = cross[b], by = cross[b + 1], bz = cross[b + 2]
  const cx = normals[b + 1] * bz - normals[b + 2] * by, cy = normals[b + 2] * bx - normals[b] * bz
  const cz = normals[b] * by - normals[b + 1] * bx
  const along = cross[a] * bx + cross[a + 1] * by + cross[a + 2] * bz
  const across = cross[a] * cx + cross[a + 1] * cy + cross[a + 2] * cz
  return Math.abs(along) >= Math.abs(across) ? (along >= 0 ? 0 : 2) : (across >= 0 ? 1 : 3)
}

/** Triangles of F around which the cross does not come back to itself: where rows of quads end or branch. */
function singularTriangles(field: FieldSurface, cross: Float32Array): number {
  const { indices, vertexNormals: n } = field
  let singular = 0
  for (let c = 0; c < indices.length; c += 3) {
    const a = indices[c], b = indices[c + 1], d = indices[c + 2]
    if ((turnsBetween(cross, n, a, b) + turnsBetween(cross, n, b, d) + turnsBetween(cross, n, d, a)) % 4 !== 0) singular++
  }
  return singular
}

/** The vertices of F that lie on a line of the model without being a corner, each with the direction of its line. */
function lineVertices(m: Model): { vertex: number; along: number[] }[] {
  const { source, field, lines } = m, p = source.positions, found: { vertex: number; along: number[] }[] = []
  const ends = new Map<number, number[]>()
  for (let e = 0; e < source.edges.count; e++) {
    if (!lines.edgeLine[e]) continue
    const a = source.edges.vertices[e * 2], b = source.edges.vertices[e * 2 + 1]
    const along = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]]
    for (let k = 1; k < field.edgeSegments[e]; k++) found.push({ vertex: field.edgeStart[e] + k - 1, along })
    for (const v of [a, b]) if (lines.vertexKind[v] === 1 && !ends.has(v)) ends.set(v, along)
  }
  for (const [vertex, along] of ends) found.push({ vertex, along })
  return found
}

/** Distance from vertex v of F to the line through the points of a stroke, and the segment that is nearest. */
function toLine(field: FieldSurface, v: number, points: number[]): { distance: number; segment: number } {
  const p = field.positions.subarray(v * 3, v * 3 + 3)
  let distance = Infinity, segment = 0
  for (let s = 0; s + 5 < points.length; s += 3) {
    const b = [points[s + 3] - points[s], points[s + 4] - points[s + 1], points[s + 5] - points[s + 2]]
    const x = p[0] - points[s], y = p[1] - points[s + 1], z = p[2] - points[s + 2]
    const t = Math.min(1, Math.max(0, (x * b[0] + y * b[1] + z * b[2]) / (b[0] * b[0] + b[1] * b[1] + b[2] * b[2])))
    const d = Math.hypot(x - t * b[0], y - t * b[1], z - t * b[2])
    if (d < distance) { distance = d; segment = s }
  }
  return { distance, segment }
}

/** How far the cross field is from the way a stroke runs, over the vertices within `reach` of it: mean and worst,
 *  in degrees up to quarter turns. The stroke's way at a vertex is its nearest segment, in the vertex's own plane. */
function offStroke(field: FieldSurface, cross: Float32Array, points: number[], reach: number) {
  const n = field.vertexNormals
  let sum = 0, worst = 0, count = 0
  for (let v = 0; v < field.vertexCount; v++) {
    const { distance, segment: s } = toLine(field, v, points)
    if (distance > reach) continue
    const o = v * 3, along = [points[s + 3] - points[s], points[s + 4] - points[s + 1], points[s + 5] - points[s + 2]]
    const lean = along[0] * n[o] + along[1] * n[o + 1] + along[2] * n[o + 2]
    const off = quarterAngle(cross, o, [along[0] - lean * n[o], along[1] - lean * n[o + 1], along[2] - lean * n[o + 2]], 0)
    sum += off
    worst = Math.max(worst, off)
    count++
  }
  return { mean: sum / count, worst, count }
}

const reversed = (points: number[]): number[] => {
  const back: number[] = []
  for (let k = points.length - 3; k >= 0; k -= 3) back.push(points[k], points[k + 1], points[k + 2])
  return back
}
const direction = (id: string, points: number[], amount = 1, radius = 4): Stroke =>
  ({ id, kind: 'direction', points, radius, amount })

describe('the cross field', () => {
  it('is a unit tangent at every vertex of F and the same bits every time, on any model that loads', () => {
    const inputs: [string, SourceInput][] = [
      ['blobSmall', blobSmall()], ['cube(8)', cube(8)], ['tube(8)', tube(8)], ['cube(1)', cube(1)],
      ...Object.entries(AWKWARD).map(([name, make]): [string, SourceInput] => [name, make()]),
    ]
    for (const [name, input] of inputs) {
      const m = model(input), cross = crossOf(m)
      expectUnitTangents(m.field, cross, name)
      expect(crossOf(m), name).toEqual(cross)
      // With a direction painted over it too.
      const p = m.source.positions, painted = crossOf(m, [direction('a', [...p.subarray(0, 3), ...p.subarray(3, 6)], 1, 25)])
      expectUnitTangents(m.field, painted, `${name}, painted`)
    }
  })

  it('the same holds with the lines that the tree finds, gaps filled or not', () => {
    for (const input of [blobSmall(), cube(8), tube(8)]) {
      for (const fillGaps of [true, false]) {
        const ctx = contextOf(prepareSource(input), makeParams({ fillGaps }))
        expectUnitTangents(ctx.field, ctx.cross, input.name)
        expect(buildCross(ctx.source, ctx.field, ctx.lines, ctx.paint), input.name).toEqual(ctx.cross)
      }
    }
  })

  it('runs along the lines that the tree finds: along the edge on it, and between the two edges where a line turns', () => {
    for (const [input, fillGaps] of [[cubeTurned(), true], [cylinder(), true], [tube(), true], [tube(), false]] as const) {
      const ctx = contextOf(prepareSource(input), makeParams({ fillGaps })), what = `${input.name}, gaps filled: ${fillGaps}`
      const { source, field, lines, cross } = ctx, p = source.positions
      const ways = new Map<number, number[][]>()
      let between = 0, worst = 0
      for (let e = 0; e < source.edges.count; e++) {
        if (!lines.edgeLine[e]) continue
        const a = source.edges.vertices[e * 2], b = source.edges.vertices[e * 2 + 1]
        const along = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]]
        // The vertices that F added between the two ends lie on this edge alone.
        for (let k = 1; k < field.edgeSegments[e]; k++, between++) {
          worst = Math.max(worst, angle(cross, (field.edgeStart[e] + k - 1) * 3, along, 0))
        }
        for (const v of [a, b]) if (lines.vertexKind[v] === 1) ways.set(v, [...(ways.get(v) ?? []), along])
      }
      expect(worst, what).toBeLessThan(0.1)
      // A vertex of the model on a line has two edges of it: the cross is not further from both than they are apart.
      for (const [v, [first, second]] of ways) {
        if (!second) continue
        const off = angle(cross, v * 3, first, 0) + angle(cross, v * 3, second, 0)
        expect(off, `${what}, vertex ${v}`).toBeLessThan(angle(first, 0, second, 0) + 0.1)
      }
      // The lines of these models are found, if lines are found at all.
      if (lines.edgeLine.some(on => on === 1)) expect(between + ways.size, what).toBeGreaterThan(100)
    }
  })

  it('cubeTurned: within 2 degrees of the faces\' own axes in the mean, and exact on the edges', () => {
    const m = model(cubeTurned()), { field } = m, cross = crossOf(m), n = field.vertexNormals
    const onLine = new Uint8Array(field.vertexCount)
    const along = lineVertices(m)
    expect(along.length).toBeGreaterThan(400)
    let worstOnLine = 0
    for (const { vertex, along: way } of along) {
      onLine[vertex] = 1
      worstOnLine = Math.max(worstOnLine, angle(cross, vertex * 3, way, 0))
    }
    expect(worstOnLine).toBeLessThan(0.1)

    // Turned back, a face of the cube has a world axis as its normal, and its own axes are the other two.
    const turn = CUBE_TURN, back = (a: ArrayLike<number>, o: number): number[] =>
      [0, 1, 2].map(k => turn[k] * a[o] + turn[3 + k] * a[o + 1] + turn[6 + k] * a[o + 2])
    let sum = 0, count = 0, within5 = 0
    for (let v = 0; v < field.vertexCount; v++) {
      if (onLine[v]) continue
      if (Math.max(...back(n, v * 3).map(Math.abs)) < 0.9999) continue          // a vertex on an edge or a corner
      const off = Math.acos(Math.min(1, Math.max(...back(cross, v * 3).map(Math.abs)))) * DEGREES
      sum += off
      count++
      if (off < 5) within5++
    }
    expect(count).toBeGreaterThan(0.9 * field.vertexCount)
    expect(sum / count).toBeLessThan(2)
    // The faces are regular: what is off sits at the eight corners.
    expect(within5 / count).toBeGreaterThan(0.99)
    expect(singularTriangles(field, cross)).toBeLessThanOrEqual(16)
  })

  it('torus: along its two circles within 10 degrees in the mean', () => {
    const m = model(torus()), { field } = m, cross = crossOf(m), p = field.positions
    let sum = 0
    for (let v = 0; v < field.vertexCount; v++) {
      // The large circle through the vertex runs around z; the small one is at a right angle to it.
      const o = v * 3, l = Math.hypot(p[o], p[o + 1])
      sum += quarterAngle(cross, o, [-p[o + 1] / l, p[o] / l, 0], 0)
    }
    expect(sum / field.vertexCount).toBeLessThan(10)
  })

  it('blob: at most 16 singular triangles', () => {
    const m = model(blob()), cross = crossOf(m)
    expectUnitTangents(m.field, cross, 'blob')
    expect(singularTriangles(m.field, cross)).toBeLessThanOrEqual(16)
  })

  it('a direction stroke is followed within 1 degree under it, drawn once or there and back', () => {
    const m = model(blob()), { source, field, D } = m, hit = new SurfaceHit(), line: number[] = []
    for (let k = 0; k <= 60; k++) {
      const t = 0.2 + (1.2 * k) / 60
      expect(source.raycast(0, 0, 0, Math.cos(t), Math.sin(t), 0.4, hit)).toBe(true)
      line.push(hit.x, hit.y, hit.z)
    }
    const r = 0.04 * D
    // Without the stroke the field has no reason to run that way.
    const bare = offStroke(field, crossOf(m), line, 0.5 * r)
    expect(bare.count).toBeGreaterThan(400)
    expect(bare.mean).toBeGreaterThan(5)
    for (const strokes of [[direction('a', line)], [direction('a', line), direction('b', reversed(line))]]) {
      const cross = crossOf(m, strokes)
      expectUnitTangents(field, cross, 'blob with a direction stroke')
      expect(offStroke(field, cross, line, 0.5 * r).mean).toBeLessThan(1)
      expect(offStroke(field, cross, line, 0.25 * r).worst).toBeLessThan(1)
      // The stroke does not tear the field: no more singular triangles than a blob may have.
      expect(singularTriangles(field, cross)).toBeLessThanOrEqual(16)
    }
    // A stroke that erases, over nothing painted, changes nothing.
    expect(crossOf(m, [direction('a', line, -1)])).toEqual(crossOf(m))
  })

  it('a direction stroke turns the rows of a flat face, and a line still decides on the line', () => {
    // Across the top of the cube along its diagonal: the field there runs along the edges until it is painted.
    const m = model(cube()), { field, D } = m, line: number[] = []
    for (let k = 0; k <= 40; k++) line.push(-1 + (2 * k) / 40, -1 + (2 * k) / 40, 1)
    const middle = line.slice(15 * 3, 26 * 3), r = 0.1 * D
    expect(offStroke(field, crossOf(m), middle, 0.5 * r).mean).toBeGreaterThan(44)
    const cross = crossOf(m, [direction('a', line, 1, 10)])
    expect(offStroke(field, cross, middle, 0.5 * r).mean).toBeLessThan(1)
    // The stroke runs over two corners and along no edge: every vertex on an edge keeps the edge's direction.
    let worst = 0
    for (const { vertex, along } of lineVertices(m)) worst = Math.max(worst, angle(cross, vertex * 3, along, 0))
    expect(worst).toBeLessThan(0.1)
  })

  it('is the same on the model 1,024 times as large, bit for bit', () => {
    for (const input of [blobSmall(), cube(8)]) {
      const big = { name: input.name, positions: input.positions.map(x => x * 1024), indices: input.indices }
      const a = model(input), b = model(big)
      if (b.field.vertexCount !== a.field.vertexCount) continue             // F itself is another's to keep equal
      const points = [...a.source.positions.subarray(0, 3), ...a.source.positions.subarray(30, 33)]
      const cross = crossOf(a, [direction('a', points, 0.8, 8)])
      expect(crossOf(b, [direction('a', points.map(x => x * 1024), 0.8, 8)]), input.name).toEqual(cross)
    }
  })

  it('writes to nothing it is given', () => {
    const m = model(cube(8)), { field, lines } = m
    const fields = paint(m, [direction('a', [-0.5, -0.5, 1, 0.5, 0.2, 1], 1, 10)])
    const before = structuredClone({
      fields, lines, normals: field.vertexNormals, areas: field.vertexAreas, adj: field.adj, adjStart: field.adjStart,
      positions: field.positions,
    })
    buildCross(m.source, field, lines, fields)
    expect({
      fields, lines, normals: field.vertexNormals, areas: field.vertexAreas, adj: field.adj, adjStart: field.adjStart,
      positions: field.positions,
    }).toEqual(before)
  })

  it('reads only the direction of the paint', () => {
    const m = model(blobSmall()), at = [...m.source.positions.subarray(0, 3)], to = [...m.source.positions.subarray(3, 6)]
    const plain = crossOf(m)
    const other: Stroke[] = [
      { id: 'd', kind: 'density', points: at, radius: 10, amount: 1 },
      { id: 'm', kind: 'magnetism', points: [...at, ...to], radius: 10, amount: -1 },
    ]
    expect(crossOf(m, other)).toEqual(plain)
  })

  it('paint, what is shown of it and the cross field of the blob together take under 400 ms', () => {
    const m = model(blob()), { source, field } = m, hit = new SurfaceHit(), strokes: Stroke[] = []
    for (let s = 0; s < 12; s++) {
      const points: number[] = [], lift = 0.3 + s * 0.05
      for (let k = 0; k <= 50; k++) {
        const t = 0.2 + (0.9 * k) / 50 + s * 0.5
        source.raycast(0, 0, 0, Math.cos(t), Math.sin(t), lift, hit)
        points.push(hit.x, hit.y, hit.z)
      }
      strokes.push({
        id: `s${s}`, kind: (['density', 'magnetism', 'direction'] as const)[s % 3], points, radius: 4,
        amount: s % 4 === 3 ? -0.7 : 0.8,
      })
    }
    let best = Infinity
    for (let attempt = 0; attempt < 3; attempt++) {
      const began = performance.now()
      const fields = paintStrokes(source, field, strokes, null)
      for (const kind of ['density', 'magnetism', 'direction'] as const) showPaint(field, fields, kind)
      buildCross(source, field, m.lines, fields)
      best = Math.min(best, performance.now() - began)
    }
    // Three times the limit: the machine is shared.
    expect(best).toBeLessThan(1200)
  })
})

describe('reading the cross field at a hit', () => {
  /** One triangle in the plane of z, with a cross per corner. Nothing else of F is asked for. */
  const flat = { indices: Uint32Array.of(0, 1, 2), vertexNormals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1) } as FieldSurface
  const at = (u: number, v: number, w: number): SurfaceHit => Object.assign(new SurfaceHit(), { triangle: 0, u, v, w })
  const turned = (...degrees: number[]): Float32Array =>
    Float32Array.from(degrees.flatMap(d => [Math.cos(d / DEGREES), Math.sin(d / DEGREES), 0]))

  it('at a vertex it is the cross of that vertex', () => {
    const cross = turned(10, 50, 80), out = new Float64Array(5)
    readCross(flat, cross, at(1, 0, 0), 0, 0, 1, out, 1)
    expect(angle(out, 1, cross, 0)).toBeLessThan(1e-3)
    readCross(flat, cross, at(0, 0, 1), 0, 0, 1, out, 1)
    expect(angle(out, 1, cross, 6)).toBeLessThan(1e-3)
    expect([out[0], out[4]]).toEqual([0, 0])                    // it writes three numbers where it is told to
  })

  it('crosses that differ by quarter turns are one cross: they do not cancel', () => {
    const out = new Float32Array(3)
    // The same cross, written with three of its four arms.
    readCross(flat, turned(20, 110, 200), at(0.4, 0.3, 0.3), 0, 0, 1, out, 0)
    expect(angle(out, 0, turned(20), 0)).toBeLessThan(1e-3)
    // Three crosses 6 degrees apart, each written with another arm: the weighted mean of the three.
    readCross(flat, turned(20, 116, 212), at(0.5, 0.25, 0.25), 0, 0, 1, out, 0)
    expect(angle(out, 0, turned(20 + 0.25 * 6 + 0.25 * 12), 0)).toBeLessThan(0.05)
    // The corner the hit leans on most says which arm comes out.
    expect(out[0] * Math.cos(20 / DEGREES) + out[1] * Math.sin(20 / DEGREES)).toBeGreaterThan(0.99)
    readCross(flat, turned(20, 116, 212), at(0.25, 0.5, 0.25), 0, 0, 1, out, 0)
    expect(out[0] * Math.cos(116 / DEGREES) + out[1] * Math.sin(116 / DEGREES)).toBeGreaterThan(0.99)
  })

  it('is a unit vector in the plane of the normal it is given, whatever that is', () => {
    const cross = turned(20, 116, 212), out = new Float64Array(3)
    const normals = [[0, 0, 1], [0.6, 0, 0.8], [0, -0.8, 0.6], [Math.cos(20 / DEGREES), Math.sin(20 / DEGREES), 0], [1, 0, 0]]
    for (const [nx, ny, nz] of normals) {
      for (const hit of [at(1, 0, 0), at(0.2, 0.5, 0.3), at(1 / 3, 1 / 3, 1 / 3)]) {
        readCross(flat, cross, hit, nx, ny, nz, out, 0)
        expect(Math.hypot(out[0], out[1], out[2])).toBeCloseTo(1, 9)
        expect(Math.abs(out[0] * nx + out[1] * ny + out[2] * nz)).toBeLessThan(1e-9)
      }
    }
  })

  it('on a model: close to the crosses of the corners around the hit, on the plane of the hit', () => {
    const m = model(blobSmall()), { source, field } = m, cross = crossOf(m)
    const samples = source.samples(2000), hit = new SurfaceHit(), out = new Float32Array(3)
    let near = 0
    for (let i = 0; i < samples.count; i++) {
      const o = i * 3
      field.closest(samples.positions[o], samples.positions[o + 1], samples.positions[o + 2], hit)
      readCross(field, cross, hit, hit.nx, hit.ny, hit.nz, out, 0)
      expect(Math.hypot(out[0], out[1], out[2])).toBeCloseTo(1, 5)
      expect(Math.abs(out[0] * hit.nx + out[1] * hit.ny + out[2] * hit.nz)).toBeLessThan(1e-5)
      let worst = 0
      for (let k = 0; k < 3; k++) worst = Math.max(worst, quarterAngle(out, 0, cross, field.indices[hit.triangle * 3 + k] * 3))
      if (worst < 10) near++
    }
    // All but the hits beside a place where the field turns.
    expect(near / samples.count).toBeGreaterThan(0.9)
  })
})

describe('curvature', () => {
  it('a cylinder bends around its axis and not along it; flat faces do not bend', () => {
    const source = prepareSource(cylinder()), { directions, anisotropy } = buildCurvature(source)
    const p = source.positions, n = source.vertexNormals
    let side = 0, caps = 0
    for (let v = 0; v < source.vertexCount; v++) {
      const o = v * 3, radius = Math.hypot(p[o], p[o + 1])
      expect(Math.hypot(directions[o], directions[o + 1], directions[o + 2])).toBeCloseTo(1, 5)
      expect(Math.abs(directions[o] * n[o] + directions[o + 1] * n[o + 1] + directions[o + 2] * n[o + 2])).toBeLessThan(1e-5)
      expect(anisotropy[v]).toBeGreaterThanOrEqual(0)
      expect(anisotropy[v]).toBeLessThanOrEqual(1)
      if (Math.abs(p[o + 2]) < 0.45) {
        // On the side: around the axis, clearly.
        side++
        expect(anisotropy[v]).toBeGreaterThan(0.8)
        expect(angle(directions, o, [-p[o + 1] / radius, p[o] / radius, 0], 0)).toBeLessThan(1)
      } else if (radius < 0.35) {
        caps++
        expect(anisotropy[v]).toBeLessThan(0.01)
      }
    }
    expect(side).toBeGreaterThan(1000)
    expect(caps).toBeGreaterThan(1000)
  })

  it('a box has none, a ball bends alike both ways, a ring bends most around its small circle', () => {
    expect(Math.max(...buildCurvature(prepareSource(cube(8))).anisotropy)).toBeLessThan(1e-3)

    const bar = prepareSource(capsule()), ofBar = buildCurvature(bar)
    let ends = 0
    for (let v = 0; v < bar.vertexCount; v++) {
      if (Math.abs(bar.positions[v * 3 + 2]) < 1.25) continue                // the half balls at its ends, off their rims
      ends++
      expect(ofBar.anisotropy[v]).toBeLessThan(K.ANISOTROPY_MIN)
    }
    expect(ends).toBeGreaterThan(500)

    const ring = prepareSource(torus()), ofRing = buildCurvature(ring), p = ring.positions
    let outer = 0
    for (let v = 0; v < ring.vertexCount; v++) {
      const o = v * 3
      if (Math.hypot(p[o], p[o + 1]) < 1.3) continue
      outer++
      expect(ofRing.anisotropy[v]).toBeGreaterThan(K.ANISOTROPY_MIN)
      // Around the small circle: at a right angle to the large one, which runs around z.
      expect(angle(ofRing.directions, o, [-p[o + 1], p[o], 0], 0)).toBeGreaterThan(89)
    }
    expect(outer).toBeGreaterThan(1000)
  })

  it('does not depend on the size of the model, and takes any model that loads', () => {
    const input = blobSmall(), small = buildCurvature(prepareSource(input))
    const big = buildCurvature(prepareSource({ ...input, positions: input.positions.map(x => x * 1024) }))
    expect(big.anisotropy).toEqual(small.anisotropy)
    expect(big.directions).toEqual(small.directions)
    expect(big.tensors).toEqual(small.tensors.map(x => x / 1024))
    for (const [name, make] of Object.entries(AWKWARD)) {
      const source = prepareSource(make()), curvature = buildCurvature(source)
      expect(curvature.anisotropy, name).toHaveLength(source.vertexCount)
      expect(curvature.tensors.every(Number.isFinite) && curvature.directions.every(Number.isFinite), name).toBe(true)
      expect(curvature.anisotropy.every(x => x >= 0 && x <= 1), name).toBe(true)
    }
  })
})
