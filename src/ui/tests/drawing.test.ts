// What the viewport draws, as far as it can be judged without a screen: the builders of its geometry are plain
// functions over the arrays of a snapshot and of the paint (docs/DESIGN.md, section 3.6).
import { BufferAttribute, BufferGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, ShaderLib, Vector3 } from 'three'
import type { Material } from 'three'
import type { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { emptySnapshot, makeParams } from '../../engine/defaults'
import { createSession } from '../../engine/pipeline'
import { blobSmall } from '../../engine/testmeshes'
import type { PaintSurface, PaintValues, Snapshot } from '../../engine/types'
import { ringOnSurface, ringPoints } from '../viewport/brushRing'
import type { Closest } from '../viewport/brushRing'
import { ADDED_COLOUR, CUBE_COLOUR, Cubes, ON_QUADS, cubeColours, cubeMatrices, cubeSides } from '../viewport/cubes'
import {
  LINE_EVERY, LINE_FROM, PAINT_COLOURS, PAINT_OPACITY, PAINT_OVER, PaintOverlay, directionLines, liftGrid, paintColours,
  paintLifts,
} from '../viewport/paintOverlay'
import { Quads, edgeLines, quadEdges, quadFaces } from '../viewport/quads'
import { BOX_EDGES, RAISED, changeShader, nearer } from '../viewport/shaders'
import { Viewport } from '../viewport/Viewport'

type V = [number, number, number]
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const at = (array: ArrayLike<number>, i: number): V => [array[i * 3], array[i * 3 + 1], array[i * 3 + 2]]

/** A colour of the page, 0xrrggbb, as the three numbers that three.js reckons with. */
function linear(hex: number): V {
  const channel = (c: number): number => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  return [channel((hex >> 16 & 255) / 255), channel((hex >> 8 & 255) / 255), channel((hex & 255) / 255)]
}

/** `rows` cubes on a sphere, each with a side and a turn of its own; every fifth is a vertex that joining added. */
function cloudOf(rows: number): Snapshot {
  const mesh = emptySnapshot(new Float32Array(rows * 3))
  for (let row = 0; row < rows; row++) {
    const z = 1 - (2 * row + 1) / rows, r = Math.sqrt(1 - z * z), turn = row * 2.399963
    const n: V = [r * Math.cos(turn), r * Math.sin(turn), z]
    // A tangent: any direction with the normal taken out of it, turned differently from row to row.
    const any: V = [Math.sin(row), Math.cos(row * 1.7), Math.sin(row * 0.3 + 1)], along = dot(any, n)
    const t: V = [any[0] - along * n[0], any[1] - along * n[1], any[2] - along * n[2]], length = Math.hypot(...t)
    for (let k = 0; k < 3; k++) {
      mesh.points[row * 3 + k] = n[k] * 2
      mesh.normals[row * 3 + k] = n[k]
      mesh.axes[row * 3 + k] = t[k] / length
    }
    mesh.sizes[row] = 0.05 + 0.01 * (row % 7)
    mesh.kinds[row] = row % 5 === 4 ? 4 : row % 3
  }
  return mesh
}

/** A lattice of quads on a wavy sheet: `n` by `n` quads, all wound to face up. */
function sheetOf(n: number): Snapshot {
  const side = n + 1, points = new Float32Array(side * side * 3)
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) points.set([i, j, Math.sin(i * 0.9) * Math.cos(j * 0.7) * 0.4], (j * side + i) * 3)
  }
  const mesh = emptySnapshot(points)
  mesh.quads = new Uint32Array(n * n * 4)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * side + i
      mesh.quads.set([a, a + 1, a + side + 1, a + side], (j * n + i) * 4)
    }
  }
  mesh.sizes.fill(1)
  return mesh
}

/** The final snapshot of a run of the small blob: a real result, with quads. */
async function resultOfBlob(): Promise<Snapshot> {
  const session = createSession()
  await session.loadSource(blobSmall())
  let last: Snapshot | null = null
  for await (const event of session.run(makeParams(), { strokes: [] })) if (event.kind === 'snapshot') last = event.mesh
  if (!last) throw new Error('The run gave no snapshot.')
  return last
}

describe('the viewport', () => {
  it('has the methods that the page draws through, with the arguments of the design', () => {
    // The class needs a screen to be made; what it offers can be read without one.
    const methods: [keyof Viewport, number][] = [
      ['setResult', 1], ['setKept', 1], ['setPaintSurface', 1], ['setPaint', 1], ['setBrush', 3], ['pixel', 2], ['setView', 1],
      // Symmetry and the point edit.
      ['setMirror', 1], ['setPointMode', 1], ['setPointMarks', 2], ['setPointRings', 2], ['pointCounts', 0],
    ]
    for (const [name, takes] of methods) {
      expect(typeof Viewport.prototype[name], name).toBe('function')
      expect((Viewport.prototype[name] as (...all: never[]) => unknown).length, name).toBe(takes)
    }
  })
})

