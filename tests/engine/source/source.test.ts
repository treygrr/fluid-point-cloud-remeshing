import { describe, expect, it } from 'vitest'
import { prepareSource, SurfaceHit } from '../../../src/engine/source'
import {
  blob, blobSmall, cube, cubeTurned, cylinder, plate, SAMPLE_NAMES, spikes, TEST_MESHES,
} from '../../../src/engine/testmeshes'
import { mesh, seeded, soup, triangleDistance } from './helpers'

const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

describe('cleaning and facts', () => {
  it('gives every sample as one piece with its area and size', () => {
    for (const name of SAMPLE_NAMES) {
      const input = TEST_MESHES[name](), { info, cleaning } = prepareSource(input)
      expect(info.name, name).toBe(name)
      expect(info.triangles, name).toBe(input.indices.length / 3)
      expect(info.vertices, name).toBe(input.positions.length / 3)
      expect(info.closed, name).toBe(name !== 'spikes')
      expect(info.components, name).toBe(1)
      expect(cleaning, name).toEqual({ welded: 0, dropped: 0, flipped: 0, insideOut: false, nonManifoldEdges: 0 })
    }
    const { info } = prepareSource(cube())
    expect(info.area).toBeCloseTo(24, 4)
    expect(info.diagonal).toBeCloseTo(Math.sqrt(12), 6)
    expect(info.bboxMin).toEqual([-1, -1, -1])
    expect(info.bboxMax).toEqual([1, 1, 1])
  })

  it('welds a triangle soup back together, also far from the origin', () => {
    const welded = prepareSource(soup(blobSmall()))
    expect(welded.info.vertices).toBe(blobSmall().positions.length / 3)
    expect(welded.closed).toBe(true)
    const far = soup(cubeTurned(10)), random = seeded(3)
    for (let i = 0; i < far.positions.length; i++) far.positions[i] += 500 + (random() - 0.5) * 6e-5
    const source = prepareSource(far)
    expect(source.closed).toBe(true)
    expect(source.info.vertices).toBe(cubeTurned(10).positions.length / 3)
  })

  it('drops broken, collapsed and doubled triangles', () => {
    const c = cube(4), n = c.positions.length / 3
    const positions = [...c.positions, NaN, 0, 0, 9, 9, 9]
    const indices = [...c.indices, 0, 0, 1, 0, 1, n, 0, 1, n + 50, c.indices[1], c.indices[0], c.indices[2]]
    const { info, cleaning } = prepareSource(mesh(positions, indices))
    expect(info.triangles).toBe(c.indices.length / 3)
    expect(cleaning.dropped).toBe(4)
    expect(info.closed).toBe(true)
    expect(info.bboxMax).toEqual([1, 1, 1])             // the vertex at 9 is used by nothing
  })

  it('removes a flat triangle without tearing the mesh open', () => {
    // A tetrahedron in which one side a-b has an extra vertex m on one of its two faces only, closed by the flat a-b-m.
    const p = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.5, 0, 0]
    const source = prepareSource(mesh(p, [0, 2, 4, 4, 2, 1, 0, 4, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]))
    expect(source.closed).toBe(true)
    expect(source.info.triangles).toBe(6)                  // 2 V - 4: closed, with all five vertices in use
    expect(source.info.area).toBeCloseTo(1.5 + Math.sqrt(3) / 2, 5)
    expect(source.faceNormals.every(Number.isFinite)).toBe(true)
  })

  it('makes the winding agree and turns an inside-out mesh', () => {
    const c = cube(6), random = seeded(5), mixed = c.indices.slice()
    for (let t = 0; t < mixed.length; t += 3) {
      if (random() < 0.3) { const s = mixed[t + 1]; mixed[t + 1] = mixed[t + 2]; mixed[t + 2] = s }
    }
    const inside = c.indices.slice().reverse()
    for (const indices of [mixed, inside]) {
      const s = prepareSource({ ...c, indices })
      for (let v = 0; v < s.vertexCount; v++) {
        expect(dot(s.vertexNormals.subarray(v * 3), s.positions.subarray(v * 3))).toBeGreaterThan(0.5)
      }
    }
    expect(prepareSource({ ...c, indices: inside }).cleaning.insideOut).toBe(true)
  })

  it('keeps going on a mesh that is not manifold, and counts pieces', () => {
    const fin = prepareSource(mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1], [0, 1, 2, 1, 0, 3, 0, 1, 4]))
    expect(fin.cleaning.nonManifoldEdges).toBe(1)
    expect(fin.info.boundaryEdges).toBe(6)
    const a = cube(3), b = cube(3), n = a.positions.length / 3
    const two = prepareSource(mesh([...a.positions, ...b.positions.map((v) => v + 5)], [...a.indices, ...b.indices.map((i) => i + n)]))
    expect(two.info.components).toBe(2)
    expect(() => prepareSource(mesh([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2]))).toThrow(/no usable triangles/)
    expect(() => prepareSource(mesh([], []))).toThrow(/no usable triangles/)
  })

  it('counts the open edges of a sheet, and none on a closed plate', () => {
    expect(prepareSource(plate()).info.boundaryEdges).toBe(0)
    const s = prepareSource(spikes())
    expect(s.closed).toBe(false)
    expect(s.info.boundaryEdges).toBe(560)
  })

  it('does not change its input, and gives the same result twice', () => {
    const input = blobSmall(), before = blobSmall()
    const a = prepareSource(input), b = prepareSource(input)
    expect(input).toEqual(before)
    expect(a.positions).toEqual(b.positions)
    expect(a.indices).toEqual(b.indices)
    expect(a.samples(5000)).toEqual(b.samples(5000))
  })

  it('tells how far it is', () => {
    const stages: [string, number][] = []
    prepareSource(blobSmall(), { onProgress: (stage, fraction) => stages.push([stage, fraction]) })
    expect(stages[0]).toEqual(['Cleaning', 0])
    expect(stages.at(-1)).toEqual(['Ready', 1])
    expect(stages.map(s => s[1])).toEqual([...stages.map(s => s[1])].sort((a, b) => a - b))
  })
})

