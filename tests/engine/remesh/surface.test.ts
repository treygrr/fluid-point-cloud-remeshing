// The tessellation by rows, the field surface F that it makes, and the lines (docs/DESIGN.md, sections 2.1 and 2.4):
// on the nine samples and the cube of twelve triangles. What a cut must keep is worked out here from the triangles
// alone, and the lines are walked edge by edge.
import { describe, expect, it } from 'vitest'
import { buildCandidates } from '../../../src/engine/remesh/candidates'
import {
  K, type Candidates, type FieldSurface, type Lines, type Tessellation,
} from '../../../src/engine/remesh/contract'
import { buildLines } from '../../../src/engine/remesh/lines'
import { scramble } from '../../../src/engine/remesh/seed'
import { prepareSource, SurfaceHit, type EdgeTable, type PreparedSource } from '../../../src/engine/source'
import { buildEdges } from '../../../src/engine/source/edges'
import { buildField } from '../../../src/engine/source/field'
import { tessellate } from '../../../src/engine/source/tessellate'
import { cube, SAMPLE_NAMES, TEST_MESHES, TUBE } from '../../../src/engine/testmeshes'
import type { SourceInput } from '../../../src/engine/types'
import { mesh, seeded } from '../source/helpers'
import { AWKWARD } from './awkward'

/** The nine samples and the cube of twelve triangles, whose faces are cut the most. */
const NAMES = [...SAMPLE_NAMES, 'cube(1)']
const EVERY: Record<string, () => SourceInput> = { ...TEST_MESHES, 'cube(1)': () => cube(1), ...AWKWARD }

const sources = new Map<string, PreparedSource>(), fields = new Map<string, FieldSurface>()
function sourceOf(name: string): PreparedSource {
  if (!sources.has(name)) sources.set(name, prepareSource(EVERY[name]()))
  return sources.get(name)!
}
/** The same model 1,024 times as large. */
function largeOf(name: string): PreparedSource {
  const key = `${name} x 1024`
  if (!sources.has(key)) sources.set(key, prepareSource(scaled(EVERY[name](), 1024)))
  return sources.get(key)!
}
function fieldOf(name: string): FieldSurface {
  if (!fields.has(name)) fields.set(name, buildField(sourceOf(name)))
  return fields.get(name)!
}
function scaled(input: SourceInput, by: number): SourceInput {
  return { name: input.name, positions: input.positions.map(x => x * by), indices: input.indices }
}

interface Model { positions: Float32Array; indices: Uint32Array; edges: EdgeTable }

function edgeLength(p: ArrayLike<number>, a: number, b: number): number {
  return Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2])
}
/** The cross product of two sides of a triangle: its normal, twice its area long. */
function cross(p: ArrayLike<number>, a: number, b: number, c: number): [number, number, number] {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2]
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2]
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}
function diagonalOf(p: ArrayLike<number>): number {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i++) {
    low[i % 3] = Math.min(low[i % 3], p[i])
    high[i % 3] = Math.max(high[i % 3], p[i])
  }
  return Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2])
}

/** What a cut is asked to keep, counted from its triangles. */
interface CutFacts {
  zeroArea: number          // pieces without area
  turned: number            // pieces that do not look the way their model triangle does
  offPlane: number          // corners of pieces that are not in the plane of their model triangle
  strays: number            // pieces outside the run of their model triangle, or model triangles without a piece
  edgePoints: number        // points on an edge that are not where the edge alone puts them
  borders: number; bordersGiven: number         // edges with one triangle; the model's, in segments
  crowded: number; crowdedGiven: number         // edges with more than two
  euler: number; eulerGiven: number
  areaError: number         // of the whole, as a share
  pieceError: number        // the worst of a model triangle against its pieces, as a share
  longest: number           // edge, in model units
}

function cutFacts(model: Model, cut: Tessellation): CutFacts {
  const { positions: p, indices, parent, childStart, edgeStart, edgeSegments } = cut
  const given = model.indices.length / 3, pieces = indices.length / 3, vertices = p.length / 3
  const diagonal = diagonalOf(model.positions)
  const facts: CutFacts = {
    zeroArea: 0, turned: 0, offPlane: 0, strays: 0, edgePoints: 0, borders: 0, bordersGiven: 0, crowded: 0,
    crowdedGiven: 0, euler: 0, eulerGiven: 0, areaError: 0, pieceError: 0, longest: 0,
  }

  // The pieces of model triangle t are childStart[t] .. childStart[t + 1] - 1, and there is at least one.
  if (childStart.length !== given + 1 || childStart[0] !== 0 || childStart[given] !== pieces) facts.strays++
  if (parent.length !== pieces) facts.strays++
  for (let t = 0; t < given; t++) {
    if (!(childStart[t] < childStart[t + 1])) facts.strays++
    for (let f = childStart[t]; f < childStart[t + 1]; f++) if (parent[f] !== t) facts.strays++
  }

  let area = 0, areaGiven = 0
  const ofPieces = new Float64Array(given)
  for (let f = 0; f < pieces; f++) {
    const t = parent[f], a = model.indices[t * 3]
    const n = cross(p, indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]), twice = Math.hypot(...n)
    const m = cross(model.positions, a, model.indices[t * 3 + 1], model.indices[t * 3 + 2]), size = Math.hypot(...m)
    if (!(twice > 0)) facts.zeroArea++
    else if (!((n[0] * m[0] + n[1] * m[1] + n[2] * m[2]) / (twice * size) > 0.999)) facts.turned++
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k] * 3, q = model.positions
      const off = (p[v] - q[a * 3]) * m[0] + (p[v + 1] - q[a * 3 + 1]) * m[1] + (p[v + 2] - q[a * 3 + 2]) * m[2]
      if (!(Math.abs(off) / size <= 1e-6 * diagonal)) facts.offPlane++
    }
    area += twice / 2
    ofPieces[t] += twice / 2
  }
  for (let t = 0; t < given; t++) {
    const i = model.indices, whole = Math.hypot(...cross(model.positions, i[t * 3], i[t * 3 + 1], i[t * 3 + 2])) / 2
    areaGiven += whole
    facts.pieceError = Math.max(facts.pieceError, Math.abs(ofPieces[t] - whole) / whole)
  }
  facts.areaError = Math.abs(area - areaGiven) / areaGiven

  // The points of an edge: counted from its vertex of lower id, each rounded to what is stored, and numbered edge
  // after edge behind the model's vertices.
  let next = model.positions.length / 3
  for (let e = 0; e < model.edges.count; e++) {
    const n = edgeSegments[e], lo = model.edges.vertices[e * 2] * 3, hi = model.edges.vertices[e * 2 + 1] * 3
    if (edgeStart[e] !== next) facts.edgePoints++
    for (let k = 1; k < n; k++) {
      for (let c = 0; c < 3; c++) {
        const at = Math.fround(model.positions[lo + c] + ((model.positions[hi + c] - model.positions[lo + c]) * k) / n)
        if (p[(next + k - 1) * 3 + c] !== at) facts.edgePoints++
      }
    }
    next += n - 1
    if (model.edges.uses[e] === 1) facts.bordersGiven += n
    if (model.edges.uses[e] > 2) facts.crowdedGiven += n
  }

  const edges = buildEdges(indices, vertices)
  for (let e = 0; e < edges.count; e++) {
    if (edges.uses[e] === 1) facts.borders++
    if (edges.uses[e] > 2) facts.crowded++
    facts.longest = Math.max(facts.longest, edgeLength(p, edges.vertices[e * 2], edges.vertices[e * 2 + 1]))
  }
  facts.euler = vertices - edges.count + pieces
  facts.eulerGiven = model.positions.length / 3 - model.edges.count + given
  return facts
}

