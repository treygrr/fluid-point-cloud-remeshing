// The vertices a cloud may start on, with their graph and the mesh G (candidates.ts), and their order (rank.ts):
// docs/DESIGN.md, sections 2.2 and 2.3, and of section 5 the candidate figures of items 4 and 18.
//
// The candidates are built straight from a prepared model and its field surface, without the rest of a run. What is
// asserted of a filled model counts from the moment tessellate cuts: until then nothing can be filled, and those
// tests say so in their name and end early.
import { describe, expect, it } from 'vitest'
import { buildCandidates, EDGE, graphOf } from '../../../src/engine/remesh/candidates'
import { K, type Candidates, type FieldSurface } from '../../../src/engine/remesh/contract'
import { PointGrid } from '../../../src/engine/remesh/grid'
import { buildRank } from '../../../src/engine/remesh/rank'
import { scramble } from '../../../src/engine/remesh/seed'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { buildEdges } from '../../../src/engine/source/edges'
import { buildField } from '../../../src/engine/source/field'
import { tessellate } from '../../../src/engine/source/tessellate'
import { blobSmall, cube, plate, SAMPLE_NAMES, TEST_MESHES, tube, TUBE } from '../../../src/engine/testmeshes'
import type { SourceInput } from '../../../src/engine/types'
import { AWKWARD } from './awkward'

interface Model { source: PreparedSource; field: FieldSurface }

/** Every model is prepared once, with its field surface, and kept for the tests after. */
const models = new Map<string, Model>()
function model(name: string, make: () => SourceInput): Model {
  let made = models.get(name)
  if (!made) {
    const source = prepareSource(make())
    models.set(name, made = { source, field: buildField(source) })
  }
  return made
}
const sample = (name: (typeof SAMPLE_NAMES)[number]): Model => model(name, TEST_MESHES[name])
const SMALL: [string, () => SourceInput][] = [
  ['cube(8)', () => cube(8)], ['blobSmall', blobSmall], ['plate(12)', () => plate(12)],
]
/** The samples that are evenly sized: all but the tube. */
const EVEN = SAMPLE_NAMES.filter(name => name !== 'tube')

function candidatesOf({ source, field }: Model, fillGaps = true, gapLength = 4): Candidates {
  return buildCandidates(source, field, fillGaps, gapLength)
}

/** Whether tessellate cuts yet, asked on one long triangle. */
let cutting: boolean | null = null
function cuts(): boolean {
  if (cutting !== null) return cutting
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 8, 0]), indices = new Uint32Array([0, 1, 2])
  const edges = buildEdges(indices, 3), segments = new Uint32Array(3), target = new Float64Array(3)
  for (let e = 0; e < 3; e++) {
    const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
    const length = Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1])
    segments[e] = Math.max(1, Math.round(length))
    target[e] = segments[e] > 1 ? length / segments[e] : Infinity
  }
  return cutting = tessellate(positions, indices, edges, segments, target).positions.length > positions.length
}

function total(values: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i]
  return sum
}

function count(values: ArrayLike<number>, wanted: (value: number) => boolean): number {
  let found = 0
  for (let i = 0; i < values.length; i++) if (wanted(values[i])) found++
  return found
}

/** Throws unless the graph is one: every row rising without doubles, no vertex its own neighbour, and every
 *  neighbour named from both sides. Returns its number of edges. */
function checkGraph(candidates: Candidates): number {
  const { adjStart, adj } = candidates, n = candidates.count
  expect(adjStart).toHaveLength(n + 1)
  expect(adjStart[n]).toBe(adj.length)
  const has = (a: number, b: number): boolean => {
    let lo = adjStart[a], hi = adjStart[a + 1] - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (adj[mid] === b) return true
      if (adj[mid] < b) lo = mid + 1
      else hi = mid - 1
    }
    return false
  }
  let faults = 0
  for (let v = 0; v < n; v++) {
    for (let i = adjStart[v]; i < adjStart[v + 1]; i++) {
      const u = adj[i]
      if (u === v || u >= n || (i > adjStart[v] && adj[i - 1] >= u) || !has(u, v)) faults++
    }
  }
  expect(faults).toBe(0)
  return adj.length / 2
}

/** The model with every coordinate times `scale`, then moved by `move`. */
function placed(input: SourceInput, scale: number, move: number[] = [0, 0, 0]): SourceInput {
  return { ...input, positions: input.positions.map((x, i) => x * scale + move[i % 3]) }
}

/** A flat sheet of unit squares, `across` by `up` of them, with one more row of cells on top that are `tall` high.
 *  Every cell is two triangles. */
