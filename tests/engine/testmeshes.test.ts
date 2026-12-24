import { describe, expect, it } from 'vitest'
import {
  BLOB_NOSE, CUBE_TURN, SAMPLE_NAMES, SPIKE, TEST_MESHES, TUBE, blobSmall, cube, cubeTurned, type SampleName,
} from '../../src/engine/testmeshes'
import type { SourceInput } from '../../src/engine/types'

/** `long`: the mesh has long, thin triangles on purpose, so it is not asked to be evenly sized. */
interface Expected { triangles: [number, number]; euler: number; closed: boolean; volume?: number; long?: boolean }

const EXPECTED: Record<SampleName, Expected> = {
  blob: { triangles: [75000, 85000], euler: 2, closed: true },
  cube: { triangles: [18000, 20000], euler: 2, closed: true, volume: 8 },
  cubeTurned: { triangles: [18000, 20000], euler: 2, closed: true, volume: 8 },
  capsule: { triangles: [30000, 50000], euler: 2, closed: true, volume: Math.PI * (0.25 * 2 + 0.5 / 3) },
  cylinder: { triangles: [15000, 25000], euler: 2, closed: true, volume: Math.PI * 0.25 * 1.2 },
  torus: { triangles: [15000, 25000], euler: 0, closed: true, volume: 2 * Math.PI ** 2 * 0.16 },
  plate: { triangles: [10000, 20000], euler: 2, closed: true, volume: 0.16 },
  spikes: { triangles: [30000, 50000], euler: 1, closed: false },
  tube: { triangles: [15000, 25000], euler: 0, closed: true, volume: (1 - 0.49) * 6, long: true },
}

/** Everything the tests ask about a mesh. Directed edges are counted, so a flipped triangle is found as well. */
function inspect({ positions: p, indices }: SourceInput) {
  const vertices = p.length / 3, triangles = indices.length / 3
  const directed = new Set<number>()
  const used = new Uint8Array(vertices), places = new Set<string>()
  const areas = new Float64Array(triangles)
  let repeated = 0, volume = 0, minHeight = Infinity
  // Triangles around each vertex, joined over shared edges: more than one group is a pinched vertex.
  const link = new Map<number, number>()        // corner (vertex, incoming) to outgoing
  const corners = new Uint32Array(vertices)
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = indices.subarray(t * 3, t * 3 + 3)
    for (const [u, v, w] of [[a, b, c], [b, c, a], [c, a, b]]) {
      const key = u * vertices + v
      if (directed.has(key)) repeated++
      directed.add(key)
      used[u] = 1
      corners[u]++
      link.set(u * vertices + v, w)
    }
    const [A, B, C] = [a, b, c].map(v => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]])
    const u = B.map((x, k) => x - A[k]), v = C.map((x, k) => x - A[k])
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    areas[t] = Math.hypot(...n) / 2
    volume += (A[0] * n[0] + A[1] * n[1] + A[2] * n[2]) / 6
    const longest = Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(...B.map((x, k) => x - C[k])))
    minHeight = Math.min(minHeight, (2 * areas[t]) / longest / longest)
  }
  let boundary = 0
  const borderOut = new Map<number, number>()   // vertex to a neighbour across a border edge that leaves it
  for (const key of directed) {
    const a = Math.floor(key / vertices), b = key % vertices
    if (!directed.has(b * vertices + a)) { boundary++; borderOut.set(a, b) }
  }
  let pinched = 0
  const first = new Uint32Array(vertices).fill(0xffffffff)
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) if (first[indices[i + k]] === 0xffffffff) first[indices[i + k]] = indices[i + ((k + 1) % 3)]
  }
  for (let v = 0; v < vertices; v++) {
    const start = borderOut.get(v) ?? first[v]
    let at: number | undefined = start, n = 0
    while (at !== undefined && n <= corners[v]) {
      at = link.get(v * vertices + at)
      if (at !== undefined) n++
      if (at === start) break
    }
    if (n !== corners[v]) pinched++
    places.add(`${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`)
  }
  const edges = (directed.size + boundary) / 2
  areas.sort()
  return {
    triangles, repeated, boundary, pinched, volume, minHeight,
    euler: vertices - edges + triangles,
    unused: used.reduce((n, u) => n - u, vertices), welded: places.size === vertices,
    finite: p.every(Number.isFinite),
    areaMin: areas[0], areaMax: areas[triangles - 1], areaMedian: areas[triangles >> 1],
  }
}