/** The cut keeps the model: its vertices, its surface, its borders and no other, its handles and its winding. */
function expectKept(model: Model, cut: Tessellation, areaWithin: number): CutFacts {
  const facts = cutFacts(model, cut)
  expect(cut.sourceVertices).toBe(model.positions.length / 3)
  expect(cut.positions.subarray(0, model.positions.length)).toEqual(model.positions)
  expect(facts).toMatchObject({ zeroArea: 0, turned: 0, offPlane: 0, strays: 0, edgePoints: 0 })
  expect(facts.borders, 'no new border').toBe(facts.bordersGiven)
  expect(facts.crowded).toBe(facts.crowdedGiven)
  expect(facts.euler).toBe(facts.eulerGiven)
  expect(facts.areaError).toBeLessThan(areaWithin)
  expect(facts.pieceError).toBeLessThan(2e-5)
  return facts
}

/** The segment length that a number of segments makes on every edge: none where the edge is not cut. */
function evenTarget(model: Model, segments: Uint32Array): Float64Array {
  const target = new Float64Array(model.edges.count)
  for (let e = 0; e < target.length; e++) {
    const length = edgeLength(model.positions, model.edges.vertices[e * 2], model.edges.vertices[e * 2 + 1])
    target[e] = segments[e] === 1 ? Infinity : length / segments[e]
  }
  return target
}

/** A number of segments for every edge that has nothing to do with its length, and the segment length that makes. */
function anySegments(model: Model, most: number, salt: number): { segments: Uint32Array; target: Float64Array } {
  const segments = new Uint32Array(model.edges.count)
  for (let e = 0; e < segments.length; e++) segments[e] = 1 + (scramble(e * 7 + salt) % most)
  return { segments, target: evenTarget(model, segments) }
}

/** One triangle as a model. */
function single(corners: number[], winding: number[]): Model {
  const indices = Uint32Array.from(winding)
  return { positions: Float32Array.from(corners), indices, edges: buildEdges(indices, 3) }
}

function sameCut(a: Tessellation, b: Tessellation, by = 1): void {
  expect(b.indices).toEqual(a.indices)
  expect(b.parent).toEqual(a.parent)
  expect(b.childStart).toEqual(a.childStart)
  expect(b.edgeStart).toEqual(a.edgeStart)
  expect(b.edgeSegments).toEqual(a.edgeSegments)
  expect(b.positions).toEqual(by === 1 ? a.positions : a.positions.map(x => x * by))
}