describe('the cubes', () => {
  it('have the place, the axes and the side of their rows', () => {
    const mesh = cloudOf(200)
    for (const scale of [1, ON_QUADS]) {
      const matrices = cubeMatrices(mesh, scale)
      expect(matrices.length).toBe(200 * 16)
      for (let row = 0; row < 200; row++) {
        const m = matrices.subarray(row * 16, row * 16 + 16), side = mesh.sizes[row] * scale
        const axis = at(mesh.axes, row), normal = at(mesh.normals, row), other = cross(normal, axis)
        for (let k = 0; k < 3; k++) {
          expect(m[k]).toBeCloseTo(axis[k] * side, 6)              // along the axis of the row
          expect(m[4 + k]).toBeCloseTo(other[k] * side, 6)         // along normal x axis
          expect(m[8 + k]).toBeCloseTo(normal[k] * side, 6)        // flat on the surface: the third side is the normal
          expect(m[12 + k]).toBe(mesh.points[row * 3 + k])
        }
        expect([m[3], m[7], m[11], m[15]]).toEqual([0, 0, 0, 1])
        // Each side is as long as the row says, and the box is not turned inside out.
        for (const column of [0, 4, 8]) expect(Math.hypot(m[column], m[column + 1], m[column + 2])).toBeCloseTo(side, 6)
        expect(new Matrix4().fromArray(m).determinant()).toBeGreaterThan(0)
      }
    }
  })

  it('are boxes of that side when three.js draws them', () => {
    const mesh = cloudOf(12), matrices = cubeMatrices(mesh)
    for (let row = 0; row < 12; row++) {
      // A corner of the box of side 1, moved as the renderer moves it.
      const corner = new Vector3(0.5, 0.5, 0.5).applyMatrix4(new Matrix4().fromArray(matrices, row * 16))
      const axis = at(mesh.axes, row), normal = at(mesh.normals, row), other = cross(normal, axis)
      const half = mesh.sizes[row] / 2, point = at(mesh.points, row)
      for (let k = 0; k < 3; k++) {
        expect(corner.getComponent(k)).toBeCloseTo(point[k] + (axis[k] + other[k] + normal[k]) * half, 6)
      }
    }
  })

  it('writes into the array it is given, and makes one when that is too small', () => {
    const mesh = cloudOf(10), own = new Float32Array(400)
    expect(cubeMatrices(mesh, 1, own)).toBe(own)
    expect(own.subarray(0, 160)).toEqual(cubeMatrices(mesh))
    expect(cubeMatrices(mesh, 1, new Float32Array(16)).length).toBe(160)
  })

  it('draws the vertices that joining added in a second colour', () => {
    const mesh = cloudOf(50), colours = cubeColours(mesh.kinds)
    expect(CUBE_COLOUR).not.toBe(ADDED_COLOUR)
    for (let row = 0; row < 50; row++) {
      const wanted = linear(mesh.kinds[row] === 4 ? ADDED_COLOUR : CUBE_COLOUR)
      for (let k = 0; k < 3; k++) expect(colours[row * 3 + k]).toBeCloseTo(wanted[k], 5)
    }
  })

  it('knows the mean and the largest side', () => {
    expect(cubeSides(new Float32Array([1, 2, 6]))).toEqual({ mean: 3, largest: 6 })
    expect(cubeSides(new Float32Array(0))).toEqual({ mean: 0, largest: 0 })
  })

  it('are one instanced mesh that grows with the cloud, and lets go of the one it outgrew', () => {
    const cubes = new Cubes({ value: 0 })
    cubes.set(cloudOf(300), 1)
    const first = cubes.object.children[0] as InstancedMesh
    expect(cubes.object.children.length).toBe(1)
    expect(first.count).toBe(300)
    expect(first.instanceMatrix.array.subarray(0, 300 * 16)).toEqual(cubeMatrices(cloudOf(300)))
    expect(first.instanceColor?.array.subarray(0, 900)).toEqual(cubeColours(cloudOf(300).kinds))

    // A snapshot of the same run: the same mesh, the matrices written anew.
    const version = first.instanceMatrix.version
    cubes.set(cloudOf(280), ON_QUADS)
    expect(cubes.object.children[0]).toBe(first)
    expect(first.count).toBe(280)
    expect(first.instanceMatrix.version).toBeGreaterThan(version)
    expect(first.instanceMatrix.array.subarray(0, 280 * 16)).toEqual(cubeMatrices(cloudOf(280), ON_QUADS))

    let disposed = 0
    first.addEventListener('dispose', () => { disposed++ })
    cubes.set(cloudOf(5000), 1)
    expect(disposed).toBe(1)
    expect(cubes.object.children.length).toBe(1)
    expect((cubes.object.children[0] as InstancedMesh).count).toBe(5000)

    cubes.set(null, 1)
    expect((cubes.object.children[0] as InstancedMesh).count).toBe(0)
    cubes.dispose()
    expect(cubes.object.children.length).toBe(0)
  })
})

