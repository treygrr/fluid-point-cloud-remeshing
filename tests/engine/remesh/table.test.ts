// The corner table that joining works on (docs/DESIGN.md, section 2.11, "Corner table" and "Cut"): on every sample,
// on models that are not manifolds, and on tables that are broken on purpose.
import { describe, expect, it } from 'vitest'
import type { WorkMesh } from '../../../src/engine/remesh/contract'
import { assertWorkMesh, buildWorkMesh, fan, next, prev } from '../../../src/engine/remesh/table'
import { prepareSource } from '../../../src/engine/source'
import { SAMPLE_NAMES, TEST_MESHES, cube } from '../../../src/engine/testmeshes'
import type { SourceInput } from '../../../src/engine/types'

const TETRAHEDRON = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] }

function cornersOf(mesh: WorkMesh, c0: number): number[] {
  const seen: number[] = []
  fan(mesh, c0, c => seen.push(c))
  return seen
}
/** Corners of live triangles without a neighbour across their edge. */
function borders(mesh: WorkMesh): number {
  let n = 0
  for (let c = 0; c < mesh.triangles * 3; c++) if (mesh.tv[c] >= 0 && mesh.op[c] < 0) n++
  return n
}
function shifted(input: SourceInput, dx: number, dy: number, dz: number): SourceInput {
  const positions = input.positions.map((x, i) => x + [dx, dy, dz][i % 3])
  return { name: input.name, positions, indices: input.indices }
}
function merged(a: SourceInput, b: SourceInput): SourceInput {
  const positions = new Float32Array(a.positions.length + b.positions.length)
  positions.set(a.positions)
  positions.set(b.positions, a.positions.length)
  const indices = new Uint32Array(a.indices.length + b.indices.length)
  indices.set(a.indices)
  indices.set(b.indices.map(v => v + a.positions.length / 3), a.indices.length)
  return { name: 'merged', positions, indices }
}
/** A strip of `around` by `rows` cells, closed with a half twist. */
function moebius(around = 40, rows = 4): { positions: number[]; indices: number[] } {
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i < around; i++) {
    for (let j = 0; j <= rows; j++) {
      const a = (2 * Math.PI * i) / around, s = (j / rows - 0.5) * 0.6, r = 1 + s * Math.cos(a / 2)
      positions.push(r * Math.cos(a), r * Math.sin(a), s * Math.sin(a / 2))
    }
  }
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = i < around - 1 ? (i + 1) * (rows + 1) + j : rows - j
      const c = i < around - 1 ? b + 1 : b - 1
      indices.push(a, b, c, a, c, a + 1)
    }
  }
  return { positions, indices }
}

/** An open sheet of `across` by `up` cells in the plane z = 0, two triangles per cell. */
function flatSheet(across: number, up: number): { positions: number[]; indices: number[] } {
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i <= across; i++) for (let j = 0; j <= up; j++) positions.push(i, j, 0)
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < up; j++) {
      const a = i * (up + 1) + j, b = (i + 1) * (up + 1) + j
      indices.push(a, b, b + 1, a, b + 1, a + 1)
    }
  }
  return { positions, indices }
}

/** The cut, worked out from the triangles in another way than the table does, and compared with it: every corner is
 *  where the model has it; two triangles are joined across an edge exactly when the edge has those two and no other and
 *  they run along it in opposite directions; and the corners of a vertex of the model are as many vertices as they
 *  form fans. Returns the number of vertices that the cut made. */