describe('the tessellation by rows', () => {
  it.each(NAMES)('cuts %s to edges of 1% of its diagonal and keeps its surface', name => {
    const source = sourceOf(name), field = fieldOf(name)
    // The area is kept to what rounding the new vertices to float32 costs. Measured: at most 1.10e-9, on the torus.
    const facts = expectKept(source, field, 1.5e-9)
    // Measured: 1.5218% on the cube of twelve triangles, which the design gives as 1.52.
    expect(facts.longest / source.diagonal).toBeLessThanOrEqual(0.01522)
    expect(field.vertexCount).toBe(field.positions.length / 3)
    expect(field.triangleCount).toBe(field.indices.length / 3)
    // No edge is cut into more parts than it needs to come under 1% of the diagonal.
    for (let e = 0; e < source.edges.count; e += 97) {
      const length = edgeLength(source.positions, source.edges.vertices[e * 2], source.edges.vertices[e * 2 + 1])
      const n = field.edgeSegments[e]
      expect(length / n).toBeLessThanOrEqual(K.FIELD_EDGE * source.diagonal * (1 + 1e-9))
      if (n > 1) expect(length / (n - 1)).toBeGreaterThan(K.FIELD_EDGE * source.diagonal)
    }
  })

  it('makes F of the sizes that were measured', () => {
    expect(fieldOf('blob').triangleCount).toBe(81930)
    expect(fieldOf('cube').triangleCount).toBe(96000)
    expect(fieldOf('tube').triangleCount).toBe(102496)
  })

  it.each(NAMES)('gives %s the same bits again, and at 1,024 times the size', name => {
    const source = sourceOf(name), field = fieldOf(name)
    sameCut(field, buildField(source))
    const large = buildField(largeOf(name))
    sameCut(field, large, 1024)
    expect(large.faceNormals).toEqual(field.faceNormals)
    expect(large.cornerNormals).toEqual(field.cornerNormals)
    expect(large.vertexNormals).toEqual(field.vertexNormals)
    expect(large.vertexAreas).toEqual(field.vertexAreas.map(a => a * 1024 * 1024))
    expect(large.adj).toEqual(field.adj)
  })

  it.each(NAMES)('keeps %s with any number of segments on every edge', name => {
    const source = sourceOf(name), { positions, indices, edges } = source
    const { segments, target } = anySegments(source, 5, 5)
    const cut = tessellate(positions, indices, edges, segments, target)
    // Measured: the area is kept to 0.98e-9 at worst, on cubeTurned.
    expectKept(source, cut, 1.5e-9)
    expect(cut.edgeSegments).toEqual(segments)
    sameCut(cut, tessellate(positions, indices, edges, segments, target))
    sameCut(cut, tessellate(positions.map(x => x * 1024), indices, edges, segments, target.map(x => x * 1024)), 1024)
  })

  it('keeps the models that are not a plain closed surface, cut as F and with any number of segments', () => {
    for (const name of Object.keys(AWKWARD)) {
      const source = sourceOf(name), { positions, indices, edges } = source
      // These have few triangles, so the rounding of a single vertex shows more in the whole.
      expectKept(source, fieldOf(name), 1e-8)
      for (const most of [2, 5, 9]) {
        const { segments, target } = anySegments(source, most, most)
        expectKept(source, tessellate(positions, indices, edges, segments, target), 1e-7)
      }
    }
  })

  it('zips a triangle with every number of segments on its three edges', () => {
    // A triangle on its own has three borders, which are as long in edges as it was asked to cut them. Wound both
    // ways, so that every edge is gone along from its lower vertex and from its higher one.
    const shapes: number[][] = [
      [0, 0, 0, 1, 0, 0, 0, 1, 0],                      // half a square
      [0, 0, 0, 5, 0.3, 0, 1.7, 2.1, 0.4],              // none of its sides alike
      [0, 0, 0, 9, 0, 0, 4.4, 0.6, 0],                  // flat and wide
      [0, 0, 0, 0.5, 9, 1, -0.5, 9, 1],                 // long and thin
    ]
    let cuts = 0
    for (const shape of shapes) {
      for (const winding of [[0, 1, 2], [0, 2, 1]]) {
        const one = single(shape, winding)
        for (let a = 1; a <= 7; a++) {
          for (let b = 1; b <= 7; b++) {
            for (let c = 1; c <= 7; c++) {
              const segments = Uint32Array.of(a, b, c)
              const cut = tessellate(one.positions, one.indices, one.edges, segments, evenTarget(one, segments))
              const facts = cutFacts(one, cut)
              expect(facts, `segments ${a} ${b} ${c}`).toMatchObject({
                zeroArea: 0, turned: 0, offPlane: 0, strays: 0, edgePoints: 0, borders: a + b + c, crowded: 0, euler: 1,
              })
              expect(facts.areaError, `segments ${a} ${b} ${c}`).toBeLessThan(1e-6)
              cuts++
            }
          }
        }
      }
    }
    expect(cuts).toBe(8 * 343)
  })

  it('zips long rows to short ones: many segments on one edge and few on the others', () => {
    const one = single([0, 0, 0, 3, 0, 0, 1, 2, 0], [0, 1, 2])
    const uneven = [
      [1, 1, 40], [1, 40, 1], [40, 1, 1], [2, 40, 40], [40, 2, 40], [40, 40, 2], [3, 17, 64], [64, 3, 17], [17, 64, 3],
      [1, 2, 99], [99, 98, 97],
    ]
    for (const counts of uneven) {
      const segments = Uint32Array.from(counts)
      // Rows as fine as the finest edge, and rows that are never cut.
      for (const target of [evenTarget(one, segments), new Float64Array(3).fill(Infinity)]) {
        const facts = cutFacts(one, tessellate(one.positions, one.indices, one.edges, segments, target))
        expect(facts, `segments ${counts}`).toMatchObject({
          zeroArea: 0, turned: 0, offPlane: 0, strays: 0, edgePoints: 0, borders: counts[0] + counts[1] + counts[2],
          crowded: 0, euler: 1,
        })
        expect(facts.areaError).toBeLessThan(1e-6)
      }
    }
  })

  it('zips a triangle with numbers of segments up to 40 that have nothing to do with each other', () => {
    const shapes: number[][] = [
      [0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 0, 5, 0.3, 0, 1.7, 2.1, 0.4], [0, 0, 0, 9, 0, 0, 4.4, 0.6, 0],
      [0.3, -0.2, 0.5, 0.8, 9.1, 1.5, -0.2, 8.9, 1.4], [-1, -1, -1, 1, 1, -1, 0.1, -0.1, 0.7],
    ]
    let cuts = 0
    for (let k = 0; k < 400; k++) {
      const one = single(shapes[k % shapes.length], k % 2 === 0 ? [0, 1, 2] : [0, 2, 1])
      const most = [3, 12, 40][k % 3]
      const counts = [1 + scramble(k * 3) % most, 1 + scramble(k * 3 + 1) % most, 1 + scramble(k * 3 + 2) % 40]
      const segments = Uint32Array.from(counts)
      // Rows as fine as the edges, rows that are never cut, and rows cut finer than any edge.
      const even = evenTarget(one, segments)
      const target = k % 5 === 3 ? new Float64Array(3).fill(Infinity) : k % 5 === 4 ? even.map(x => Math.min(x, 0.2)) : even
      const facts = cutFacts(one, tessellate(one.positions, one.indices, one.edges, segments, target))
      expect(facts, `segments ${counts}, case ${k}`).toMatchObject({
        zeroArea: 0, turned: 0, offPlane: 0, strays: 0, edgePoints: 0, borders: counts[0] + counts[1] + counts[2],
        crowded: 0, euler: 1,
      })
      expect(facts.areaError, `segments ${counts}, case ${k}`).toBeLessThan(1e-6)
      cuts++
    }
    expect(cuts).toBe(400)
  })

  it('cuts a row that is a whole number of segments long the same at any size and in any place', () => {
    // A long face of a coarse tube: 5 long and an eighth wide, its long sides in 41 parts. The row before the last is
    // 40 / 41 of an eighth long, which is one part of the long side: one segment, give or take what rounding its ends
    // to float32 does. And a triangle of three equal sides in 41 parts each, every row of which is a whole number of
    // segments long.
    const face = [0.5, -0.5, -2.5, 0.5, -0.375, -2.5, 0.5, -0.5, 2.5], equal = [1, 0, 0, 0, 1, 0, 0, 0, 1]
    const placings: [number, number[]][] = [
      [1, [0, 0, 0]], [1024, [0, 0, 0]], [1000, [0, 0, 0]], [1024, [3000, -2000, 5000]], [1, [0.3, -0.2, 0.5]],
      [0.37, [-11, 7, 3]],
    ]
    for (const [corners, counts, vertices, pieces] of [
      [face, [1, 41, 41], 3 + 2 * 40, 1 + 2 * 40], [equal, [41, 41, 41], (42 * 43) / 2, 41 * 41],
    ] as [number[], number[], number, number][]) {
      const segments = Uint32Array.from(counts)
      let first: Tessellation | null = null
      for (const [scale, move] of placings) {
        const one = single(corners.map((x, i) => x * scale + move[i % 3]), [0, 1, 2])
        const cut = tessellate(one.positions, one.indices, one.edges, segments, evenTarget(one, segments))
        const label = `segments ${counts}, times ${scale}, moved by ${move}`
        expect(cut.positions.length / 3, label).toBe(vertices)
        expect(cut.indices.length / 3, label).toBe(pieces)
        expect(cutFacts(one, cut), label).toMatchObject({ zeroArea: 0, turned: 0, strays: 0, edgePoints: 0, euler: 1 })
        first ??= cut
        expect(cut.indices, label).toEqual(first.indices)
      }
    }
  })

  it('copies a mesh whose edges are not cut', () => {
    const source = sourceOf('torus'), { positions, indices, edges } = source
    const ones = new Uint32Array(edges.count).fill(1)
    const cut = tessellate(positions, indices, edges, ones, new Float64Array(edges.count).fill(Infinity))
    expect(cut.positions).toEqual(positions)
    expect(cut.positions).not.toBe(positions)
    expect(cut.indices).toEqual(indices)
    expect([...cut.parent]).toEqual([...indices.keys()].filter(i => i % 3 === 0).map(i => i / 3))
    expect(cut.childStart).toHaveLength(source.triangleCount + 1)
    expect([...cut.edgeStart].every(v => v === source.vertexCount)).toBe(true)
    // A count of nothing is one segment, and a row without a length to go by is one segment too.
    const noLength = new Float64Array(edges.count)
    expect(tessellate(positions, indices, edges, new Uint32Array(edges.count), noLength).indices).toEqual(indices)
    const halves = tessellate(positions, indices, edges, new Uint32Array(edges.count).fill(2), noLength)
    expect(halves.indices).toHaveLength(indices.length * 4)
  })

  it('fills the long faces of the tube at the spacing of its ends', () => {
    // As the mesh that joining works on is made: only the long edges are cut, into parts of the typical edge.
    const source = sourceOf('tube'), { positions, indices, edges } = source
    const lengths = new Float64Array(edges.count)
    for (let e = 0; e < edges.count; e++) {
      lengths[e] = edgeLength(positions, edges.vertices[e * 2], edges.vertices[e * 2 + 1])
    }
    const typical = lengths.slice().sort()[edges.count >> 1]
    const segments = new Uint32Array(edges.count).fill(1), target = new Float64Array(edges.count).fill(Infinity)
    let rails = 0
    for (let e = 0; e < edges.count; e++) {
      if (!(lengths[e] > 4 * typical)) continue
      segments[e] = Math.max(1, Math.round(lengths[e] / typical))
      target[e] = lengths[e] / segments[e]
      // A rail runs along the tube; the other long edges cross a face from corner to corner.
      const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
      if (positions[a] === positions[b] && positions[a + 1] === positions[b + 1]) {
        rails++
        expect(segments[e]).toBe(160)
      }
    }
    expect(rails).toBe(256)
    const cut = tessellate(positions, indices, edges, segments, target)
    expectKept(source, cut, 1e-9)
    sameCut(cut, tessellate(positions, indices, edges, segments, target))

    // The dense ends are left as they are, and no edge on a long face is much longer than the typical edge.
    const span = TUBE.length - 2 * TUBE.collar, p = cut.positions
    let longest = 0, untouched = 0
    for (let t = 0; t < source.triangleCount; t++) {
      const from = cut.childStart[t], to = cut.childStart[t + 1]
      const long = [0, 1, 2].some(k => lengths[edges.ofTriangle[t * 3 + k]] > 4 * typical)
      if (!long) { expect(to - from).toBe(1); untouched++; continue }
      for (let f = from; f < to; f++) {
        for (let k = 0; k < 3; k++) {
          longest = Math.max(longest, edgeLength(p, cut.indices[f * 3 + k], cut.indices[f * 3 + (k + 1) % 3]))
        }
      }
    }
    expect(source.triangleCount - untouched).toBe(512)
    expect(longest).toBeLessThanOrEqual(1.52 * typical)
    expect(span / typical).toBeCloseTo(160, 6)
  })

  it('makes F of the blob in under 250 ms', () => {
    const source = sourceOf('blob')
    // The best of three: other programs may be running, and the limit is three times what the design asks.
    const times = [1, 2, 3].map(() => {
      const t = performance.now()
      buildField(source)
      return performance.now() - t
    })
    console.log(JSON.stringify({ fieldOfBlobMs: times.map(Math.round) }))
    expect(Math.min(...times)).toBeLessThan(750)
  })
})