describe('test meshes', () => {
  it('lists every mesh once', () => {
    expect([...SAMPLE_NAMES].sort()).toEqual(Object.keys(TEST_MESHES).sort())
  })

  for (const name of SAMPLE_NAMES) {
    for (const detail of [undefined, 9]) {
      it(`${name}${detail ? ` at detail ${detail}` : ''} is a sound mesh`, () => {
        const mesh = TEST_MESHES[name](detail), want = EXPECTED[name], got = inspect(mesh)
        expect(mesh.name).toBe(name)
        expect(got.finite).toBe(true)
        if (!detail) {
          expect(got.triangles).toBeGreaterThan(want.triangles[0])
          expect(got.triangles).toBeLessThan(want.triangles[1])
        }
        expect(got.repeated, 'edges used twice in one direction').toBe(0)
        expect(got.pinched, 'pinched vertices').toBe(0)
        expect(got.unused, 'vertices without a triangle').toBe(0)
        expect(got.welded, 'no two vertices in one place').toBe(true)
        expect(got.boundary === 0).toBe(want.closed)
        expect(got.euler).toBe(want.euler)
        if (want.long) {
          // Faces that run the length of the part in one piece: far longer than wide, and far larger than the rest.
          expect(got.minHeight, 'height over longest side').toBeLessThan(0.025)
          expect(got.minHeight).toBeGreaterThan(0.001)
          expect(got.areaMax / got.areaMedian).toBeGreaterThan(detail ? 8 : 50)
        } else {
          expect(got.minHeight, 'height over longest side').toBeGreaterThan(0.05)
          // At a low detail the rim of the plate is thinner than a cell.
          expect(got.areaMin / got.areaMedian).toBeGreaterThan(detail ? 0.1 : 0.2)
          expect(got.areaMax / got.areaMedian).toBeLessThan(4)
        }
        if (want.closed) expect(got.volume, 'triangles face outward').toBeGreaterThan(0)
        if (want.volume && !detail) expect(Math.abs(got.volume / want.volume - 1)).toBeLessThan(0.01)
      })
    }

    it(`${name} is the same every time`, () => {
      const a = TEST_MESHES[name](12), b = TEST_MESHES[name](12)
      expect(a.positions).toEqual(b.positions)
      expect(a.indices).toEqual(b.indices)
    })
  }

  it('the small blob has about 5,000 triangles', () => {
    expect(blobSmall().indices.length / 3).toBe(5120)
  })

  it('the blob has a nose', () => {
    const { positions: p } = TEST_MESHES.blob()
    let far = 0, at = 0
    for (let i = 0; i < p.length; i += 3) {
      const r = Math.hypot(p[i], p[i + 1], p[i + 2])
      if (r > far) { far = r; at = i }
    }
    const dot = (p[at] * BLOB_NOSE[0] + p[at + 1] * BLOB_NOSE[1] + p[at + 2] * BLOB_NOSE[2]) / far
    expect(dot).toBeGreaterThan(0.99)
  })

  it('the turned cube is the cube turned', () => {
    const a = cube(4).positions, b = cubeTurned(4).positions
    for (let i = 0; i < a.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const x = CUBE_TURN[k * 3] * a[i] + CUBE_TURN[k * 3 + 1] * a[i + 1] + CUBE_TURN[k * 3 + 2] * a[i + 2]
        expect(b[i + k]).toBeCloseTo(x, 5)
      }
    }
  })

  it('the tube is hollow, and between its dense ends no vertex lies along it', () => {
    const { positions: p } = TEST_MESHES.tube()
    const heights = new Set<number>()
    let widest = 0, narrowest = Infinity
    for (let i = 0; i < p.length; i += 3) {
      heights.add(p[i + 2])
      const across = Math.max(Math.abs(p[i]), Math.abs(p[i + 1]))
      widest = Math.max(widest, across); narrowest = Math.min(narrowest, across)
    }
    expect([widest, narrowest]).toEqual([TUBE.outer, TUBE.inner].map(v => expect.closeTo(v, 6)))
    const sorted = [...heights].sort((a, b) => a - b)
    expect(sorted[0]).toBe(-TUBE.length / 2)
    expect(sorted.at(-1)).toBe(TUBE.length / 2)
    const gaps = sorted.slice(1).map((z, k) => z - sorted[k])
    expect(Math.max(...gaps)).toBeCloseTo(TUBE.length - 2 * TUBE.collar, 6)       // the one long gap
    expect(gaps.filter(g => g > 0.1)).toHaveLength(1)
  })

  it('the sheet faces up and its highest point is the spike', () => {
    const { positions: p, indices } = TEST_MESHES.spikes()
    let top = 0
    for (let i = 0; i < p.length; i += 3) if (p[i + 2] > p[top + 2]) top = i
    expect(Math.hypot(p[top] - SPIKE.x, p[top + 1] - SPIKE.y)).toBeLessThan(0.03)
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3]
      expect((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a])).toBeGreaterThan(0)
    }
  })
})