function expectCut(positions: ArrayLike<number>, indices: ArrayLike<number>, mesh: WorkMesh): number {
  const corners = indices.length, given = positions.length / 3, faults: string[] = []
  expect(mesh.triangles).toBe(corners / 3)
  // Who uses each edge, by its two vertices in the model: the corner opposite to it, per direction.
  const uses = new Map<string, { forward: number[]; back: number[] }>()
  for (let c = 0; c < corners; c++) {
    const a = indices[next(c)], b = indices[prev(c)], key = a < b ? `${a} ${b}` : `${b} ${a}`
    if (!uses.has(key)) uses.set(key, { forward: [], back: [] })
    uses.get(key)![a < b ? 'forward' : 'back'].push(c)
  }
  // Corners at one vertex that lie in triangles joined across an edge at that vertex belong to one fan.
  const fanOf = Int32Array.from({ length: corners }, (_, c) => c)
  const find = (c: number): number => {
    while (fanOf[c] !== c) c = fanOf[c] = fanOf[fanOf[c]]
    return c
  }
  for (let c = 0; c < corners; c++) {
    const v = indices[c]
    for (let k = 0; k < 3; k++) {
      if (mesh.pos[mesh.tv[c] * 3 + k] !== positions[v * 3 + k]) faults.push(`corner ${c} is not where vertex ${v} is`)
    }
    const a = indices[next(c)], b = indices[prev(c)]
    const { forward, back } = uses.get(a < b ? `${a} ${b}` : `${b} ${a}`)!
    const joined = forward.length === 1 && back.length === 1
    const other = joined ? (forward[0] === c ? back[0] : forward[0]) : -1
    if (mesh.op[c] !== other) faults.push(`op[${c}] is ${mesh.op[c]}, not ${other}`)
    if (other < 0) continue
    // Across the edge from a to b: the corner at a here and the corner at a there are in one fan, and so at b.
    fanOf[find(next(c))] = find(prev(other))
    fanOf[find(prev(c))] = find(next(other))
  }
  const vertexOfFan = new Map<number, number>(), fansAt = new Uint32Array(given)
  for (let c = 0; c < corners; c++) {
    const fan = find(c)
    if (!vertexOfFan.has(fan)) {
      vertexOfFan.set(fan, mesh.tv[c])
      fansAt[indices[c]]++
    }
    if (mesh.tv[c] !== vertexOfFan.get(fan)) faults.push(`corner ${c} is not at the vertex of its fan`)
  }
  expect(faults.slice(0, 5)).toEqual([])
  expect(new Set(vertexOfFan.values()).size, 'a vertex per fan').toBe(vertexOfFan.size)
  let made = 0
  for (let v = 0; v < given; v++) made += Math.max(0, fansAt[v] - 1)
  expect(mesh.vertices).toBe(given + made)
  return made
}

describe('next and prev', () => {
  it('go round the three corners of a triangle', () => {
    expect([0, 1, 2, 3, 4, 5].map(next)).toEqual([1, 2, 0, 4, 5, 3])
    expect([0, 1, 2, 3, 4, 5].map(prev)).toEqual([2, 0, 1, 5, 3, 4])
  })
})