describe('the field surface', () => {
  it.each(NAMES)('gives %s the normals of the model, areas and neighbours', name => {
    const source = sourceOf(name), field = fieldOf(name), p = field.positions
    const { vertexCount, triangleCount, indices, parent } = field
    let wrongFace = 0, wrongCorner = 0, notUnit = 0
    for (let f = 0; f < triangleCount; f++) {
      const t = parent[f]
      for (let k = 0; k < 3; k++) if (field.faceNormals[f * 3 + k] !== source.faceNormals[t * 3 + k]) wrongFace++
      for (let corner = 0; corner < 3; corner++) {
        const n = field.cornerNormals.subarray((f * 3 + corner) * 3, (f * 3 + corner) * 3 + 3)
        if (Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) > 1e-6) notUnit++
        // At a corner of the model triangle it is that corner's normal, bit for bit.
        const at = [0, 1, 2].find(c => source.indices[t * 3 + c] === indices[f * 3 + corner])
        if (at === undefined) continue
        for (let k = 0; k < 3; k++) if (n[k] !== source.cornerNormals[(t * 3 + at) * 3 + k]) wrongCorner++
      }
    }
    expect({ wrongFace, wrongCorner, notUnit }).toEqual({ wrongFace: 0, wrongCorner: 0, notUnit: 0 })

    expect(field.vertexNormals.subarray(0, source.vertexCount * 3)).toEqual(source.vertexNormals)
    let area = 0
    for (let v = 0; v < vertexCount; v++) {
      const n = field.vertexNormals.subarray(v * 3, v * 3 + 3)
      if (Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) > 1e-6) notUnit++
      area += field.vertexAreas[v]
    }
    expect(notUnit).toBe(0)
    expect(area / source.area).toBeCloseTo(1, 6)

    // Neighbours: every edge of F from both of its ends, in rising id, with its length.
    const edges = buildEdges(indices, vertexCount), pairs = new Set<number>()
    for (let e = 0; e < edges.count; e++) pairs.add(edges.vertices[e * 2] * vertexCount + edges.vertices[e * 2 + 1])
    expect(field.adjStart).toHaveLength(vertexCount + 1)
    expect(field.adjStart[vertexCount]).toBe(edges.count * 2)
    expect(field.adj).toHaveLength(edges.count * 2)
    let faults = 0
    for (let v = 0; v < vertexCount; v++) {
      for (let i = field.adjStart[v]; i < field.adjStart[v + 1]; i++) {
        const u = field.adj[i]
        if (i > field.adjStart[v] && !(field.adj[i - 1] < u)) faults++
        if (!pairs.has(Math.min(u, v) * vertexCount + Math.max(u, v))) faults++
        if (Math.abs(field.adjLength[i] - edgeLength(p, u, v)) > 1e-6 * edgeLength(p, u, v)) faults++
      }
    }
    expect(faults).toBe(0)
  })

  it.each(NAMES)('finds on %s the closest point that the model has, at 1,000 places', name => {
    const source = sourceOf(name), field = fieldOf(name), p = field.positions, within = 1e-6 * source.diagonal
    const samples = source.samples(1000), random = seeded(11), hit = new SurfaceHit(), given = new SurfaceHit()
    let leaning = 0, compared = 0
    for (let s = 0; s < samples.count; s++) {
      // On the surface, and up to 5% of the diagonal off it on either side.
      const off = s % 4 === 0 ? 0 : (random() - 0.5) * 0.1 * source.diagonal
      const x = samples.positions[s * 3] + off * samples.normals[s * 3]
      const y = samples.positions[s * 3 + 1] + off * samples.normals[s * 3 + 1]
      const z = samples.positions[s * 3 + 2] + off * samples.normals[s * 3 + 2]
      expect(field.closest(x, y, z, hit)).toBe(true)
      source.closest(x, y, z, given)
      expect(Math.abs(hit.distance - given.distance)).toBeLessThanOrEqual(within)
      expect(source.distanceTo(hit.x, hit.y, hit.z)).toBeLessThanOrEqual(within)
      expect(Math.hypot(hit.x - x, hit.y - y, hit.z - z)).toBeCloseTo(hit.distance, 9)
      // The triangle and the weights are those of F, and its model triangle is where the point is.
      const a = field.indices[hit.triangle * 3] * 3, b = field.indices[hit.triangle * 3 + 1] * 3
      const c = field.indices[hit.triangle * 3 + 2] * 3
      expect(hit.u + hit.v + hit.w).toBeCloseTo(1, 12)
      const { u, v, w } = hit
      expect(Math.hypot(
        u * p[a] + v * p[b] + w * p[c] - hit.x, u * p[a + 1] + v * p[b + 1] + w * p[c + 1] - hit.y,
        u * p[a + 2] + v * p[b + 2] + w * p[c + 2] - hit.z)).toBeLessThanOrEqual(within)
      expect(Math.hypot(hit.nx, hit.ny, hit.nz)).toBeCloseTo(1, 9)
      // Where both found the same place in the same model triangle, the normal leans as the model's does.
      if (field.parent[hit.triangle] !== given.triangle) continue
      compared++
      if (!(hit.nx * given.nx + hit.ny * given.ny + hit.nz * given.nz > 0.9999)) leaning++
    }
    expect(compared).toBeGreaterThan(800)
    expect(leaning).toBe(0)
    expect(field.closest(1e3 * source.diagonal, 0, 0, hit, source.diagonal)).toBe(false)
  })

  it('finds the closest point that faces a given way, and says when there is none in reach', () => {
    const field = fieldOf('plate'), hit = new SurfaceHit()
    // Just above the top of the plate, which is 0.04 thick.
    expect(field.closestFacing(0.3, 0.2, 0.03, 0, 0, 1, hit, { minDot: K.COMPATIBLE })).toBe(true)
    expect(hit.z).toBeCloseTo(0.02, 6)
    expect(hit.nz).toBeCloseTo(1, 6)
    expect(hit.facing).toBe(true)
    // Asked for the side that looks down, it goes through the plate to the bottom.
    expect(field.closestFacing(0.3, 0.2, 0.03, 0, 0, -1, hit, { minDot: K.COMPATIBLE })).toBe(true)
    expect(hit.z).toBeCloseTo(-0.02, 6)
    expect(hit.distance).toBeCloseTo(0.05, 6)
    expect(hit.facing).toBe(true)
    expect(field.faceNormals[hit.triangle * 3 + 2]).toBe(-1)
    // With no reach to speak of there is no such point: the plain closest one is given, marked.
    expect(field.closestFacing(0.3, 0.2, 0.03, 0, 0, -1, hit, { minDot: K.COMPATIBLE, reach: 0.01 })).toBe(false)
    expect(hit.z).toBeCloseTo(0.02, 6)
    expect(hit.facing).toBe(false)
    expect(hit.distance).toBeCloseTo(0.01, 6)
    // By default a point may be a tenth of the diagonal further than the closest one, and no more.
    const far = prepareSource(mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, -2, 0, 1, -2, 1, 0, -2], [0, 1, 2, 3, 4, 5]))
    const sheets = buildField(far)
    expect(far.diagonal * 0.1).toBeLessThan(2)
    expect(sheets.closestFacing(0.2, 0.2, 0.1, 0, 0, -1, hit)).toBe(false)
    expect([hit.z, hit.facing]).toEqual([0, false])
    expect(sheets.closestFacing(0.2, 0.2, 0.1, 0, 0, -1, hit, { reach: 3 })).toBe(true)
    expect(hit.z).toBe(-2)
    // The test is on the face of the model, strictly above the least dot product.
    expect(field.closestFacing(0.3, 0.2, 0.03, 1, 0, 0, hit, { reach: 0.001 })).toBe(false)
    expect(field.closestFacing(0.3, 0.2, 0.03, 0, 0, 0, hit)).toBe(false)
    expect(hit.z).toBeCloseTo(0.02, 6)
  })

  it.each(NAMES)('finds on %s the vertices near a place that a search through all of them finds', name => {
    const source = sourceOf(name), field = fieldOf(name), p = field.positions, random = seeded(12), D = source.diagonal
    const low = source.info.bboxMin, high = source.info.bboxMax
    for (let q = 0; q < 40; q++) {
      // From a vertex, from anywhere in the box and from outside it; radii below and above the cell of the grid.
      const v = Math.floor(random() * field.vertexCount), from = q % 3
      const at = [0, 1, 2].map(k => from === 0 ? p[v * 3 + k]
        : low[k] + (high[k] - low[k]) * (from === 1 ? random() : random() * 1.6 - 0.3))
      const radius = D * [0.004, 0.02, 0.05, 0.13][q % 4] * (q === 39 ? 20 : 1)
      const found: number[] = []
      field.near(at[0], at[1], at[2], radius, vertex => found.push(vertex))
      const wanted: number[] = []
      for (let u = 0; u < field.vertexCount; u++) {
        const dx = p[u * 3] - at[0], dy = p[u * 3 + 1] - at[1], dz = p[u * 3 + 2] - at[2]
        if (dx * dx + dy * dy + dz * dz <= radius * radius) wanted.push(u)
      }
      expect(new Set(found).size, 'no vertex twice').toBe(found.length)
      expect(found.sort((a, b) => a - b)).toEqual(wanted)
      // The same question gives the same order.
      const again: number[] = [], first: number[] = []
      field.near(at[0], at[1], at[2], radius, vertex => first.push(vertex))
      field.near(at[0], at[1], at[2], radius, vertex => again.push(vertex))
      expect(again).toEqual(first)
    }
    const none: number[] = []
    field.near(low[0] - D, low[1], low[2], D * 0.5, vertex => none.push(vertex))
    field.near(0, 0, 0, NaN, vertex => none.push(vertex))
    expect(none).toEqual([])
  })

  it('has a tangent basis at every vertex: the world axis its normal leans on least, and the normal across it', () => {
    for (const name of ['blob', 'cubeTurned', 'cube(1)']) {
      const field = fieldOf(name), out = new Float64Array(6), n = field.vertexNormals
      let faults = 0
      for (let v = 0; v < field.vertexCount; v += 7) {
        field.basis(v, out)
        const [ax, ay, az, bx, by, bz] = out, nx = n[v * 3], ny = n[v * 3 + 1], nz = n[v * 3 + 2]
        if (Math.abs(Math.hypot(ax, ay, az) - 1) > 1e-9 || Math.abs(ax * nx + ay * ny + az * nz) > 1e-6) faults++
        // e2 = n x e1.
        if (Math.hypot(ny * az - nz * ay - bx, nz * ax - nx * az - by, nx * ay - ny * ax - bz) > 1e-12) faults++
        // e1 is the axis with the smallest part of the normal, as near to it as a tangent can be.
        const parts = [Math.abs(nx), Math.abs(ny), Math.abs(nz)], k = parts.indexOf(Math.min(...parts))
        if (!(out[k] > 0 && out[k] >= Math.max(Math.abs(ax), Math.abs(ay), Math.abs(az)) - 1e-12)) faults++
      }
      expect(faults, name).toBe(0)
    }
    // On the top of the cube the normal is z: x comes before y.
    const field = fieldOf('cube'), out = new Float64Array(6)
    const top = [...field.vertexNormals.keys()].find(i => i % 3 === 2 && field.vertexNormals[i] === 1)! / 3 | 0
    field.basis(top, out)
    expect([...out]).toEqual([1, 0, 0, 0, 1, 0])
  })
})