describe('the quads', () => {
  /** Checks that the triangles of every quad are two, cover it, and turn the way the quad does. */
  function expectWoundAsQuads(mesh: Snapshot): void {
    const { positions, normals, indices } = quadFaces(mesh.points, mesh.quads), count = mesh.quads.length / 4
    expect(positions.length).toBe(count * 12)
    expect(indices.length).toBe(count * 6)
    for (let q = 0; q < count; q++) {
      // The corners of the quad, in its order.
      for (let k = 0; k < 4; k++) expect(at(positions, q * 4 + k)).toEqual(at(mesh.points, mesh.quads[q * 4 + k]))
      const corners = new Set<number>()
      for (let t = 0; t < 2; t++) {
        const [a, b, c] = [0, 1, 2].map(k => indices[q * 6 + t * 3 + k] - q * 4)
        // Three corners of this quad, in the order the quad goes round in: each next one comes later in the round.
        for (const corner of [a, b, c]) {
          expect(corner).toBeGreaterThanOrEqual(0)
          expect(corner).toBeLessThan(4)
          corners.add(corner)
        }
        expect(((b - a + 4) % 4) + ((c - b + 4) % 4) + ((a - c + 4) % 4)).toBe(4)
      }
      expect(corners.size).toBe(4)
      // One normal for the whole quad: unit, and on the side that its corners go round counter-clockwise.
      const normal = at(normals, q * 4)
      const [a, b, c, d] = [0, 1, 2, 3].map(k => at(mesh.points, mesh.quads[q * 4 + k]))
      expect(Math.hypot(...normal)).toBeCloseTo(1, 5)
      expect(dot(normal, cross(sub(c, a), sub(d, b)))).toBeGreaterThan(0)
      for (let k = 1; k < 4; k++) expect(at(normals, q * 4 + k)).toEqual(normal)
    }
  }

  let blob: Snapshot
  beforeAll(async () => { blob = await resultOfBlob() })

  it('are two triangles each, wound as the quad', () => {
    expectWoundAsQuads(sheetOf(6))
    expect(blob.quads.length).toBeGreaterThan(0)
    expectWoundAsQuads(blob)
  })

  it('face the way the model does', () => {
    // On a result of the engine: the normal of a quad agrees with the normals of the surface at its corners.
    const { normals } = quadFaces(blob.points, blob.quads), count = blob.quads.length / 4
    let agree = 0
    for (let q = 0; q < count; q++) {
      const surface = [0, 1, 2, 3].map(k => at(blob.normals, blob.quads[q * 4 + k]))
      if (surface.every(n => dot(n, at(normals, q * 4)) > 0)) agree++
    }
    expect(agree / count).toBeGreaterThan(0.99)
  })

  it('are cut along the shorter diagonal', () => {
    // A kite: b and d are close, a and c are far apart.
    const points = new Float32Array([0, 0, 0, 3, -0.5, 0, 6, 0, 0, 3, 0.5, 0])
    expect([...quadFaces(points, new Uint32Array([0, 1, 2, 3])).indices]).toEqual([0, 1, 3, 1, 2, 3])
    expect([...quadFaces(points, new Uint32Array([1, 2, 3, 0])).indices]).toEqual([0, 1, 2, 0, 2, 3])
  })

  it('have every edge once', () => {
    for (const mesh of [sheetOf(6), blob]) {
      const edges = quadEdges(mesh.quads), seen = new Set<string>()
      for (let e = 0; e < edges.length; e += 2) {
        expect(edges[e]).toBeLessThan(edges[e + 1])
        seen.add(`${edges[e]} ${edges[e + 1]}`)
      }
      expect(seen.size).toBe(edges.length / 2)
      const wanted = new Set<string>()
      for (let q = 0; q < mesh.quads.length; q += 4) {
        for (let k = 0; k < 4; k++) {
          const a = mesh.quads[q + k], b = mesh.quads[q + (k + 1) % 4]
          wanted.add(`${Math.min(a, b)} ${Math.max(a, b)}`)
        }
      }
      expect(seen).toEqual(wanted)
    }
    expect(quadEdges(sheetOf(6).quads).length / 2).toBe(2 * 6 * 7)
    expect(quadEdges(new Uint32Array(0)).length).toBe(0)
  })

  it('give their edges as lines from point to point', () => {
    const sheet = sheetOf(3), edges = quadEdges(sheet.quads), lines = edgeLines(sheet.points, edges)
    expect(lines.length).toBe(edges.length * 3)
    for (let e = 0; e < edges.length; e++) expect(at(lines, e)).toEqual(at(sheet.points, edges[e]))
  })

  it('are faces and lines in the scene, and every geometry that is replaced is let go', () => {
    const quads = new Quads({ face: 0xffffff, edge: 0 }, { value: 0 })
    const [faces, edges] = quads.object.children as [Mesh, LineSegments2]
    expect(faces.visible || edges.visible).toBe(false)

    const sheet = sheetOf(4)
    expect(quads.set(sheet)).toBe(true)
    expect(faces.visible && edges.visible).toBe(true)
    expect(faces.geometry.getIndex()?.count).toBe(16 * 6)
    // Every edge once, from one of its ends to the other.
    expect(edges.geometry.instanceCount).toBe(2 * 4 * 5)
    expect(edges.geometry.getAttribute('instanceStart').getX(0)).toBe(sheet.points[quadEdges(sheet.quads)[0] * 3])

    const disposed: BufferGeometry[] = []
    for (const geometry of [faces.geometry, edges.geometry]) geometry.addEventListener('dispose', () => disposed.push(geometry))
    // A snapshot without quads: nothing of the quads stays.
    expect(quads.set(emptySnapshot(sheet.points.slice()))).toBe(false)
    expect(disposed.length).toBe(2)
    expect(faces.visible || edges.visible).toBe(false)
    expect(quads.set(null)).toBe(false)
  })
})