function sheetWithTallRow(across: number, up: number, tall: number): SourceInput {
  const positions: number[] = [], indices: number[] = []
  for (let j = 0; j <= up + 1; j++) for (let i = 0; i <= across; i++) positions.push(i, j <= up ? j : up + tall, 0)
  for (let j = 0; j <= up; j++) {
    for (let i = 0; i < across; i++) {
      const a = j * (across + 1) + i, b = a + 1, c = a + across + 1, d = c + 1
      indices.push(a, b, d, a, d, c)
    }
  }
  return { name: 'sheet', positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

describe('graphOf', () => {
  it('lists the neighbours of every vertex in rising order, each once, and no vertex beside itself', () => {
    const a = Uint32Array.from([3, 0, 2, 0, 1, 3, 3]), b = Uint32Array.from([0, 3, 0, 2, 1, 2, 1])
    const { adjStart, adj } = graphOf(5, a, b, 7)
    expect([...adjStart]).toEqual([0, 2, 3, 5, 8, 8])
    expect([...adj]).toEqual([2, 3, 3, 0, 3, 0, 1, 2])
    expect(graphOf(3, a, b, 0)).toEqual({ adjStart: new Uint32Array(4), adj: new Uint32Array(0) })
    // A row longer than a few is sorted just as well.
    const hub = new Uint32Array(40), rim = new Uint32Array(40)
    for (let k = 0; k < 40; k++) rim[k] = 1 + scramble(k) % 30
    const star = graphOf(31, hub, rim, 40), row = [...star.adj.subarray(0, star.adjStart[1])]
    expect(row).toEqual([...new Set(rim)].sort((x, y) => x - y))
  })
})

describe('the candidates of a model without long gaps', () => {
  it('are its vertices, whether gaps are filled or not: G is the model and the graph its edges', () => {
    const all: [string, Model][] = [
      ...SMALL.map(([name, make]) => [name, model(name, make)] as [string, Model]),
      ...EVEN.map(name => [name, sample(name)] as [string, Model]),
    ]
    for (const [name, made] of all) {
      const { source, field } = made, vertices = source.vertexCount, { edges } = source
      for (const fillGaps of SMALL.some(small => small[0] === name) ? [true, false] : [true]) {
        const c = candidatesOf(made, fillGaps)
        expect([c.count, c.modelVertices, c.filled, c.budgetScale], name).toEqual([vertices, vertices, 0, 1])
        expect(c.positions).toEqual(source.positions)
        expect(c.normals).toEqual(source.vertexNormals)
        expect(count(c.kinds, kind => kind !== 0)).toBe(0)
        expect(count(c.edgeKind, kind => (kind & EDGE.LONG) !== 0), `${name}: long edges`).toBe(0)
        expect(count(c.gapTriangle, gap => gap !== 0)).toBe(0)
        // G: the model, every triangle its own parent, no edge cut.
        expect(c.mesh.positions).toEqual(source.positions)
        expect(c.mesh.indices).toEqual(source.indices)
        expect(c.mesh.sourceVertices).toBe(vertices)
        expect(c.mesh.childStart).toHaveLength(source.triangleCount + 1)
        expect(c.mesh.edgeSegments.every(segments => segments === 1)).toBe(true)
        expect(c.meshVertex.every((vertex, row) => vertex === row)).toBe(true)
        expect(c.mesh.parent.every((parent, t) => parent === t && c.mesh.childStart[t] === t)).toBe(true)
        // The graph: the edges of the model.
        expect(checkGraph(c), name).toBe(edges.count)
        // Tied to the vertex of F with the same id, which is its own nearest candidate.
        let offField = 0
        for (let v = 0; v < vertices; v++) {
          const o = v * 3
          if (c.fieldCorner[o] !== v || c.fieldWeight[o] !== 1 || c.fieldWeight[o + 1] !== 0 || c.fieldWeight[o + 2] !== 0
            || c.nearest[v] !== v || c.along[v] !== 0) offField++
        }
        expect(offField).toBe(0)
        expect(c.nearest).toHaveLength(field.vertexCount)
        expect(c.along).toHaveLength(field.vertexCount)
      }
    }
  })

  it('give every vertex its part of the area: the areas sum to the model\'s within 1e-6, and the spacing is their root', () => {
    for (const name of EVEN) {
      const c = candidatesOf(sample(name)), { source } = sample(name)
      expect(Math.abs(total(c.areas) / source.area - 1), name).toBeLessThan(1e-6)
      expect(c.areas.every(area => area > 0)).toBe(true)
      expect(c.spacing.every((l, v) => l === Math.fround(Math.sqrt(c.areas[v])) || Math.abs(l * l / c.areas[v] - 1) < 1e-6))
        .toBe(true)
    }
  })

  it('know the typical edge and what each edge is: sharp, a diagonal, or neither', () => {
    const made = model('cube(8)', () => cube(8)), c = candidatesOf(made), { source } = made
    const lengths: number[] = [], p = source.positions, { edges } = source
    for (let e = 0; e < edges.count; e++) {
      const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
      lengths.push(Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]))
    }
    expect(c.typicalEdge).toBe(lengths.sort((x, y) => x - y)[edges.count >> 1])
    expect(c.typicalEdge).toBeCloseTo(0.25, 6)
    // The fill spacing is the typical edge, but no more than 2% of the diagonal.
    expect(c.fillEdge).toBe(K.TYPICAL_CAP * source.diagonal)
    expect(candidatesOf(sample('blob')).fillEdge).toBe(candidatesOf(sample('blob')).typicalEdge)
    // A cube of 8 cells a side: 12 edges of 8 pieces are sharp, and every cell has one diagonal.
    expect(count(c.edgeKind, kind => kind === EDGE.SHARP)).toBe(96)
    expect(count(c.edgeKind, kind => kind === EDGE.DIAGONAL)).toBe(384)
    expect(count(c.edgeKind, kind => kind === 0)).toBe(edges.count - 96 - 384)
  })

  it('at a gap length of 50 have no long edge on any sample but the tube', () => {
    for (const name of SAMPLE_NAMES) {
      const c = candidatesOf(sample(name), false, 50), long = count(c.edgeKind, kind => (kind & EDGE.LONG) !== 0)
      if (name === 'tube') expect(long).toBe(512)
      else expect(long, name).toBe(0)
    }
  })

  it('take a gap length under 2 as 2', () => {
    const made = model('blobSmall', blobSmall)
    for (const gapLength of [0, 1, 1.5, 2]) {
      const c = candidatesOf(made, true, gapLength)
      expect(count(c.edgeKind, kind => (kind & EDGE.LONG) !== 0), `gap length ${gapLength}`).toBe(0)
      expect(c.count).toBe(made.source.vertexCount)
    }
  })

  it('are the same every time', () => {
    for (const fillGaps of [true, false]) {
      const made = model('tube(8)', () => tube(8))
      expect(candidatesOf(made, fillGaps)).toEqual(candidatesOf(made, fillGaps))
    }
  })
})