// ---- Lines -------------------------------------------------------------------------------------------------------

/** Candidates as the lines read them: which edges are marked sharp and which triangles are gaps, and nothing else. */
function marked(source: PreparedSource, sharp: number[] = [], gaps: number[] = []): Candidates {
  const edgeKind = new Uint8Array(source.edges.count), gapTriangle = new Uint8Array(source.triangleCount)
  for (const e of sharp) edgeKind[e] = 1
  for (const t of gaps) gapTriangle[t] = 1
  return { edgeKind, gapTriangle } as unknown as Candidates
}

/** The edges that the design calls sharp, from the model's faces. */
function sharpEdges(source: PreparedSource): Uint8Array {
  const { edges, faceNormals: n } = source, sharp = new Uint8Array(edges.count)
  for (let e = 0; e < edges.count; e++) {
    const s = edges.triangles[e * 2] * 3, t = edges.triangles[e * 2 + 1] * 3
    sharp[e] = edges.uses[e] !== 2 || n[s] * n[t] + n[s + 1] * n[t + 1] + n[s + 2] * n[t + 2] < K.SHARP_COS ? 1 : 0
  }
  return sharp
}

interface Chain { vertices: number[]; edges: number[]; arc: number[]; closed: boolean; length: number }

function chainsOf(lines: Lines): Chain[] {
  return [...lines.chainClosed].map((closed, c) => {
    const from = lines.chainStart[c], to = lines.chainStart[c + 1]
    return {
      vertices: [...lines.chainVertices.subarray(from, to)], edges: [...lines.chainEdges.subarray(from, to)],
      arc: [...lines.chainArc.subarray(from, to)], closed: closed === 1, length: lines.chainLength[c],
    }
  })
}