describe('buildWorkMesh', () => {
  it.each(SAMPLE_NAMES)('%s: the corner table holds the model as it is, and is sound', name => {
    const source = prepareSource(TEST_MESHES[name]())
    const mesh = buildWorkMesh(source.positions, source.indices, 100, 50)
    assertWorkMesh(mesh)
    // The samples are oriented manifolds: nothing is cut.
    expect(mesh.triangles).toBe(source.triangleCount)
    expect(mesh.vertices).toBe(source.vertexCount)
    expect(borders(mesh)).toBe(source.info.boundaryEdges)
    expect(mesh.tv.subarray(0, source.indices.length)).toEqual(Int32Array.from(source.indices))
    expect(mesh.pos.subarray(0, source.positions.length)).toEqual(Float64Array.from(source.positions))
    expect(mesh.dropped).toBe(0)
    // Room for more, empty.
    expect(mesh.tv).toHaveLength((source.triangleCount + 100) * 3)
    expect(mesh.op).toHaveLength(mesh.tv.length)
    expect(mesh.locked).toHaveLength(mesh.tv.length)
    expect(mesh.vc).toHaveLength(source.vertexCount + 50)
    expect(mesh.row).toHaveLength(mesh.vc.length)
    expect(mesh.pos).toHaveLength(mesh.vc.length * 3)
    expect(mesh.tv.subarray(source.indices.length).every(v => v === -1)).toBe(true)
    expect(mesh.op.subarray(source.indices.length).every(v => v === -1)).toBe(true)
    expect(mesh.vc.subarray(source.vertexCount).every(v => v === -1)).toBe(true)
    expect(mesh.row.every(v => v === -1)).toBe(true)
    expect(mesh.locked.every(v => v === 0)).toBe(true)
  })

  it('takes plain arrays, and gives the same table every time', () => {
    const a = buildWorkMesh(TETRAHEDRON.positions, TETRAHEDRON.indices, 2, 1)
    const b = buildWorkMesh(Float32Array.from(TETRAHEDRON.positions), Uint32Array.from(TETRAHEDRON.indices), 2, 1)
    assertWorkMesh(a)
    expect(a).toEqual(b)
    expect(borders(a)).toBe(0)
    expect([...a.vc.subarray(0, 4)].map(c => a.tv[c])).toEqual([0, 1, 2, 3])
  })

  it('one triangle is all border', () => {
    const mesh = buildWorkMesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], 0, 0)
    assertWorkMesh(mesh)
    expect([...mesh.op]).toEqual([-1, -1, -1])
    expect([...mesh.vc]).toEqual([0, 1, 2])
    expect(cornersOf(mesh, 1)).toEqual([1])
  })

  it('a vertex that no triangle uses has no corner', () => {
    const mesh = buildWorkMesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5], [0, 1, 2], 0, 0)
    assertWorkMesh(mesh)
    expect(mesh.vertices).toBe(4)
    expect(mesh.vc[3]).toBe(-1)
  })

  it('cuts between two triangles that run the same way along their edge', () => {
    // 0 to 1 in both: one of them is turned over, so they are not joined, and each end of the edge is two vertices.
    const mesh = buildWorkMesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0], [0, 1, 2, 0, 1, 3], 0, 0)
    assertWorkMesh(mesh)
    expect(borders(mesh)).toBe(6)
    expect(mesh.vertices).toBe(6)
    expect([...mesh.tv]).toEqual([0, 1, 2, 4, 5, 3])
    expect([...mesh.pos.subarray(12)]).toEqual([0, 0, 0, 1, 0, 0])        // the new vertices lie where the old ones do
  })

  it('cuts at a vertex that two bodies share', () => {
    const { positions, indices } = TETRAHEDRON
    // A second tetrahedron, mirrored through the corner at the origin, which they share.
    const both = { positions: [...positions, ...positions.slice(3).map(x => -x)], indices: [...indices] }
    for (const v of indices) both.indices.push(v === 0 ? 0 : v + 3)
    const mesh = buildWorkMesh(both.positions, both.indices, 0, 0)
    assertWorkMesh(mesh)
    expect(mesh.vertices).toBe(7 + 1)
    expect(borders(mesh)).toBe(0)
    expect(cornersOf(mesh, mesh.vc[0])).toHaveLength(3)
    expect(cornersOf(mesh, mesh.vc[7])).toHaveLength(3)
    expect([...mesh.pos.subarray(21, 24)]).toEqual([0, 0, 0])
  })

  it('two cubes that share an edge come out as a manifold, with more vertices than went in', () => {
    const one = cube(6), source = prepareSource(merged(one, shifted(one, 2, 2, 0)))
    expect(source.cleaning.nonManifoldEdges).toBe(6)
    const mesh = buildWorkMesh(source.positions, source.indices, 0, 0)
    assertWorkMesh(mesh)
    // The shared edge is cut open: four triangle sides at each of its six parts, and each cube is slit along it. A
    // vertex inside it is in four fans, the two at its ends in two.
    expect(borders(mesh)).toBe(4 * 6)
    expect(mesh.vertices).toBe(source.vertexCount + 5 * 3 + 2)
    expect(mesh.triangles).toBe(source.triangleCount)
    expect(expectCut(source.positions, source.indices, mesh)).toBe(17)
    // The vertices that the cut made come before the room that was asked for.
    const roomy = buildWorkMesh(source.positions, source.indices, 9, 7)
    assertWorkMesh(roomy)
    expect(roomy.vertices).toBe(mesh.vertices)
    expect(roomy.vc).toHaveLength(mesh.vertices + 7)
    expect(roomy.pos).toHaveLength((mesh.vertices + 7) * 3)
    expect(roomy.tv).toHaveLength((source.triangleCount + 9) * 3)
    expect(roomy.vc.subarray(0, mesh.vertices)).toEqual(mesh.vc)
    expect(roomy.vc.subarray(mesh.vertices).every(c => c === -1)).toBe(true)
  })

  it('two cubes that share a vertex, and a fin on a cube, come out as manifolds', () => {
    const one = cube(6)
    const corner = prepareSource(merged(one, shifted(one, 2, 2, 2)))
    const atCorner = buildWorkMesh(corner.positions, corner.indices, 0, 0)
    assertWorkMesh(atCorner)
    expect(atCorner.vertices).toBe(corner.vertexCount + 1)
    expect(borders(atCorner)).toBe(0)
    expect(expectCut(corner.positions, corner.indices, atCorner)).toBe(1)

    // A sheet standing on the top face, along a line of its edges.
    const sheet = { positions: [] as number[], indices: [] as number[] }
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 3; j++) sheet.positions.push(-1 + i / 3, 0, 1 + j / 3)
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        const a = i * 4 + j, b = (i + 1) * 4 + j
        sheet.indices.push(a, b, b + 1, a, b + 1, a + 1)
      }
    }
    const fin = prepareSource(merged(one, {
      name: 'fin', positions: Float32Array.from(sheet.positions), indices: Uint32Array.from(sheet.indices),
    }))
    expect(fin.cleaning.nonManifoldEdges).toBe(6)
    const withFin = buildWorkMesh(fin.positions, fin.indices, 0, 0)
    assertWorkMesh(withFin)
    // The six edges under the sheet have three triangles each, so all three sides are borders there: the top face is
    // slit from side to side and the sheet stands free. A vertex inside the slit is in three fans, the two at its ends
    // in two. The sheet has twelve border edges of its own.
    expect(expectCut(fin.positions, fin.indices, withFin)).toBe(5 * 2 + 2)
    expect(borders(withFin)).toBe(3 * 6 + 12)
  })

  it('a Moebius strip is cut where its faces cannot agree on a side', () => {
    const strip = moebius()
    const mesh = buildWorkMesh(strip.positions, strip.indices, 0, 0)
    assertWorkMesh(mesh)
    // Its own border is one loop of 80 edges; the cut across the strip adds four edges, each with two sides.
    expect(borders(mesh)).toBe(80 + 2 * 4)
    expect(mesh.vertices).toBe(strip.positions.length / 3 + 5)
    expect(expectCut(strip.positions, strip.indices, mesh)).toBe(5)
  })

  it('three triangles on one edge, and a triangle given twice, fall apart; a triangle and its back are a closed body', () => {
    const corners = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1]
    const book = buildWorkMesh(corners, [0, 1, 2, 1, 0, 3, 0, 1, 4], 0, 0)
    assertWorkMesh(book)
    expect(borders(book)).toBe(9)
    expect(expectCut(corners, [0, 1, 2, 1, 0, 3, 0, 1, 4], book)).toBe(4)

    const twice = buildWorkMesh(corners, [0, 1, 2, 0, 1, 2], 0, 0)
    assertWorkMesh(twice)
    expect(borders(twice)).toBe(6)
    expect(expectCut(corners, [0, 1, 2, 0, 1, 2], twice)).toBe(3)

    const pillow = buildWorkMesh(corners, [0, 1, 2, 2, 1, 0], 0, 0)
    assertWorkMesh(pillow)
    expect(borders(pillow)).toBe(0)
    expect(expectCut(corners, [0, 1, 2, 2, 1, 0], pillow)).toBe(0)
    expect(cornersOf(pillow, 0)).toHaveLength(2)
  })

  it('the cut is the one that the triangles alone give, on closed, open and hollow models', () => {
    for (const input of [TEST_MESHES.torus(16), TEST_MESHES.spikes(12), TEST_MESHES.tube(8), cube(5), TEST_MESHES.plate(10)]) {
      const source = prepareSource(input)
      const mesh = buildWorkMesh(source.positions, source.indices, 3, 2)
      assertWorkMesh(mesh)
      expect(expectCut(source.positions, source.indices, mesh), input.name).toBe(0)
    }
    const open = flatSheet(5, 3), mesh = buildWorkMesh(open.positions, open.indices, 0, 0)
    assertWorkMesh(mesh)
    expect(expectCut(open.positions, open.indices, mesh)).toBe(0)
    expect(borders(mesh)).toBe(2 * (5 + 3))
  })
})