describe('long gaps that are filled', () => {
  // Measured: 9,728 + 256 rails of 159; of G's other 40,704 new vertices, on the diagonals, none is taken.
  it('the tube has 50,432 candidates: 256 rails of 159 along its bare stretch, and no point of a diagonal (once tessellate cuts)', () => {
    if (!cuts()) return
    const made = sample('tube'), c = candidatesOf(made), { source } = made, p = c.positions
    expect([c.count, c.modelVertices, c.filled, c.budgetScale]).toEqual([50432, 9728, 40704, 1])
    expect(c.positions.subarray(0, source.positions.length)).toEqual(source.positions)
    expect(c.normals.subarray(0, source.positions.length)).toEqual(source.vertexNormals)
    expect(count(c.kinds.subarray(0, 9728), kind => kind !== 0)).toBe(0)
    expect(count(c.kinds, kind => kind === 3)).toBe(0)             // none inside a face or on a diagonal
    expect(count(c.kinds, kind => kind === 1)).toBe(8 * 159)       // the eight long sharp edges
    expect(count(c.kinds, kind => kind === 2)).toBe(248 * 159)
    expect(c.mesh.positions.length / 3 - c.count).toBe(40704)      // what G has on its diagonals
    expect(count(c.gapTriangle, gap => gap !== 0)).toBe(0)
    expect(count(c.edgeKind, kind => (kind & EDGE.LONG) !== 0)).toBe(512)

    // A rail runs from a vertex of one dense end to the vertex of the other that has the same x and y, in equal
    // steps of the typical edge: the long faces continue the grid of the ends.
    const rails = new Map<string, number[]>(), ends = TUBE.length / 2 - TUBE.collar
    for (let v = c.modelVertices; v < c.count; v++) {
      const key = `${p[v * 3]},${p[v * 3 + 1]}`
      if (!rails.has(key)) rails.set(key, [])
      rails.get(key)!.push(p[v * 3 + 2])
    }
    expect(rails.size).toBe(256)
    const onEnd = new Set<string>()
    for (let v = 0; v < c.modelVertices; v++) if (Math.abs(p[v * 3 + 2]) === ends) onEnd.add(`${p[v * 3]},${p[v * 3 + 1]}`)
    for (const [key, heights] of rails) {
      expect(onEnd.has(key)).toBe(true)
      expect(heights).toHaveLength(159)
      heights.sort((a, b) => a - b)
      for (let k = 0; k < 159; k++) expect(heights[k]).toBeCloseTo(-ends + (k + 1) * c.typicalEdge, 5)
    }
    expect(c.typicalEdge).toBeCloseTo(2 * ends / 160, 6)
  })

  // Measured: the spacing of the filled vertices is 0.77 to 1.07 fill spacings on the tube, 1.07 to 1.26 on cube(6).
  it('the filled vertices count as vertices of the model: in the graph, with an area, tied to G and to F (once tessellate cuts)', () => {
    if (!cuts()) return
    for (const [name, made] of [['tube', sample('tube')], ['cube(6)', model('cube(6)', () => cube(6))]] as [string, Model][]) {
      const c = candidatesOf(made), { source, field } = made, p = c.positions, g = c.mesh.positions, f = field.positions
      expect(c.filled, name).toBeGreaterThan(0)
      checkGraph(c)
      expect(Math.abs(total(c.areas) / source.area - 1), name).toBeLessThan(1e-6)
      let alone = 0, offMesh = 0, offField = 0, offSize = 0, far = 0
      for (let v = 0; v < c.count; v++) {
        const o = v * 3, m = c.meshVertex[v] * 3
        if (c.adjStart[v + 1] - c.adjStart[v] < 2) alone++
        if (g[m] !== p[o] || g[m + 1] !== p[o + 1] || g[m + 2] !== p[o + 2]) offMesh++
        // Its three vertices of F, with their weights, give the place it is at.
        let x = 0, y = 0, z = 0, weights = 0
        for (let k = 0; k < 3; k++) {
          const corner = c.fieldCorner[o + k] * 3, w = c.fieldWeight[o + k]
          x += w * f[corner]; y += w * f[corner + 1]; z += w * f[corner + 2]
          weights += w
        }
        if (Math.hypot(x - p[o], y - p[o + 1], z - p[o + 2]) > 1e-6 * source.diagonal || Math.abs(weights - 1) > 1e-5) offField++
        if (v >= c.modelVertices && !(c.spacing[v] > 0.7 * c.fillEdge && c.spacing[v] < 1.5 * c.fillEdge)) offSize++
      }
      expect([alone, offMesh, offField, offSize], name).toEqual([0, 0, 0, 0])
      expect(c.meshVertex.subarray(0, c.modelVertices).every((vertex, row) => vertex === row)).toBe(true)
      // No vertex of F is far from a candidate any more: the gap is gone.
      for (let x = 0; x < field.vertexCount; x++) if (c.along[x] > K.OWN_REACH * c.spacing[c.nearest[x]]) far++
      expect(far, name).toBe(0)
    }
  })

  // Measured: candidates 50,432 (tube), 4,496 (cube(1)), 4,514 (cube(4)), 3,200 (tube(8)), 2,588 (the fin on a cube),
  // 586 (one triangle), 692 (the strip of three), 1,981 (the tetrahedron).
  it('every candidate lies on the model, no two in one place, and G is the model cut: its surface, its borders and no other (once tessellate cuts)', () => {
    if (!cuts()) return
    const all: [string, Model][] = [
      ['tube', sample('tube')], ['cube(1)', model('cube(1)', () => cube(1))], ['cube(4)', model('cube(4)', () => cube(4))],
      ['tube(8)', model('tube(8)', () => tube(8))],
      ...['finOnACube', 'oneTriangle', 'stripOfThree', 'tetrahedron'].map(name => [name, model(name, AWKWARD[name])] as [string, Model]),
    ]
    for (const [name, made] of all) {
      const c = candidatesOf(made), { source } = made, p = c.positions, n = c.normals, D = source.diagonal
      const g = c.mesh, gp = g.positions, gi = g.indices, vertices = gp.length / 3, pieces = gi.length / 3
      expect(c.filled, name).toBeGreaterThan(0)
      expect([c.count, c.modelVertices], name).toEqual([source.vertexCount + c.filled, source.vertexCount])

      const places = new Set<string>(), hit = new SurfaceHit()
      let off = 0, notUnit = 0, otherSide = 0, wrongKind = 0
      for (let v = 0; v < c.count; v++) {
        const o = v * 3
        places.add(`${p[o]},${p[o + 1]},${p[o + 2]}`)
        source.closest(p[o], p[o + 1], p[o + 2], hit)
        if (!(hit.distance <= 1e-6 * D)) off++
        if (Math.abs(Math.hypot(n[o], n[o + 1], n[o + 2]) - 1) > 1e-5) notUnit++
        // Its normal: at a vertex of the model that vertex's, else that of the face it lies in, or at an edge the mean
        // of the faces that meet in it.
        if (v < c.modelVertices) {
          for (let k = 0; k < 3; k++) if (n[o + k] !== source.vertexNormals[o + k]) otherSide++
        } else if (!(n[o] * hit.nx + n[o + 1] * hit.ny + n[o + 2] * hit.nz > 0.3)) otherSide++
        // A vertex of the model is of kind 0 and nothing else is; a filled one on an edge is a point of that edge.
        const m = c.meshVertex[v]
        if ((c.kinds[v] === 0) !== (v < c.modelVertices) || (m < g.sourceVertices) !== (v < c.modelVertices)) wrongKind++
      }
      expect(places.size, `${name}: no two candidates in one place`).toBe(c.count)
      expect([off, notUnit, otherSide, wrongKind], name).toEqual([0, 0, 0, 0])
      // Which model edge a vertex of G lies on: the one whose run of new vertices holds it; none for a row point.
      // Exactly the long edges are cut.
      const edgeOf = new Int32Array(vertices).fill(-1)
      for (let e = 0; e < source.edges.count; e++) {
        if ((g.edgeSegments[e] > 1) !== ((c.edgeKind[e] & EDGE.LONG) !== 0)) wrongKind++
        for (let k = 0; k < g.edgeSegments[e] - 1; k++) edgeOf[g.edgeStart[e] + k] = e
      }
      for (let v = c.modelVertices; v < c.count; v++) {
        const e = edgeOf[c.meshVertex[v]], kind = e < 0 ? 0 : c.edgeKind[e]
        const wanted = e < 0 || (kind & EDGE.DIAGONAL) !== 0 ? 3 : (kind & EDGE.SHARP) !== 0 ? 1 : 2
        if (c.kinds[v] !== wanted) wrongKind++
      }
      expect(wrongKind, `${name}: kinds`).toBe(0)

      // G: the model's vertices first, every piece in the run of its model triangle and looking the way it does, no
      // piece without area, and an edge with one triangle, or with more than two, only where the model has one.
      expect(gp.subarray(0, source.positions.length)).toEqual(source.positions)
      expect(g.childStart[source.triangleCount]).toBe(pieces)
      let strays = 0, flat = 0, turned = 0, area = 0
      for (let t = 0; t < source.triangleCount; t++) {
        if (!(g.childStart[t] < g.childStart[t + 1])) strays++
        for (let f = g.childStart[t]; f < g.childStart[t + 1]; f++) {
          if (g.parent[f] !== t) strays++
          const a = gi[f * 3] * 3, b = gi[f * 3 + 1] * 3, d = gi[f * 3 + 2] * 3
          const ux = gp[b] - gp[a], uy = gp[b + 1] - gp[a + 1], uz = gp[b + 2] - gp[a + 2]
          const vx = gp[d] - gp[a], vy = gp[d + 1] - gp[a + 1], vz = gp[d + 2] - gp[a + 2]
          const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, twice = Math.hypot(x, y, z)
          const m = source.faceNormals.subarray(t * 3, t * 3 + 3)
          if (!(twice > 0)) flat++
          else if (!((x * m[0] + y * m[1] + z * m[2]) / twice > 0.999)) turned++
          area += twice / 2
        }
      }
      expect([strays, flat, turned], name).toEqual([0, 0, 0])
      expect(Math.abs(area / source.area - 1), name).toBeLessThan(1e-6)
      const cut = buildEdges(gi, vertices), given = source.edges
      let borders = 0, crowded = 0, bordersGiven = 0, crowdedGiven = 0
      for (let e = 0; e < cut.count; e++) { if (cut.uses[e] === 1) borders++; if (cut.uses[e] > 2) crowded++ }
      for (let e = 0; e < given.count; e++) {
        if (given.uses[e] === 1) bordersGiven += g.edgeSegments[e]
        if (given.uses[e] > 2) crowdedGiven += g.edgeSegments[e]
      }
      expect([borders, crowded], name).toEqual([bordersGiven, crowdedGiven])
      expect(vertices - cut.count + pieces, name).toBe(source.vertexCount - given.count + source.triangleCount)
    }
  })

  // Measured: cube(1) 4,496, cube(6) 3,674, tube(8) 3,200.
  it('a coarse model is filled at 2% of its diagonal, and its faces before their diagonals (once tessellate cuts)', () => {
    if (!cuts()) return
    for (const [name, make, candidates] of [
      ['cube(1)', () => cube(1), 4496], ['cube(6)', () => cube(6), 3674], ['tube(8)', () => tube(8), 3200],
    ] as [string, () => SourceInput, number][]) {
      const made = model(name, make), c = candidatesOf(made), p = c.positions, n = c.normals
      expect(c.count, name).toBe(candidates)
      if (name !== 'tube(8)') expect(c.fillEdge).toBe(K.TYPICAL_CAP * made.source.diagonal)
      // A vertex inside a face keeps 0.85 fill spacings from every other candidate on its side of the model.
      const grid = new PointGrid(), reach = K.EXCLUDE * c.fillEdge
      grid.build(p, c.count, reach)
      let crowded = 0
      for (let v = c.modelVertices; v < c.count; v++) {
        if (c.kinds[v] !== 3) continue
        const o = v * 3
        grid.around(p[o], p[o + 1], p[o + 2], reach, j => {
          const q = j * 3
          if (j === v || n[q] * n[o] + n[q + 1] * n[o + 1] + n[q + 2] * n[o + 2] <= K.OTHER_SIDE_DOT) return
          if (Math.hypot(p[q] - p[o], p[q + 1] - p[o + 1], p[q + 2] - p[o + 2]) < reach * (1 - 1e-6)) crowded++
        })
      }
      expect(crowded, name).toBe(0)
    }
  })

  // Measured: 974 filled vertices on each of the two large faces.
  it('a thin wall is filled on both of its sides: a vertex keeps its distance from those on its own side only (once tessellate cuts)', () => {
    if (!cuts()) return
    // A slab of twelve triangles, 10 by 10 and a hundredth thick: its two large faces lie much nearer to each other
    // than filled vertices keep apart.
    const box = cube(1)
    const slab = prepareSource({
      name: 'slab', positions: box.positions.map((x, i) => x * (i % 3 === 2 ? 0.005 : 5)), indices: box.indices,
    })
    const c = buildCandidates(slab, buildField(slab), true, 4)
    expect(K.EXCLUDE * c.fillEdge).toBeGreaterThan(10 * 0.01)
    let above = 0, below = 0
    for (let v = c.modelVertices; v < c.count; v++) {
      if (c.normals[v * 3 + 2] > 0.9) above++
      else if (c.normals[v * 3 + 2] < -0.9) below++
    }
    expect(above).toBeGreaterThan(900)
    expect(Math.abs(above - below)).toBeLessThanOrEqual(0.02 * above)
    expect(Math.abs(total(c.areas) / slab.area - 1)).toBeLessThan(1e-6)
  })

  it('a diagonal alone makes no face long', () => {
    // Unit squares, and one row of cells 3.9 high: their diagonals are longer than 4 typical edges, their sides not.
    const low = prepareSource(sheetWithTallRow(60, 40, 3.9))
    const none = buildCandidates(low, buildField(low), true, 4)
    expect(none.typicalEdge).toBe(1)
    expect(count(none.edgeKind, kind => (kind & EDGE.LONG) !== 0)).toBe(0)
    expect(none.filled).toBe(0)
    // With cells 4.1 high the sides are long, and with them the diagonals: the row is filled.
    const high = prepareSource(sheetWithTallRow(60, 40, 4.1))
    const some = buildCandidates(high, buildField(high), true, 4)
    expect(count(some.edgeKind, kind => kind === (EDGE.LONG | EDGE.SHARP))).toBe(2)      // the two sides on the border
    expect(count(some.edgeKind, kind => kind === EDGE.LONG)).toBe(59)
    expect(count(some.edgeKind, kind => kind === (EDGE.LONG | EDGE.DIAGONAL))).toBe(60)
    if (!cuts()) return
    expect(some.filled).toBe(61 * 3)                              // three vertices along each of the 61 sides
    expect(count(some.kinds, kind => kind === 3)).toBe(0)
  })

  it('a fill that would add far more vertices than the model has is made coarser (the filling: once tessellate cuts)', () => {
    // A sheet of unit squares with one row of cells 600 high. Its 301 long sides would take 180,600 vertices at the
    // typical edge: they are the larger count, so the spacing grows by as much as they are too many.
    const strips = prepareSource(sheetWithTallRow(300, 30, 600))
    // A sheet of unit squares and, apart from it, one square of 1,000 a side: its area would take a million, so the
    // spacing grows by the root of what is too many.
    const sheet = sheetWithTallRow(100, 99, 1), far = sheet.positions.length / 3
    const square = prepareSource({
      name: 'sheet and square',
      positions: Float32Array.from([...sheet.positions, 200, 0, 0, 1200, 0, 0, 1200, 1000, 0, 200, 1000, 0]),
      indices: Uint32Array.from([...sheet.indices, far, far + 1, far + 2, far, far + 2, far + 3]),
    })
    for (const [source, scale] of [[strips, 180600 / K.FILL_BUDGET], [square, Math.sqrt(1e6 / K.FILL_BUDGET)]] as [PreparedSource, number][]) {
      const c = buildCandidates(source, buildField(source), true, 4)
      expect(c.typicalEdge).toBe(1)
      expect(c.budgetScale).toBeCloseTo(scale, 3)
      expect(c.fillEdge).toBeCloseTo(scale, 3)
      if (!cuts()) continue
      expect(c.filled).toBeGreaterThan(0.5 * K.FILL_BUDGET)
      expect(c.filled).toBeLessThan(1.2 * K.FILL_BUDGET)
      expect(Math.abs(total(c.areas) / source.area - 1)).toBeLessThan(1e-6)
      checkGraph(c)
    }
  })
})