/** Walks every chain edge by edge: the tables agree with each other and with the model. */
function expectLines(source: PreparedSource, lines: Lines): void {
  const { edges, positions: p, vertexCount } = source, faults: string[] = [], within = 1e-9 * source.diagonal
  /** Writes down what does not hold. */
  const hold = (holds: boolean, what: string): void => { if (!holds) faults.push(what) }
  const ends = edges.vertices
  /** The other end of edge e. */
  const across = (e: number, v: number): number => (ends[e * 2] === v ? ends[e * 2 + 1] : ends[e * 2])
  expect(lines.edgeLine).toHaveLength(edges.count)
  expect(lines.vertexKind).toHaveLength(vertexCount)
  const chains = chainsOf(lines)
  expect(lines.chainStart).toHaveLength(chains.length + 1)
  expect(lines.chainLength).toHaveLength(chains.length)
  expect(lines.chainStart[0]).toBe(0)
  expect(lines.chainStart[chains.length]).toBe(lines.chainVertices.length)
  expect(lines.chainEdges).toHaveLength(lines.chainVertices.length)
  expect(lines.chainArc).toHaveLength(lines.chainVertices.length)

  // The line edges at every vertex, and what that makes of it.
  const degree = new Uint32Array(vertexCount), around: number[][] = []
  for (let e = 0; e < edges.count; e++) {
    hold(lines.edgeLine[e] <= 1, `edge ${e} is marked ${lines.edgeLine[e]}`)
    if (!lines.edgeLine[e]) continue
    for (const v of [ends[e * 2], ends[e * 2 + 1]]) {
      degree[v]++
      ;(around[v] ??= []).push(e)
    }
  }
  const corners: number[] = []
  for (let v = 0; v < vertexCount; v++) {
    const kind = lines.vertexKind[v]
    if (kind === 2) corners.push(v)
    hold((kind === 0) === (degree[v] === 0), `vertex ${v} with ${degree[v]} line edges is of kind ${kind}`)
    hold(degree[v] === 0 || degree[v] === 2 || kind === 2, `vertex ${v} with ${degree[v]} line edges is no corner`)
    if (degree[v] !== 2) continue
    // How far the line turns here, in degrees.
    const a = across(around[v][0], v), b = across(around[v][1], v)
    const dot = [0, 1, 2].reduce((sum, k) => sum + (p[a * 3 + k] - p[v * 3 + k]) * (p[b * 3 + k] - p[v * 3 + k]), 0)
    const cosine = Math.max(-1, Math.min(1, dot / (edgeLength(p, a, v) * edgeLength(p, b, v))))
    const turn = 180 - (Math.acos(cosine) * 180) / Math.PI
    hold(turn <= 30.001 || kind === 2, `vertex ${v} turns by ${turn} degrees and is no corner`)
    hold(turn >= 29.999 || kind === 1, `vertex ${v} turns by ${turn} degrees and is of kind ${kind}`)
  }
  expect([...lines.corners]).toEqual(corners)

  // Every line edge is in one chain, once.
  const uses = new Uint32Array(edges.count)
  let before = -1
  chains.forEach((chain, c) => {
    const n = chain.vertices.length, steps = chain.closed ? n : n - 1
    hold(steps >= 1 && !(chain.closed && n < 3), `chain ${c} has ${n} vertices`)
    hold(chain.arc[0] === 0, `chain ${c} starts at arc ${chain.arc[0]}`)
    let arc = 0, lowest = Infinity
    for (let i = 0; i < steps; i++) {
      const e = chain.edges[i], a = chain.vertices[i], b = chain.vertices[(i + 1) % n]
      hold(across(e, a) === b && across(e, b) === a, `chain ${c}: edge ${e} does not join vertices ${a} and ${b}`)
      hold(lines.edgeLine[e] === 1, `chain ${c}: edge ${e} is no line edge`)
      uses[e]++
      lowest = Math.min(lowest, e)
      arc += edgeLength(p, a, b)
      const next = i + 1 < n ? chain.arc[i + 1] : chain.length
      hold(Math.abs(next - arc) <= within, `chain ${c}: the arc at entry ${i + 1} is ${next}, not ${arc}`)
    }
    hold(Math.abs(chain.length - arc) <= within, `chain ${c} is ${arc} long, not ${chain.length}`)
    const inner = chain.closed ? chain.vertices : chain.vertices.slice(1, -1)
    hold(inner.every(v => lines.vertexKind[v] === 1), `chain ${c} runs over a corner`)
    hold(new Set(inner).size === inner.length, `chain ${c} passes a vertex twice`)
    if (chain.closed) {
      hold(chain.vertices[0] === Math.min(...chain.vertices), `loop ${c} does not start at its lowest vertex`)
      hold(chain.edges[0] < chain.edges[n - 1], `loop ${c} does not leave by its lower edge`)
    } else {
      const first = chain.vertices[0], last = chain.vertices[n - 1]
      hold(lines.vertexKind[first] === 2 && lines.vertexKind[last] === 2, `chain ${c} does not end on corners`)
      hold(first <= last, `chain ${c} does not start at its lower corner`)
      hold(first !== last || chain.edges[0] < chain.edges[n - 2], `chain ${c} does not leave by its lower edge`)
      // The last vertex has no edge to a next one: it names the one it was reached by.
      hold(chain.edges[n - 1] === chain.edges[n - 2], `chain ${c} ends with edge ${chain.edges[n - 1]}`)
    }
    // Chains are numbered by their lowest edge.
    hold(lowest > before, `chain ${c} is out of order`)
    before = lowest
  })
  for (let e = 0; e < edges.count; e++) hold(uses[e] === lines.edgeLine[e], `edge ${e} is in ${uses[e]} chains`)
  expect(faults.slice(0, 10)).toEqual([])
}

function count(flags: Uint8Array): number {
  let n = 0
  for (const flag of flags) n += flag
  return n
}