describe('fan', () => {
  it('visits every corner at a vertex once, neighbour after neighbour', () => {
    const source = prepareSource(TEST_MESHES.torus(16))
    const mesh = buildWorkMesh(source.positions, source.indices, 0, 0)
    const cornersAt = new Uint32Array(mesh.vertices)
    for (let c = 0; c < mesh.triangles * 3; c++) cornersAt[mesh.tv[c]]++
    for (let v = 0; v < mesh.vertices; v++) {
      const seen = cornersOf(mesh, mesh.vc[v])
      expect(seen[0]).toBe(mesh.vc[v])
      expect(new Set(seen).size).toBe(seen.length)
      expect(seen).toHaveLength(cornersAt[v])
      for (let i = 0; i < seen.length; i++) {
        expect(mesh.tv[seen[i]]).toBe(v)
        // The next triangle lies across the edge that runs into this corner.
        expect(Math.floor(mesh.op[next(seen[i])] / 3)).toBe(Math.floor(seen[(i + 1) % seen.length] / 3))
      }
    }
  })

  it('at a border goes one way to the border, then the other way from where it began', () => {
    // A fan of four triangles around vertex 0, open between its first and its last.
    const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, -1, 1, 0, -1, 0, 0]
    const mesh = buildWorkMesh(positions, [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5], 0, 0)
    assertWorkMesh(mesh)
    expect(cornersOf(mesh, 0)).toEqual([0, 3, 6, 9])
    expect(cornersOf(mesh, 6)).toEqual([6, 9, 3, 0])
    expect(cornersOf(mesh, 9)).toEqual([9, 6, 3, 0])
    expect(cornersOf(mesh, 4)).toEqual([4, 2])                // vertex 2, between the second and the first triangle
  })

  it('from every corner of an open sheet: all corners of its vertex, once, also where the fan ends at the border', () => {
    const flat = flatSheet(4, 3), spiky = prepareSource(TEST_MESHES.spikes(10))
    for (const mesh of [
      buildWorkMesh(flat.positions, flat.indices, 0, 0), buildWorkMesh(spiky.positions, spiky.indices, 0, 0),
    ]) {
      const at: number[][] = Array.from({ length: mesh.vertices }, () => [])
      for (let c = 0; c < mesh.triangles * 3; c++) at[mesh.tv[c]].push(c)
      let open = 0
      for (let c0 = 0; c0 < mesh.triangles * 3; c0++) {
        const seen = cornersOf(mesh, c0)
        expect(seen[0]).toBe(c0)
        expect([...seen].sort((a, b) => a - b), `from corner ${c0}`).toEqual(at[mesh.tv[c0]])
        // One way round from c0 as far as it goes. What is left comes the other way round, again from c0.
        let i = 0
        while (i + 1 < seen.length && mesh.op[next(seen[i])] >= 0 && next(mesh.op[next(seen[i])]) === seen[i + 1]) i++
        const turned = i + 1 < seen.length
        if (turned) expect(mesh.op[next(seen[i])], `from corner ${c0}: the border`).toBe(-1)
        for (let back = c0; i + 1 < seen.length; i++) {
          expect(prev(mesh.op[prev(back)]), `from corner ${c0}: the way back`).toBe(seen[i + 1])
          back = seen[i + 1]
        }
        // It ends at the other border, or, where nothing lay the other way, at the first one; or it is closed.
        const last = seen.at(-1)!
        if (turned) expect(mesh.op[prev(last)], `from corner ${c0}: the other border`).toBe(-1)
        else if (mesh.op[next(last)] < 0) expect(mesh.op[prev(c0)], `from corner ${c0}: nothing the other way`).toBe(-1)
        else expect(next(mesh.op[next(last)]), `from corner ${c0}: closed`).toBe(c0)
        if (turned || mesh.op[next(last)] < 0) open++
      }
      expect(open).toBeGreaterThan(0)
    }
  })
})