describe('closest point and ray', () => {
  it('agrees with brute force', () => {
    const random = seeded(11), hit = new SurfaceHit()
    for (const input of [blob(8), spikes(20), plate(12), cylinder(5)]) {
      const s = prepareSource(input), p = s.positions, at = (v: number) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]
      for (let i = 0; i < 300; i++) {
        const q = [random() * 3 - 1.5, random() * 3 - 1.5, random() * 3 - 1.5]
        let best = Infinity
        for (let t = 0; t < s.indices.length; t += 3) {
          best = Math.min(best, triangleDistance(q, at(s.indices[t]), at(s.indices[t + 1]), at(s.indices[t + 2])))
        }
        expect(s.closest(q[0], q[1], q[2], hit)).toBe(true)
        expect(Math.abs(hit.distance - best)).toBeLessThan(1e-6)
        expect(Math.abs(s.distanceTo(q[0], q[1], q[2]) - best)).toBeLessThan(1e-6)
        expect(Math.abs(Math.hypot(q[0] - hit.x, q[1] - hit.y, q[2] - hit.z) - best)).toBeLessThan(1e-6)
        const [a, b, c] = [0, 1, 2].map((k) => at(s.indices[hit.triangle * 3 + k]))
        expect(hit.u * a[0] + hit.v * b[0] + hit.w * c[0]).toBeCloseTo(hit.x, 6)
        expect(s.closest(q[0], q[1], q[2], hit, best * 0.99)).toBe(false)
        expect(s.closest(q[0], q[1], q[2], hit, best * 1.01)).toBe(true)
      }
    }
  })

  it('keeps to the side of a thin plate that faces the right way', () => {
    const s = prepareSource(plate()), hit = new SurfaceHit()
    s.closest(0.3, 0.2, 0.015, hit)
    expect(hit.z).toBeCloseTo(0.02, 6)
    s.closestFacing(0.3, 0.2, 0.015, 0, 0, -1, hit)
    expect(hit.z).toBeCloseTo(-0.02, 6)
    expect(hit.nz).toBeCloseTo(-1, 6)
    expect(hit.facing).toBe(true)
    // Nothing that faces this way is near enough: the plain closest point.
    s.closestFacing(0.3, 0.2, 0.015, -1, 0, 0, hit, { minDot: 0.5, reach: 0.1 })
    expect(hit.z).toBeCloseTo(0.02, 6)
    expect(hit.facing).toBe(false)
  })

  it('casts rays', () => {
    const s = prepareSource(cube()), hit = new SurfaceHit()
    expect(s.raycast(5, 0.21, -0.4, -2, 0, 0, hit)).toBe(true)
    expect([hit.x, hit.y, hit.z, hit.distance, hit.nx]).toEqual([1, 0.21, -0.4, 4, 1].map((v) => expect.closeTo(v, 5)))
    expect(s.raycast(0, 0, 0, 0, 0, 1, hit)).toBe(true)   // from the inside
    expect(hit.z).toBeCloseTo(1, 6)
    expect(s.raycast(5, 0, 0, 1, 0, 0, hit)).toBe(false)
    expect(s.raycast(5, 0, 0, -1, 0, 0, hit, 3.9)).toBe(false)
    // Every ray from the middle of the blob gets out, and ends on the surface.
    const b = prepareSource(blobSmall()), random = seeded(2), back = new SurfaceHit()
    for (let i = 0; i < 2000; i++) {
      expect(b.raycast(0, 0, 0, random() - 0.5, random() - 0.5, random() - 0.5, hit)).toBe(true)
      b.closest(hit.x, hit.y, hit.z, back)
      expect(back.distance).toBeLessThan(1e-6)
    }
  })

  it('has normals that do not lean at a sharp edge', () => {
    const s = prepareSource(cube(4)), hit = new SurfaceHit()
    s.closest(0.95, 0.3, 1.2, hit)
    expect([hit.nx, hit.ny, hit.nz]).toEqual([0, 0, 1].map((v) => expect.closeTo(v, 6)))
  })
})