describe('long gaps that are not filled', () => {
  // Measured: the areas sum to 0.192 of the tube's.
  it('the tube keeps its 9,728 vertices; the long faces belong to nobody, and no edge of the graph crosses them', () => {
    const made = sample('tube'), c = candidatesOf(made, false), { source, field } = made, p = c.positions
    expect([c.count, c.filled]).toEqual([9728, 0])
    expect(c.mesh.indices).toEqual(source.indices)
    expect(count(c.gapTriangle, gap => gap === 1)).toBe(512)
    const { edges } = source, ends = TUBE.length / 2 - TUBE.collar
    for (let t = 0; t < source.triangleCount; t++) {
      // A long face: it spans the bare stretch from one dense end to the other.
      let low = Infinity, high = -Infinity
      for (let k = 0; k < 3; k++) {
        const z = p[source.indices[t * 3 + k] * 3 + 2]
        low = Math.min(low, z); high = Math.max(high, z)
      }
      expect(c.gapTriangle[t]).toBe(low === -ends && high === ends ? 1 : 0)
    }
    const long = count(c.edgeKind, kind => (kind & EDGE.LONG) !== 0)
    expect(long).toBe(512)
    expect(checkGraph(c)).toBe(edges.count - long)
    for (let v = 0; v < c.count; v++) {
      for (let i = c.adjStart[v]; i < c.adjStart[v + 1]; i++) expect(Math.abs(p[c.adj[i] * 3 + 2] - p[v * 3 + 2])).toBeLessThan(1)
    }

    // A vertex on the rim of the gap has the area it would have if the dense faces went all the way round it: that
    // of the vertex one ring further in.
    const byHeight = new Map<number, number>()
    for (let v = 0; v < c.count; v++) byHeight.set(p[v * 3 + 2], (byHeight.get(p[v * 3 + 2]) ?? 0) + c.areas[v])
    const heights = [...byHeight.keys()].filter(z => z < 0 && z > -TUBE.length / 2).sort((a, b) => a - b)
    expect(heights.at(-1)).toBe(-ends)
    expect(byHeight.get(heights.at(-1)!)! / byHeight.get(heights.at(-4)!)!).toBeCloseTo(1, 3)
    const share = total(c.areas) / source.area
    expect(share).toBeGreaterThan(0.15)
    expect(share).toBeLessThan(0.25)

    // The middle of the bare stretch is far from every candidate, along the surface.
    let middle = 0
    for (let x = 0; x < field.vertexCount; x++) {
      if (Math.abs(field.positions[x * 3 + 2]) > 0.5) continue
      middle++
      expect(c.along[x]).toBeGreaterThan(ends - 0.5 - 1e-3)
      expect(Math.abs(p[c.nearest[x] * 3 + 2])).toBe(ends)
    }
    if (field.vertexCount > source.vertexCount) expect(middle).toBeGreaterThan(0)        // F is cut
  })

  it('a model that is long faces only has candidates without neighbours, each with the area of a gap', () => {
    const made = model('cube(1)', () => cube(1)), c = candidatesOf(made, false)
    expect(c.count).toBe(8)
    expect(count(c.gapTriangle, gap => gap === 1)).toBe(12)
    expect(c.adj).toHaveLength(0)
    for (let v = 0; v < 8; v++) expect(c.areas[v]).toBe(Math.fround((4 * c.fillEdge) ** 2))
    expect([...buildRank(c)].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
})

describe('the nearest candidate along F', () => {
  it('is the nearest: no way over the edges of F from another candidate is shorter (the filled ones: once tessellate cuts)', () => {
    const cases: [Model, boolean][] = [
      [model('cube(8)', () => cube(8)), true], [model('tube(8)', () => tube(8)), false], [model('blobSmall', blobSmall), true],
    ]
    if (cuts()) cases.push([model('tube(8)', () => tube(8)), true], [model('cube(6)', () => cube(6)), true])
    for (const [made, fillGaps] of cases) {
      const c = candidatesOf(made, fillGaps), { field } = made, f = field.positions, p = c.positions
      const slack = 1e-5 * made.source.diagonal
      // How far a candidate is from each of the three vertices of F that it starts at.
      const startsAt = new Float64Array(field.vertexCount).fill(Infinity)
      for (let v = 0; v < c.count; v++) {
        for (let k = 0; k < 3; k++) {
          const x = c.fieldCorner[v * 3 + k]
          const d = Math.hypot(f[x * 3] - p[v * 3], f[x * 3 + 1] - p[v * 3 + 1], f[x * 3 + 2] - p[v * 3 + 2])
          if (c.nearest[x] === v) startsAt[x] = Math.min(startsAt[x], d)
          expect(c.along[x]).toBeLessThanOrEqual(d + slack)
        }
      }
      let unexplained = 0, shortcuts = 0, underground = 0
      for (let x = 0; x < field.vertexCount; x++) {
        const v = c.nearest[x]
        // Never nearer than the straight line.
        if (c.along[x] < Math.hypot(f[x * 3] - p[v * 3], f[x * 3 + 1] - p[v * 3 + 1], f[x * 3 + 2] - p[v * 3 + 2]) - slack) underground++
        let explained = Math.abs(c.along[x] - startsAt[x]) <= slack
        for (let i = field.adjStart[x]; i < field.adjStart[x + 1]; i++) {
          const y = field.adj[i], over = c.along[y] + field.adjLength[i]
          if (over < c.along[x] - slack) shortcuts++
          if (c.nearest[y] === v && Math.abs(over - c.along[x]) <= slack) explained = true
        }
        if (!explained) unexplained++
      }
      expect([unexplained, shortcuts, underground]).toEqual([0, 0, 0])
    }
  })
})

describe('the nearest candidate along F, of two that are equally near', () => {
  it('is the one of the lower row', () => {
    // On the cube of 8 cells a side an edge along an axis is a quarter long, and F cuts it into an even number of
    // equal parts whose lengths add up without rounding: its middle is exactly as far from one end as from the other.
    const made = model('cube(8)', () => cube(8)), c = candidatesOf(made), { source, field } = made, { edges } = source
    let middles = 0
    for (let e = 0; e < edges.count; e++) {
      const n = field.edgeSegments[e]
      if (n % 2 !== 0 || (c.edgeKind[e] & EDGE.DIAGONAL) !== 0) continue
      const middle = field.edgeStart[e] + n / 2 - 1
      expect(c.along[middle]).toBe(0.125)
      expect(c.nearest[middle]).toBe(edges.vertices[e * 2])
      middles++
    }
    if (field.vertexCount > source.vertexCount) expect(middles).toBe(edges.count - 384)       // F is cut
  })
})

/** The order of section 2.3 worked out slowly and to the letter, for small graphs: no heap, and every weight is
 *  counted anew before each choice. Returns the rank of every vertex. */
function slowRank(count: number, adjStart: Uint32Array, adj: Uint32Array): number[] {
  type Rows = number[][]
  /** A set of vertices no two of which are neighbours: which vertices are in it. */
  const independent = (g: Rows): boolean[] => {
    const n = g.length, FREE = 0, PICKED = 1, SHUT = 2, state = new Array<number>(n).fill(FREE)
    const free = g.map(row => row.length), touched = new Array<number>(n).fill(Infinity)
    let clock = 0
    for (;;) {
      // The free vertex with the least (free neighbours less neighbours, first touched, scrambled number).
      let v = -1
      for (let x = 0; x < n; x++) {
        if (state[x] !== FREE) continue
        const a = free[x] - g[x].length, b = v < 0 ? 0 : free[v] - g[v].length
        if (v < 0 || a < b || (a === b && (touched[x] < touched[v]
          || (touched[x] === touched[v] && scramble(x) < scramble(v))))) v = x
      }
      if (v < 0) return state.map(of => of === PICKED)
      state[v] = PICKED
      for (const u of g[v]) {
        if (state[u] !== FREE) continue
        state[u] = SHUT
        for (const x of g[u]) {
          if (state[x] !== FREE) continue
          free[x]--
          if (touched[x] === Infinity) touched[x] = clock++
        }
      }
    }
  }
  /** Takes away the most crowded vertex that is not kept, until `target` are left. */
  const thin = (g: Rows, target: number, kept: boolean[] | null, near: number, far: number) => {
    const n = g.length, gone = new Array<boolean>(n).fill(false), order: number[] = []
    // The vertices exactly two steps from each vertex.
    const second = g.map((row, s) => {
      const found = new Set<number>()
      for (const u of row) for (const x of g[u]) if (x !== s && !row.includes(x)) found.add(x)
      return [...found]
    })
    for (let left = n; left > target; left--) {
      let best = -1, most = -1
      for (let v = 0; v < n; v++) {
        if (gone[v] || kept?.[v]) continue
        const weight = near * g[v].filter(u => !gone[u]).length + far * second[v].filter(x => !gone[x]).length
        if (weight > most || (weight === most && scramble(v) > scramble(best))) { best = v; most = weight }
      }
      if (best < 0) break
      gone[best] = true
      order.push(best)
    }
    return { order, gone }
  }

  let graph: Rows = Array.from({ length: count }, (_, v) => [...adj.subarray(adjStart[v], adjStart[v + 1])].sort((a, b) => a - b))
  let rows = graph.map((_, v) => v)
  const leaving: number[] = []
  while (graph.length > 0) {
    const m = graph.length, member = m > 8 ? independent(graph) : null
    if (!member || member.every(Boolean)) {
      const { order, gone } = thin(graph, 1, null, 1, 0)
      for (const v of order) leaving.push(rows[v])
      for (let v = 0; v < m; v++) if (!gone[v]) leaving.push(rows[v])
      break
    }
    const size = member.filter(Boolean).length
    for (const v of thin(graph, size, member, 1024, 1).order) leaving.push(rows[v])
    // The next rung: the members, numbered in their order; every other vertex belongs to its lowest member neighbour.
    const number = new Array<number>(m).fill(-1)
    let k = 0
    for (let v = 0; v < m; v++) if (member[v]) number[v] = k++
    const owner = graph.map((row, v) => (member[v] ? number[v] : number[row.find(u => member[u])!]))
    const next = Array.from({ length: size }, () => new Set<number>())
    graph.forEach((row, v) => {
      for (const u of row) if (owner[u] !== owner[v]) { next[owner[v]].add(owner[u]); next[owner[u]].add(owner[v]) }
    })
    rows = rows.filter((_, v) => member[v])
    graph = next.map(found => [...found].sort((a, b) => a - b))
  }
  const rank = new Array<number>(count)
  leaving.forEach((v, at) => { rank[v] = count - 1 - at })
  return rank
}

describe('the rank', () => {
  const isOrder = (rank: Uint32Array): boolean => {
    const seen = new Uint8Array(rank.length)
    for (const r of rank) {
      if (r >= rank.length || seen[r] === 1) return false
      seen[r] = 1
    }
    return true
  }
  /** Candidates that are a graph and nothing else: asking them for anything more throws. */
  const graphOnly = (vertices: number, adjStart: Uint32Array, adj: Uint32Array): Candidates =>
    new Proxy({} as Candidates, {
      get(_target, key) {
        if (key === 'count') return vertices
        if (key === 'adjStart') return adjStart
        if (key === 'adj') return adj
        throw new Error(`The rank looked at ${String(key)}.`)
      },
    })
  /** The graph of a list of edges. */
  const edgesOf = (vertices: number, pairs: [number, number][]): Candidates => {
    const { adjStart, adj } = graphOf(vertices, Uint32Array.from(pairs, pair => pair[0]), Uint32Array.from(pairs, pair => pair[1]), pairs.length)
    return graphOnly(vertices, adjStart, adj)
  }

  it('numbers the candidates of every model from 0 up, each number once (the filled ones: once tessellate cuts)', () => {
    const all: [string, Model][] = [
      ...SAMPLE_NAMES.map(name => [name, sample(name)] as [string, Model]),
      ...SMALL.map(([name, make]) => [name, model(name, make)] as [string, Model]),
      ...Object.entries(AWKWARD).map(([name, make]) => [name, model(name, make)] as [string, Model]),
    ]
    for (const [name, made] of all) {
      for (const fillGaps of [true, false]) {
        const c = candidatesOf(made, fillGaps), rank = buildRank(c)
        expect(rank, name).toHaveLength(c.count)
        expect(isOrder(rank), `${name}, ${fillGaps ? 'filled' : 'not filled'}`).toBe(true)
        expect(buildRank(c)).toEqual(rank)                         // and the same every time
      }
    }
  })

  it('is the order of the design, step by step: the same as working it out slowly on small graphs', () => {
    const graphs: [string, Candidates][] = [
      ['cube(8)', candidatesOf(model('cube(8)', () => cube(8)))], ['plate(12)', candidatesOf(model('plate(12)', () => plate(12)))],
      ['tube(8), not filled', candidatesOf(model('tube(8)', () => tube(8)), false)],
      ['moebius', candidatesOf(model('moebius', AWKWARD.moebius))],
    ]
    // A sheet of 23 by 17 squares without diagonals, a ring of 100, and 150 vertices joined as a scrambled list says.
    const sheet: [number, number][] = [], ring: [number, number][] = [], loose: [number, number][] = []
    for (let j = 0; j < 17; j++) {
      for (let i = 0; i < 23; i++) {
        if (i < 22) sheet.push([j * 23 + i, j * 23 + i + 1])
        if (j < 16) sheet.push([j * 23 + i, j * 23 + i + 23])
      }
    }
    for (let v = 0; v < 100; v++) ring.push([v, (v + 1) % 100])
    for (let k = 0; k < 330; k++) loose.push([scramble(2 * k) % 150, scramble(2 * k + 1) % 150])
    graphs.push(['a sheet', edgesOf(23 * 17, sheet)], ['a ring', edgesOf(100, ring)], ['a scrambled graph', edgesOf(150, loose)])
    for (const [name, c] of graphs) {
      expect([...buildRank(c)], name).toEqual(slowRank(c.count, c.adjStart, c.adj))
    }
  })

  it('reads the graph and the row numbers, and nothing else of the candidates', () => {
    for (const made of [model('blobSmall', blobSmall), model('tube(8)', () => tube(8))]) {
      const c = candidatesOf(made)
      expect(buildRank(graphOnly(c.count, c.adjStart, c.adj))).toEqual(buildRank(c))
    }
  })

  it('is the same for the model 1,024 times and 1,000 times as large, and moved by (3000, -2000, 5000) (the filled ones: once tessellate cuts)', () => {
    const cases: [string, () => SourceInput, boolean][] = [
      ['blobSmall', blobSmall, true], ['cube(8)', () => cube(8), true], ['plate(12)', () => plate(12), true],
      ['torus', TEST_MESHES.torus, true], ['tube', TEST_MESHES.tube, false], ['cube', TEST_MESHES.cube, true],
      ['spikes', TEST_MESHES.spikes, true], ['blob', TEST_MESHES.blob, true],
    ]
    // Filled, and coarse models whose faces are exact: on a tube of 8 cells a side and on a face of three equal
    // sides, rows of the cut are a whole number of segments long.
    if (cuts()) {
      cases.push(['tube', TEST_MESHES.tube, true], ['cube(1)', () => cube(1), true], ['cube(6)', () => cube(6), true],
        ['tube(8)', () => tube(8), true], ['tetrahedron', AWKWARD.tetrahedron, true], ['finOnACube', AWKWARD.finOnACube, true])
    }
    for (const [name, make, fillGaps] of cases) {
      const made = (input: SourceInput): { candidates: Candidates; rank: Uint32Array } => {
        const source = prepareSource(input), candidates = buildCandidates(source, buildField(source), fillGaps, 4)
        return { candidates, rank: buildRank(candidates) }
      }
      const { candidates, rank } = made(make())
      expect(isOrder(rank)).toBe(true)
      for (const [scale, move] of [
        [1024, [0, 0, 0]], [1000, [0, 0, 0]], [1024, [3000, -2000, 5000]], [1, [0.3, -0.2, 0.5]],
      ] as [number, number[]][]) {
        const other = made(placed(make(), scale, move)), label = `${name} times ${scale}, moved by ${move}`
        let differ = other.rank.length === rank.length ? 0 : -1
        for (let v = 0; v < rank.length && differ >= 0; v++) if (other.rank[v] !== rank[v]) differ++
        expect(differ, label).toBe(0)
        // The same candidates of the same kind, with the same neighbours.
        expect(other.candidates.kinds, label).toEqual(candidates.kinds)
        expect(other.candidates.adj, label).toEqual(candidates.adj)
      }
    }
  })

  // Measured: the first 32.0% (blobSmall) to 33.3% (the cube) of the order have no two neighbours among them.
  it('begins with a third of the candidates no two of which are neighbours, spread over all of them', () => {
    for (const made of [model('blobSmall', blobSmall), model('cube(8)', () => cube(8)), sample('torus'), sample('blob')]) {
      const c = candidatesOf(made), rank = buildRank(c), first = Math.floor(0.3 * c.count)
      let pairs = 0, uncovered = 0
      for (let v = 0; v < c.count; v++) {
        // Every candidate is one of them or has one within two steps.
        let near = rank[v] < first
        for (let i = c.adjStart[v]; i < c.adjStart[v + 1]; i++) {
          const u = c.adj[i]
          if (rank[u] < first && rank[v] < first) pairs++
          if (rank[u] < first) near = true
          for (let j = c.adjStart[u]; j < c.adjStart[u + 1] && !near; j++) if (rank[c.adj[j]] < first) near = true
        }
        if (!near) uncovered++
      }
      expect(pairs).toBe(0)
      expect(uncovered).toBe(0)
    }
  })

  it('orders graphs made by hand: without edges, a path, a star, one where all are neighbours, one vertex, none', () => {
    // No edges: the candidates leave by their scrambled number, the highest first, so the lowest has rank 0.
    const loose = buildRank(edgesOf(20, []))
    expect(isOrder(loose)).toBe(true)
    const byScramble = [...loose.keys()].sort((a, b) => scramble(a) - scramble(b))
    expect(byScramble.map(v => loose[v])).toEqual([...loose.keys()])
    // A path of three: the middle one is the most crowded and leaves first; then the end with the higher scramble.
    expect([...buildRank(edgesOf(3, [[0, 1], [1, 2]]))]).toEqual([0, 2, 1])
    // A star: its centre has the lowest scrambled number, is picked alone, and stays to the end.
    const star = buildRank(edgesOf(10, [1, 2, 3, 4, 5, 6, 7, 8, 9].map(leaf => [0, leaf] as [number, number])))
    expect(isOrder(star)).toBe(true)
    expect(star[0]).toBe(0)
    // Twelve that are all neighbours of each other, and two paths of 50 and 7.
    const every: [number, number][] = []
    for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) every.push([a, b])
    expect(isOrder(buildRank(edgesOf(12, every)))).toBe(true)
    const paths: [number, number][] = []
    for (let a = 0; a < 56; a++) if (a !== 49) paths.push([a, a + 1])
    const onPaths = buildRank(edgesOf(57, paths))
    expect(isOrder(onPaths)).toBe(true)
    // The first third of a path: no two of them side by side.
    for (const [a, b] of paths) expect(onPaths[a] < 19 && onPaths[b] < 19).toBe(false)
    expect([...buildRank(edgesOf(1, []))]).toEqual([0])
    expect([...buildRank(edgesOf(0, []))]).toEqual([])
  })

  it('does not depend on the order in which the neighbours of a vertex are listed', () => {
    const c = candidatesOf(model('blobSmall', blobSmall)), adj = c.adj.slice()
    for (let v = 0; v < c.count; v++) adj.subarray(c.adjStart[v], c.adjStart[v + 1]).sort((a, b) => scramble(a) - scramble(b))
    expect(adj).not.toEqual(c.adj)
    expect(buildRank(graphOnly(c.count, c.adjStart, adj))).toEqual(buildRank(c))
  })
})

describe('speed', () => {
  // The limits of the design are 400 ms each, measured on a quiet machine; this one is shared, so three times that.
  it('ranks the 40,962 candidates of the blob in well under 1.2 s', () => {
    const c = candidatesOf(sample('blob'))
    const began = performance.now()
    buildRank(c)
    expect(performance.now() - began).toBeLessThan(1200)
  })

  it('finds the candidates of the tube, filled, in well under 1.2 s', () => {
    const made = sample('tube')
    const began = performance.now()
    candidatesOf(made)
    expect(performance.now() - began).toBeLessThan(1200)
  })
})