describe('assertWorkMesh', () => {
  const sound = (): WorkMesh => buildWorkMesh(TETRAHEDRON.positions, TETRAHEDRON.indices, 1, 1)
  const broken = (change: (mesh: WorkMesh) => void): (() => void) => () => {
    const mesh = sound()
    change(mesh)
    assertWorkMesh(mesh)
  }

  it('passes a sound table, also with a dead triangle in it', () => {
    const mesh = sound()
    assertWorkMesh(mesh)
    mesh.triangles++                                           // a row that is in use, and dead
    assertWorkMesh(mesh)
  })

  it('names the first fault', () => {
    expect(broken(m => { m.op[0] = m.op[1] })).toThrow('op is not mutual')
    expect(broken(m => { m.op[0] = -1 })).toThrow('op is not mutual')
    expect(broken(m => {
      // Two corners that point at each other, across edges that are not the same.
      const a = 0, b = m.op[a], other = next(b), c = m.op[other]
      m.op[a] = other; m.op[other] = a; m.op[b] = c; m.op[c] = b
    })).toThrow('do not agree on their edge')
    expect(broken(m => { m.vc[2] = -1 })).toThrow('vc is dead')
    expect(broken(m => { m.vc[2] = m.vc[1] })).toThrow('vc is dead')
    expect(broken(m => { m.vc[2] = 99 })).toThrow('vc is dead')
    expect(broken(m => { m.tv[0] = -1 })).toThrow('half dead')
    expect(broken(m => { m.tv[0] = m.tv[1] })).toThrow('has a vertex twice')
    expect(broken(m => { m.tv[0] = m.tv[1] = m.tv[2] = -1 })).toThrow('still linked')
    expect(broken(m => {
      m.tv[0] = m.tv[1] = m.tv[2] = -1
      m.op[0] = m.op[1] = m.op[2] = -1
    })).toThrow('of a dead triangle')
  })

  it('finds a vertex with two fans', () => {
    // Two triangles that touch at vertex 0 only.
    const mesh = buildWorkMesh([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0], [0, 1, 2, 0, 3, 4], 0, 0)
    assertWorkMesh(mesh)
    expect(mesh.vertices).toBe(6)
    mesh.tv[3] = 0                                             // the second one back onto the first one's vertex
    mesh.vc[5] = -1
    expect(() => assertWorkMesh(mesh)).toThrow('vertex 0 has 2 corners, and 1 of them in its fan')
  })
})