describe('the paint', () => {
  const surface: PaintSurface = {
    positions: new Float32Array(40 * 3).map((_, i) => i % 3 === 0 ? Math.floor(i / 3) : 0),
    normals: new Float32Array(40 * 3).map((_, i) => i % 3 === 2 ? 1 : 0),
    indices: new Uint32Array([0, 1, 2, 2, 1, 3]),
  }
  const paintOf = (kind: PaintValues['kind'], value: (v: number) => number): PaintValues => ({
    kind, values: new Float32Array(40).map((_, v) => value(v)),
    directions: kind === 'direction' ? new Float32Array(40 * 3).map((_, i) => i % 3 === 1 ? 1 : 0) : new Float32Array(0),
  })

  it('has the colours of the design', () => {
    expect(PAINT_COLOURS).toEqual({
      density: { added: 0x35c46a, taken: 0xff5470 },
      merge: { added: 0xffd23f, taken: 0xffd23f },
      magnetism: { added: 0x4aa3ff, taken: 0x0e2c4d },
      direction: { added: 0xc77dff, taken: 0xc77dff },
    })
    expect(PAINT_OPACITY).toBe(0.85)
  })

  it.each(['density', 'magnetism', 'direction'] as const)('colours %s by what is painted', kind => {
    // From -1 to 1 over the vertices; a direction is only ever laid, 0 to 1.
    const paint = paintOf(kind, v => kind === 'direction' ? v / 39 : (v - 20) / 20)
    const colours = paintColours(paint)
    expect(colours.length).toBe(160)
    for (let v = 0; v < 40; v++) {
      const value = paint.values[v]
      // More opaque the stronger the paint is: nothing where nothing is painted, and a weak stroke is still seen.
      expect(colours[v * 4 + 3]).toBeCloseTo(0.85 * Math.sqrt(Math.abs(value)), 6)
      const wanted = linear(value < 0 ? PAINT_COLOURS[kind].taken : PAINT_COLOURS[kind].added)
      for (let k = 0; k < 3; k++) expect(colours[v * 4 + k]).toBeCloseTo(wanted[k], 5)
    }
  })

  it('is darker where magnetism was taken away; lower density has a colour of its own', () => {
    const light = (hex: number): number => { const [r, g, b] = linear(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
    for (const kind of ['magnetism'] as const) {
      expect(light(PAINT_COLOURS[kind].taken)).toBeLessThan(light(PAINT_COLOURS[kind].added) / 4)
    }
  })

  it('is never more opaque than full paint, and writes into the array it is given', () => {
    const own = new Float32Array(160)
    expect(paintColours(paintOf('density', v => v - 20), own)).toBe(own)
    for (let v = 0; v < 40; v++) expect(own[v * 4 + 3]).toBeCloseTo(v === 20 ? 0 : 0.85, 6)
  })

  it('draws a short cross along the direction at every fourth vertex that is painted', () => {
    // Painted from vertex 10 on, just under the threshold at vertex 12.
    const paint = paintOf('direction', v => v < 10 ? 0 : v === 12 ? LINE_FROM - 0.01 : 0.9)
    const { positions, normals } = directionLines(surface, paint, 0.5)
    const wanted = [16, 20, 24, 28, 32, 36]
    expect(LINE_EVERY).toBe(4)
    expect(positions.length).toBe(wanted.length * 12)
    expect(normals.length).toBe(positions.length)
    wanted.forEach((v, cross) => {
      const middle = at(surface.positions, v), direction = at(paint.directions, v), normal = at(surface.normals, v)
      // Two lines with the vertex in the middle, as long as asked: one along the direction of the vertex, one across
      // it in the surface.
      const arms = [0, 1].map(arm => {
        const from = at(positions, cross * 4 + arm * 2), to = at(positions, cross * 4 + arm * 2 + 1)
        for (let k = 0; k < 3; k++) expect((from[k] + to[k]) / 2).toBeCloseTo(middle[k], 6)
        expect(Math.hypot(...sub(to, from))).toBeCloseTo(0.5, 6)
        return sub(to, from)
      })
      expect(dot(arms[0], direction) / 0.5).toBeCloseTo(1, 6)
      expect(dot(arms[1], direction)).toBeCloseTo(0, 6)
      expect(dot(arms[1], normal)).toBeCloseTo(0, 6)
      for (let end = 0; end < 4; end++) expect(at(normals, cross * 4 + end)).toEqual(normal)
    })
    // Density and magnetism have no direction.
    expect(directionLines(surface, paintOf('density', () => 1), 0.5).positions.length).toBe(0)
  })

  it('is a skin that hides nothing, lies towards the eye and is drawn over the model', () => {
    const overlay = new PaintOverlay()
    const [skin, lines] = overlay.object.children as [Mesh<BufferGeometry, MeshBasicMaterial>, LineSegments2]
    expect(skin.material).toMatchObject({ transparent: true, depthWrite: false, vertexColors: true, polygonOffset: true })
    expect(skin.material.polygonOffsetFactor).toBeLessThan(0)
    expect(skin.material.polygonOffsetUnits).toBeLessThan(0)
    expect(lines.material.depthWrite).toBe(false)
    expect(lines.renderOrder).toBeGreaterThan(skin.renderOrder)

    // Nothing is shown without a surface, without values, or with the values of another surface.
    expect(overlay.setValues(paintOf('density', () => 1))).toBe(false)
    overlay.setSurface(surface, 0.5)
    expect(skin.visible).toBe(false)
    expect(overlay.setValues({ kind: 'density', values: new Float32Array(7), directions: new Float32Array(0) })).toBe(false)
    expect(skin.visible).toBe(false)

    const density = paintOf('density', v => (v - 20) / 20)
    expect(overlay.setValues(density)).toBe(true)
    expect(skin.visible).toBe(true)
    expect(lines.visible).toBe(false)
    const colour = skin.geometry.getAttribute('color') as BufferAttribute
    expect(colour.itemSize).toBe(4)
    expect(colour.array).toEqual(paintColours(density))
    expect(skin.geometry.getAttribute('position').array).toBe(surface.positions)
    expect(skin.geometry.getAttribute('normal').array).toBe(surface.normals)

    // Another kind colours the same skin again; a direction has its lines.
    const version = colour.version
    expect(overlay.setValues(paintOf('direction', () => 1))).toBe(true)
    expect(skin.geometry.getAttribute('color')).toBe(colour)
    expect(colour.version).toBeGreaterThan(version)
    expect(lines.visible).toBe(true)
    expect(lines.geometry.instanceCount).toBe(20)
    // Raised over what lies on the model: every vertex of the skin by its own measure, and the lines go up with
    // the skin, along the normals of the surface. With nothing on the model that is twice the base everywhere.
    const raisedBy = skin.geometry.getAttribute('raisedBy') as BufferAttribute
    expect([raisedBy.itemSize, raisedBy.count]).toEqual([1, 40])
    expect([...raisedBy.array]).toEqual(new Array(40).fill(0))
    const low = lines.geometry.getAttribute('instanceStart').getZ(0), raisedVersion = raisedBy.version
    overlay.raise(0.125, null, 1)
    expect(raisedBy.version).toBeGreaterThan(raisedVersion)
    expect([...raisedBy.array]).toEqual(new Array(40).fill(0.25))
    expect(lines.geometry.instanceCount).toBe(20)
    expect(lines.geometry.getAttribute('instanceStart').getZ(0)).toBeCloseTo(low + 0.25, 6)
    // A cube of side 2 at the far end of the surface: the skin and the lines go over it there, and only there.
    const cube = { ...emptySnapshot(new Float32Array([36, 0, 0])), sizes: new Float32Array([2]) }
    overlay.raise(0.125, cube, 1)
    expect(raisedBy.getX(36)).toBeCloseTo(0.125 + PAINT_OVER, 6)
    expect(raisedBy.getX(0)).toBeCloseTo(0.25, 6)
    const starts = lines.geometry.getAttribute('instanceStart')
    expect(starts.getZ(0)).toBeCloseTo(low + 0.25, 6)                    // the cross at vertex 0
    expect(starts.getZ(18)).toBeCloseTo(low + 0.125 + PAINT_OVER, 6)     // the two lines of the cross at vertex 36
    expect(starts.getZ(19)).toBeCloseTo(low + 0.125 + PAINT_OVER, 6)

    let disposed = 0
    lines.geometry.addEventListener('dispose', () => { disposed++ })
    skin.geometry.addEventListener('dispose', () => { disposed++ })
    expect(overlay.setValues(null)).toBe(false)
    expect(disposed).toBe(1)
    expect(skin.visible || lines.visible).toBe(false)
    overlay.setSurface(null, 0)
    expect(disposed).toBe(2)
    overlay.dispose()
  })
})

describe('the paint over the cubes', () => {
  // A flat sheet of 61 by 41 vertices, 0.1 apart, cut into triangles: 6 wide and 4 deep.
  const across = 61, deep = 41, step = 0.1
  const sheet: PaintSurface = (() => {
    const positions = new Float32Array(across * deep * 3), normals = new Float32Array(across * deep * 3)
    const indices: number[] = []
    for (let j = 0; j < deep; j++) {
      for (let i = 0; i < across; i++) {
        const v = j * across + i
        positions.set([i * step, j * step, 0], v * 3)
        normals[v * 3 + 2] = 1
        if (i + 1 < across && j + 1 < deep) indices.push(v, v + 1, v + across, v + 1, v + across + 1, v + across)
      }
    }
    return { positions, normals, indices: new Uint32Array(indices) }
  })()
  /** Cubes on the sheet: small ones at its left end, large ones at its right end, none in the middle. */
  const cubes = ((): Snapshot => {
    const points: number[] = [], sizes: number[] = []
    for (let y = 0.05; y < 4; y += 0.1) for (let x = 0.05; x < 1.5; x += 0.1) { points.push(x, y, 0); sizes.push(0.1) }
    for (let y = 0.2; y < 4; y += 0.4) for (let x = 4.6; x < 6; x += 0.4) { points.push(x, y, 0); sizes.push(0.4) }
    return { ...emptySnapshot(new Float32Array(points)), sizes: new Float32Array(sizes) }
  })()
  const base = 0.01

  it('knows the cell of every vertex and the longest edge of the surface', () => {
    const grid = liftGrid(sheet)
    expect(grid.edge).toBeCloseTo(step * Math.SQRT2, 6)
    expect(grid.cell).toBeCloseTo(Math.hypot(6, 4) * 0.02, 6)
    expect(grid.heights.length).toBe(grid.cells[0] * grid.cells[1] * grid.cells[2])
    expect(grid.cellOf.length).toBe(across * deep)
    expect(Math.max(...grid.cellOf)).toBeLessThan(grid.heights.length)
    // A surface without a vertex has a grid of one cell, and no lifts.
    const none = liftGrid({ positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) })
    expect(none.heights.length).toBe(1)
    expect(paintLifts(none, cubes, 1, base).length).toBe(0)
  })

  it('lies just over the cubes that stand at a place, and close to the surface where they are small or none', () => {
    const grid = liftGrid(sheet), lifts = paintLifts(grid, cubes, 1, base)
    const liftAt = (x: number, y: number): number => lifts[Math.round(y / step) * across + Math.round(x / step)]
    expect(lifts.length).toBe(across * deep)
    // Among the small cubes: over their tops, 0.05 high. Among the large ones: over theirs, 0.2 high.
    expect(liftAt(0.5, 2)).toBeCloseTo(base + 0.05 * PAINT_OVER, 6)
    expect(liftAt(5.4, 2)).toBeCloseTo(base + 0.2 * PAINT_OVER, 6)
    // In the middle, far from every cube: just over the quads.
    expect(liftAt(3, 2)).toBeCloseTo(base * 2, 6)
    expect(Math.min(...lifts)).toBeCloseTo(base * 2, 6)
    expect(Math.max(...lifts)).toBeCloseTo(base + 0.2 * PAINT_OVER, 6)
  })

  it('is over the top of every cube that a triangle of a vertex may lie over', () => {
    for (const scale of [1, 0.35]) {
      const grid = liftGrid(sheet), lifts = paintLifts(grid, cubes, scale, base)
      let checked = 0
      for (let v = 0; v < lifts.length; v++) {
        for (let row = 0; row < cubes.sizes.length; row++) {
          const side = cubes.sizes[row] * scale
          const away = Math.hypot(sheet.positions[v * 3] - cubes.points[row * 3], sheet.positions[v * 3 + 1] - cubes.points[row * 3 + 1])
          if (away > side * Math.SQRT1_2 + grid.edge) continue
          checked++
          expect(lifts[v]).toBeGreaterThan(side / 2)
        }
      }
      expect(checked).toBeGreaterThan(5000)
    }
  })

  it('follows the scale of the cubes, has no cubes to go over when there are none, and writes into its array', () => {
    const grid = liftGrid(sheet), out = new Float32Array(across * deep)
    expect(paintLifts(grid, cubes, 0.35, base, out)).toBe(out)
    expect(Math.max(...out)).toBeCloseTo(base + 0.2 * 0.35 * PAINT_OVER, 6)
    expect([...new Set(paintLifts(grid, null, 1, base, out))]).toEqual([Math.fround(base * 2)])
    expect(paintLifts(grid, cubes, 1, base, new Float32Array(3))).not.toHaveLength(3)
    // With nothing drawn nearer to the eye and no cubes, the paint lies on the surface itself.
    expect(Math.max(...paintLifts(grid, null, 1, 0))).toBe(0)
  })
})

describe('the ring of the brush', () => {
  it('is a closed circle of the radius around the point, in the plane of the surface', () => {
    const point: V = [1, -2, 0.5]
    for (const normal of [[0, 0, 1], [1, 0, 0], [0, -3, 0], [0.3, 0.5, -0.8], [1, 1, 1]] as V[]) {
      const ring = ringPoints(point, normal, 0.25, 48)
      expect(ring.length).toBe(49 * 3)
      expect(at(ring, 48)).toEqual(at(ring, 0))
      for (let i = 0; i < 48; i++) {
        const from = sub(at(ring, i), point)
        expect(Math.hypot(...from)).toBeCloseTo(0.25, 5)
        expect(dot(from, normal)).toBeCloseTo(0, 5)
        // Evenly round: every step is the same chord.
        expect(Math.hypot(...sub(at(ring, i + 1), at(ring, i)))).toBeCloseTo(2 * 0.25 * Math.sin(Math.PI / 48), 5)
      }
    }
  })
})

describe('the ring of the brush on the model', () => {
  /** The nearest place on a box around the origin with these half sides, for a point outside it or on it. */
  const onBox = (half: V): Closest => (from, to) => {
    for (let k = 0; k < 3; k++) to[k] = Math.min(half[k], Math.max(-half[k], from[k]))
    if (to.every((value, k) => value === from[k])) {
      // Inside: out through the nearest face.
      let nearest = 0
      for (let k = 1; k < 3; k++) if (half[k] - Math.abs(from[k]) < half[nearest] - Math.abs(from[nearest])) nearest = k
      to[nearest] = from[nearest] < 0 ? -half[nearest] : half[nearest]
    }
    return true
  }
  const onSphere = (radius: number): Closest => (from, to) => {
    const length = Math.hypot(...from)
    for (let k = 0; k < 3; k++) to[k] = (from[k] / length) * radius
    return true
  }
  const distance = (a: V, b: V): number => Math.hypot(...sub(a, b))

  it('is the circle itself on a flat face', () => {
    const point: V = [0.1, -0.2, 1], ring = ringOnSurface(point, [0, 0, 1], 0.3, onBox([2, 2, 1]), 32)
    expect(ring).toEqual(ringPoints(point, [0, 0, 1], 0.3, 32))
  })

  it('goes round a sharp edge onto the next face, one radius away all the way', () => {
    // On top of a box, 0.1 from the edge at x = 1, with a brush of 0.3.
    const point: V = [0.9, 0, 1], ring = ringOnSurface(point, [0, 0, 1], 0.3, onBox([1, 2, 1]), 64)
    let onTop = 0, onSide = 0
    for (let i = 0; i <= 64; i++) {
      const p = at(ring, i)
      expect(distance(p, point)).toBeGreaterThan(0.3 * 0.97)
      expect(distance(p, point)).toBeLessThan(0.3 * 1.01)
      if (p[2] === 1) onTop++
      else {
        // On the side face, below the edge.
        expect(p[0]).toBe(1)
        expect(p[2]).toBeLessThan(1)
        onSide++
      }
    }
    expect(onTop).toBeGreaterThan(30)
    expect(onSide).toBeGreaterThan(10)
    expect(at(ring, 64)).toEqual(at(ring, 0))
  })

  it('lies on a ball, one radius from the middle', () => {
    // A brush half as wide as the ball: the plane of the ring is well off the surface.
    const point: V = [0, 0, 1], ring = ringOnSurface(point, [0, 0, 1], 0.5, onSphere(1), 48)
    for (let i = 0; i < 48; i++) {
      const p = at(ring, i)
      expect(Math.hypot(...p)).toBeCloseTo(1, 5)
      expect(distance(p, point)).toBeGreaterThan(0.5 * 0.97)
      expect(distance(p, point)).toBeLessThan(0.5 * 1.01)
    }
  })

  it('stays in the plane where there is no surface near', () => {
    const point: V = [0, 0, 0], ring = ringOnSurface(point, [0, 1, 0], 0.2, () => false, 16)
    expect(ring).toEqual(ringPoints(point, [0, 1, 0], 0.2, 16))
  })
})

describe('the changes to the shaders', () => {
  /** The shader of a three.js material as it is before a change, and after the changes of `material`. */
  function changed(material: Material, of: 'lambert' | 'standard' | 'basic'): {
    before: { vertexShader: string; fragmentShader: string }
    after: { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> }
  } {
    const before = { vertexShader: ShaderLib[of].vertexShader, fragmentShader: ShaderLib[of].fragmentShader }
    const after = { ...before, uniforms: {} }
    material.onBeforeCompile(after as never, null as never)
    return { before, after }
  }

  it('find their places in the shaders of three.js', () => {
    const lift = { value: 0.5 }
    const cubes = new Cubes(lift)
    cubes.set(cloudOf(4), 1)
    const material = (cubes.object.children[0] as InstancedMesh).material as Material
    const { before, after } = changed(material, 'lambert')
    expect(after.vertexShader).not.toBe(before.vertexShader)
    expect(after.vertexShader).toContain('vInBox = position;')
    expect(after.vertexShader).toMatch(/gl_Position\.z = [^\n]*nearerBy[^\n]*\n\}$/)
    expect(after.fragmentShader).toContain('diffuseColor.rgb *= mix(')
    expect(after.uniforms.nearerBy).toBe(lift)
    expect(material.customProgramCacheKey()).toBe('boxEdges,nearer')

    const skin = changeShader(new MeshBasicMaterial(), RAISED)
    const basic = changed(skin, 'basic')
    expect(basic.after.vertexShader).toMatch(/^attribute float raisedBy;\n/)
    expect(basic.after.vertexShader).toContain('transformed += normal * raisedBy;')
    expect(basic.after.fragmentShader).toBe(basic.before.fragmentShader)
    // Differently changed materials of one kind must not share a program.
    expect(changeShader(new MeshBasicMaterial(), nearer(lift)).customProgramCacheKey()).not.toBe(skin.customProgramCacheKey())
    expect(changeShader(new MeshBasicMaterial(), BOX_EDGES).customProgramCacheKey()).not.toBe(skin.customProgramCacheKey())
  })
})