describe('samples', () => {
  it('are even by area, whatever the triangles', () => {
    for (const detail of [1, 40]) {
      const { count, positions, triangles, normals } = prepareSource(cube(detail)).samples(60000), faces = new Map<string, number>()
      expect(count).toBe(60000)
      for (let i = 0; i < count; i++) {
        const key = [0, 1, 2].map((k) => Math.round(normals[i * 3 + k])).join()
        faces.set(key, (faces.get(key) ?? 0) + 1)
        expect(Math.max(...positions.subarray(i * 3, i * 3 + 3).map(Math.abs))).toBeCloseTo(1, 5)
      }
      expect(faces.size).toBe(6)
      for (const n of faces.values()) expect(Math.abs(n - 10000)).toBeLessThan(100)
      expect(triangles.every((t) => t < 12 * detail * detail)).toBe(true)
    }
    // Uneven triangles: the cells of a grid on one side still get equal shares.
    const { positions, count } = prepareSource(cube(1)).samples(60000), cells = new Array<number>(100).fill(0)
    for (let i = 0; i < count; i++) {
      if (positions[i * 3 + 2] !== 1) continue
      cells[Math.min(9, Math.floor((positions[i * 3] + 1) * 5)) * 10 + Math.min(9, Math.floor((positions[i * 3 + 1] + 1) * 5))]++
    }
    expect(Math.min(...cells)).toBeGreaterThan(80)
    expect(Math.max(...cells)).toBeLessThan(120)
  })

  it('come in any number', () => {
    const s = prepareSource(blobSmall())
    expect(s.samples(500).count).toBe(500)
    expect(s.samples(1000).positions).toHaveLength(3000)
    expect(s.samples(1000)).toBe(s.samples(1000))
    expect(s.samples(1000).areaEach).toBeCloseTo(s.area / 1000, 9)
    expect(s.samples(0).count).toBe(1)
  })
})