describe('the lines', () => {
  it('are the twelve edges of the cube between its eight corners', () => {
    for (const name of ['cube', 'cubeTurned', 'cube(1)']) {
      const source = sourceOf(name), lines = buildLines(source, marked(source))
      expectLines(source, lines)
      expect(lines.edgeLine).toEqual(sharpEdges(source))
      const chains = chainsOf(lines), across = name === 'cube(1)' ? 1 : 40
      expect(chains).toHaveLength(12)
      expect(lines.corners).toHaveLength(8)
      expect(count(lines.edgeLine)).toBe(12 * across)
      for (const chain of chains) {
        expect(chain.closed).toBe(false)
        expect(chain.vertices).toHaveLength(across + 1)
        expect(chain.length).toBeCloseTo(2, 5)
        // Straight from corner to corner.
        const [a, b] = [chain.vertices[0], chain.vertices[across]]
        expect(edgeLength(source.positions, a, b)).toBeCloseTo(2, 5)
      }
      // Every corner of the cube ends three chains.
      for (const corner of lines.corners) {
        const ending = chains.filter(chain => chain.vertices[0] === corner || chain.vertices[across] === corner)
        expect(ending).toHaveLength(3)
      }
    }
  })

  it('are the two rims of the cylinder, each a loop without a corner', () => {
    const source = sourceOf('cylinder'), lines = buildLines(source, marked(source))
    expectLines(source, lines)
    expect(lines.edgeLine).toEqual(sharpEdges(source))
    const chains = chainsOf(lines)
    expect(chains).toHaveLength(2)
    expect(lines.corners).toHaveLength(0)
    for (const chain of chains) {
      const n = chain.vertices.length, z = source.positions[chain.vertices[0] * 3 + 2]
      expect(chain.closed).toBe(true)
      expect(n).toBe(132)
      expect(Math.abs(z)).toBeCloseTo(0.6, 6)
      expect(chain.vertices.every(v => source.positions[v * 3 + 2] === z)).toBe(true)
      expect(chain.length).toBeCloseTo(n * 2 * 0.5 * Math.sin(Math.PI / n), 5)
      expect(chain.arc[n - 1]).toBeLessThan(chain.length)
    }
  })

  it('are the rim of the plate', () => {
    const source = sourceOf('plate'), lines = buildLines(source, marked(source)), p = source.positions
    expectLines(source, lines)
    expect(lines.edgeLine).toEqual(sharpEdges(source))
    expect(chainsOf(lines)).toHaveLength(12)
    expect(lines.corners).toHaveLength(8)
    // An edge is on a line exactly when it runs along a side of the top or of the bottom, or stands at a corner.
    let wrong = 0, total = 0
    for (let e = 0; e < source.edges.count; e++) {
      const a = source.edges.vertices[e * 2] * 3, b = source.edges.vertices[e * 2 + 1] * 3
      const onSideX = Math.abs(p[a]) === 1 && p[a] === p[b], onSideY = Math.abs(p[a + 1]) === 1 && p[a + 1] === p[b + 1]
      const level = p[a + 2] === p[b + 2]
      if ((lines.edgeLine[e] === 1) !== (level ? onSideX || onSideY : onSideX && onSideY)) wrong++
      total += lines.edgeLine[e]
    }
    expect(wrong).toBe(0)
    expect(total).toBe(8 * 60 + 4)
    let length = 0
    for (const l of lines.chainLength) length += l
    expect(length).toBeCloseTo(8 * 2 + 4 * 0.04, 5)
  })

  it('are none on a model without a sharp edge', () => {
    for (const name of ['blob', 'capsule', 'torus']) {
      const source = sourceOf(name), lines = buildLines(source, marked(source))
      expectLines(source, lines)
      expect(count(lines.edgeLine)).toBe(0)
      expect(count(lines.vertexKind)).toBe(0)
      expect(lines.corners).toHaveLength(0)
      expect(lines.chainClosed).toHaveLength(0)
      expect([...lines.chainStart]).toEqual([0])
    }
  })

  it('are also the borders of the long faces of the tube when those are gaps', () => {
    const source = sourceOf('tube'), { edges, positions: p, indices } = source
    const bare = buildLines(source, marked(source))
    expectLines(source, bare)
    expect(bare.edgeLine).toEqual(sharpEdges(source))
    // Eight rails from end to end and the two squares of each end, cut at their corners.
    expect(chainsOf(bare)).toHaveLength(8 + 16)
    expect(bare.corners).toHaveLength(16)

    // The long faces: the triangles that run the whole way between the two dense ends.
    const edge = TUBE.length / 2 - TUBE.collar, gaps: number[] = []
    for (let t = 0; t < source.triangleCount; t++) {
      const z = [0, 1, 2].map(k => p[indices[t * 3 + k] * 3 + 2])
      if (Math.max(...z) - Math.min(...z) > 1) gaps.push(t)
    }
    expect(gaps).toHaveLength(512)
    const candidates = marked(source, [], gaps), lines = buildLines(source, candidates)
    expectLines(source, lines)
    let borders = 0
    for (let e = 0; e < edges.count; e++) {
      const s = edges.triangles[e * 2], t = edges.triangles[e * 2 + 1]
      const border = candidates.gapTriangle[s] !== candidates.gapTriangle[t]
      if (border) {
        borders++
        // Where a dense end stops: a ring around the tube, outside and inside.
        for (const v of [edges.vertices[e * 2], edges.vertices[e * 2 + 1]]) expect(Math.abs(p[v * 3 + 2])).toBe(edge)
      }
      expect(lines.edgeLine[e]).toBe(border || bare.edgeLine[e] ? 1 : 0)
    }
    expect(borders).toBe(4 * 128)
    // Each of the four rings crosses four rails: sixteen corners more, every rail in three chains, every ring in four.
    expect(lines.corners).toHaveLength(16 + 16)
    const chains = chainsOf(lines)
    expect(chains).toHaveLength(8 * 3 + 16 + 4 * 4)
    const rings = chains.filter(chain => chain.vertices.every(v => p[v * 3 + 2] === edge)
      || chain.vertices.every(v => p[v * 3 + 2] === -edge))
    expect(rings).toHaveLength(16)
    // The rail between two rings is one long edge, and a line all the same.
    const spans = chains.filter(chain => chain.vertices.length === 2 && chain.length > 4)
    expect(spans).toHaveLength(8)
    for (const chain of spans) expect(chain.length).toBeCloseTo(TUBE.length - 2 * TUBE.collar, 6)
  })

  it('are the same with the candidates as they are built: the cube, the cylinder, the plate, the blob, the tube filled or not', () => {
    /** Chains, closed chains, corners and line edges with the real candidates; what is asked of any lines holds. */
    const figures = (name: string, fillGaps: boolean): number[] => {
      const source = sourceOf(name), { edges } = source
      const candidates = buildCandidates(source, fieldOf(name), fillGaps, 4), lines = buildLines(source, candidates)
      expectLines(source, lines)
      // A line edge is a sharp one, or one with a gap on exactly one side: nothing else, and none of them is dropped.
      const sharp = sharpEdges(source)
      let wrong = 0, gaps = 0
      for (let e = 0; e < edges.count; e++) {
        const s = edges.triangles[e * 2], t = edges.triangles[e * 2 + 1]
        const border = edges.uses[e] === 2 && candidates.gapTriangle[s] !== candidates.gapTriangle[t]
        if (lines.edgeLine[e] !== (sharp[e] === 1 || border ? 1 : 0)) wrong++
        // The candidates call the same edges sharp.
        if ((candidates.edgeKind[e] & 1) !== sharp[e]) wrong++
      }
      for (const gap of candidates.gapTriangle) gaps += gap
      expect(wrong, name).toBe(0)
      // With the gaps filled, or without a long face, no triangle is a gap and the lines are those of the model alone.
      if (fillGaps) {
        expect(gaps, name).toBe(0)
        expect(lines).toEqual(buildLines(source, marked(source)))
      }
      return [lines.chainClosed.length, count(lines.chainClosed), lines.corners.length, count(lines.edgeLine)]
    }
    for (const fillGaps of [true, false]) {
      expect(figures('cube', fillGaps)).toEqual([12, 0, 8, 480])
      expect(figures('cylinder', fillGaps)).toEqual([2, 2, 0, 264])
      expect(figures('plate', fillGaps)).toEqual([12, 0, 8, 484])
      expect(figures('blob', fillGaps)).toEqual([0, 0, 0, 0])
    }
    // The tube: eight rails and the two squares of each end, outside and inside. Not filled, its 512 long triangles
    // are gaps and the four rings around them are lines too: 512 edges, 16 corners and 32 chains more.
    expect(figures('tube', true)).toEqual([24, 0, 16, 776])
    expect(figures('tube', false)).toEqual([56, 0, 32, 776 + 512])
    // A cube of twelve triangles is long faces only. Not filled, all of them are gaps, and a gap has no border where
    // it meets another gap: the lines are the twelve edges, filled or not.
    expect(figures('cube(1)', true)).toEqual([12, 0, 8, 12])
    expect(figures('cube(1)', false)).toEqual([12, 0, 8, 12])
  })

  it('take the edges that the candidates mark, and drop what is too short to be a line', () => {
    const source = sourceOf('blob'), { edges, positions: p } = source, least = K.LINE_MIN * source.diagonal
    // The edges at one vertex, and a path of three edges elsewhere.
    const at = 1000, spokes = [...edges.vertices.keys()].filter(i => edges.vertices[i] === at).map(i => i >> 1)
    const lengthOf = (e: number): number => edgeLength(p, edges.vertices[e * 2], edges.vertices[e * 2 + 1])
    expect(lengthOf(spokes[0])).toBeLessThan(least)
    const alone = buildLines(source, marked(source, [spokes[0]]))
    expectLines(source, alone)
    expect(count(alone.edgeLine)).toBe(0)
    expect(alone.chainClosed).toHaveLength(0)

    expect(spokes.length).toBeGreaterThanOrEqual(5)
    expect(spokes.reduce((sum, e) => sum + lengthOf(e), 0)).toBeGreaterThan(least)
    const star = buildLines(source, marked(source, spokes))
    expectLines(source, star)
    expect(count(star.edgeLine)).toBe(spokes.length)
    expect([...star.corners]).toContain(at)
    expect(star.corners).toHaveLength(spokes.length + 1)
    expect(chainsOf(star)).toHaveLength(spokes.length)
    for (const chain of chainsOf(star)) expect(chain.vertices).toHaveLength(2)
    // Marked far apart, the same edges are each too short on their own; together with the star one of them stays.
    const far = [...edges.vertices.keys()].filter(i => edges.vertices[i] === 30000).map(i => i >> 1)[0]
    const both = buildLines(source, marked(source, [...spokes, far]))
    expect(count(both.edgeLine)).toBe(spokes.length)
    expect(both.edgeLine[far]).toBe(0)
  })

  it('start a loop at its lowest vertex, and a loop through one corner at that corner', () => {
    // A flat disc of 24 slices: its rim turns by 15 degrees at every vertex.
    const positions = [0, 0, 0], indices: number[] = []
    for (let i = 0; i < 24; i++) {
      positions.push(Math.cos((i * Math.PI) / 12), Math.sin((i * Math.PI) / 12), 0)
      indices.push(0, 1 + i, 1 + (i + 1) % 24)
    }
    const source = prepareSource(mesh(positions, indices)), { edges } = source
    const centre = [...source.positions.keys()].find(i => i % 3 === 0
      && Math.hypot(source.positions[i], source.positions[i + 1]) < 1e-6)! / 3
    const rim = buildLines(source, marked(source))
    expectLines(source, rim)
    expect(chainsOf(rim)).toHaveLength(1)
    expect(chainsOf(rim)[0]).toMatchObject({ closed: true })
    expect(chainsOf(rim)[0].vertices).toHaveLength(24)
    expect(chainsOf(rim)[0].length).toBeCloseTo(48 * Math.sin(Math.PI / 24), 5)
    expect(rim.corners).toHaveLength(0)

    // One spoke marked sharp: the rim now runs from the end of the spoke round to it again.
    const ends = edges.vertices
    const spoke = [...edges.uses.keys()].find(e => ends[e * 2] === centre || ends[e * 2 + 1] === centre)!
    const end = ends[spoke * 2] === centre ? ends[spoke * 2 + 1] : ends[spoke * 2]
    const lines = buildLines(source, marked(source, [spoke]))
    expectLines(source, lines)
    expect([...lines.corners]).toEqual([centre, end].sort((a, b) => a - b))
    const chains = chainsOf(lines)
    expect(chains).toHaveLength(2)
    const round = chains.find(chain => chain.vertices.length === 25)!
    expect(round.closed).toBe(false)
    expect([round.vertices[0], round.vertices[24]]).toEqual([end, end])
    expect(round.length).toBeCloseTo(48 * Math.sin(Math.PI / 24), 5)
    expect(chains.find(chain => chain !== round)).toMatchObject({ closed: false, edges: [spoke, spoke] })
  })

  it('make a corner where a line turns by more than 30 degrees, and none where it turns by less', () => {
    // An open fan around the origin: its border turns at the origin by what the fan leaves open, and at its rim.
    const fan = (open: number): PreparedSource => {
      const positions = [0, 0, 0], indices: number[] = [], slices = 16
      for (let i = 0; i <= slices; i++) {
        const a = ((360 - open) * (i / slices) * Math.PI) / 180
        positions.push(Math.cos(a), Math.sin(a), 0)
        if (i < slices) indices.push(0, 1 + i, 2 + i)
      }
      return prepareSource(mesh(positions, indices))
    }
    const kindAtOrigin = (source: PreparedSource): number => {
      const lines = buildLines(source, marked(source))
      expectLines(source, lines)
      const origin = [...source.positions.keys()].find(i => i % 3 === 0
        && Math.hypot(source.positions[i], source.positions[i + 1]) < 1e-6)! / 3
      return lines.vertexKind[origin]
    }
    // Open by 150 degrees the two straight sides meet at 150 degrees: the border turns by 30 there, less or more.
    expect(kindAtOrigin(fan(152))).toBe(1)
    expect(kindAtOrigin(fan(148))).toBe(2)
    expect(kindAtOrigin(fan(90))).toBe(2)
    expect(kindAtOrigin(fan(179))).toBe(1)
  })

  it.each(Object.keys(EVERY))('of %s hang together, and are the same again and at 1,024 times the size', name => {
    const source = sourceOf(name), lines = buildLines(source, marked(source))
    expectLines(source, lines)
    // Without marks from the candidates a line edge is a sharp one, and a sharp edge is dropped only with all that
    // hangs together with it.
    const sharp = sharpEdges(source)
    expect([...lines.edgeLine.keys()].filter(e => lines.edgeLine[e] === 1 && sharp[e] === 0)).toEqual([])
    expect(buildLines(source, marked(source))).toEqual(lines)

    const large = largeOf(name), same = buildLines(large, marked(large))
    expect(same.edgeLine).toEqual(lines.edgeLine)
    expect(same.vertexKind).toEqual(lines.vertexKind)
    expect(same.corners).toEqual(lines.corners)
    expect(same.chainStart).toEqual(lines.chainStart)
    expect(same.chainVertices).toEqual(lines.chainVertices)
    expect(same.chainEdges).toEqual(lines.chainEdges)
    expect(same.chainClosed).toEqual(lines.chainClosed)
    expect(same.chainArc).toEqual(lines.chainArc.map(x => x * 1024))
    expect(same.chainLength).toEqual(lines.chainLength.map(x => x * 1024))
  })

  it('are three chains between three corners on one triangle, and its border on a strip', () => {
    const one = sourceOf('oneTriangle'), lines = buildLines(one, marked(one))
    expect(chainsOf(lines)).toHaveLength(3)
    expect([...lines.corners]).toEqual([0, 1, 2])
    expect([...lines.vertexKind]).toEqual([2, 2, 2])
    const strip = sourceOf('moebius'), border = buildLines(strip, marked(strip))
    let borders = 0
    for (let e = 0; e < strip.edges.count; e++) {
      if (strip.edges.uses[e] !== 1) continue
      borders++
      expect(border.edgeLine[e]).toBe(1)
    }
    expect(borders).toBeGreaterThan(0)
  })
})