describe('the speed of drawing', () => {
  it('builds a snapshot of 12,289 cubes, and one with its quads, in under 10 ms', () => {
    const cloud = cloudOf(12289)
    // A result of that size: the cubes with a lattice of about as many quads over them.
    const sheet = sheetOf(111), final = cloudOf(112 * 112)
    final.quads = sheet.quads
    const cubes = new Cubes({ value: 0 }), quads = new Quads({ face: 0, edge: 0 }, { value: 0 })
    const best = (work: () => void): number => {
      let least = Infinity
      for (let i = 0; i < 12; i++) {
        const began = performance.now()
        work()
        least = Math.min(least, performance.now() - began)
      }
      return least
    }
    // A paint surface as fine as the blob's: 40,962 vertices on the same sphere, with edges of 1.5% of its size.
    const fine = cloudOf(40962)
    const grid = { ...liftGrid({ positions: fine.points, normals: fine.normals, indices: new Uint32Array(0) }), edge: 0.06 }
    const lifts = new Float32Array(40962)
    // What setResult does for a snapshot of a run that streams, and for the final one, while paint is shown.
    const streaming = best(() => {
      cubeSides(cloud.sizes); quads.set(cloud); cubes.set(cloud, 1); paintLifts(grid, cloud, 1, 0, lifts)
    })
    const joined = best(() => {
      cubeSides(final.sizes); quads.set(final); cubes.set(final, ON_QUADS); paintLifts(grid, final, ON_QUADS, 0.02, lifts)
    })
    expect(final.quads.length / 4).toBeGreaterThan(12289)
    expect(streaming).toBeLessThan(10)
    expect(joined).toBeLessThan(10)
  })
})
