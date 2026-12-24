// The cloud as cubes: every row of a snapshot is a box that lies flat on the surface, with its own side and turned by
// its own axes. All of them are drawn in one call.
import {
  BoxGeometry, Color, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh, MeshLambertMaterial,
} from 'three'
import type { IUniform } from 'three'
import type { Snapshot } from '../../engine/types'
import { BOX_EDGES, changeShader, nearer } from './shaders'

export const CUBE_COLOUR = 0xf0913a
/** Of a vertex that joining added: it is no cube of the cloud. */
export const ADDED_COLOUR = 0xf3efe2
/** The side of a cube that sits on a corner of the quads, as a part of its own. */
export const ON_QUADS = 0.35

const ADDED = 4                // Snapshot.kinds: added by joining

/** One 4 by 4 matrix per row, columns first, as three.js keeps them: a box of side 1 around the origin becomes the
 *  cube of the row. Its sides run along the axis of the row, along normal x axis and along the normal, each
 *  `sizes[row] * scale` long, and its middle is the point of the row. */
export function cubeMatrices(mesh: Snapshot, scale = 1, out?: Float32Array): Float32Array {
  const { points, normals, axes, sizes } = mesh, rows = sizes.length
  const m = out && out.length >= rows * 16 ? out : new Float32Array(rows * 16)
  for (let row = 0, i = 0, o = 0; row < rows; row++, i += 3, o += 16) {
    const side = sizes[row] * scale
    const ax = axes[i], ay = axes[i + 1], az = axes[i + 2], nx = normals[i], ny = normals[i + 1], nz = normals[i + 2]
    m[o] = ax * side; m[o + 1] = ay * side; m[o + 2] = az * side; m[o + 3] = 0
    m[o + 4] = (ny * az - nz * ay) * side; m[o + 5] = (nz * ax - nx * az) * side; m[o + 6] = (nx * ay - ny * ax) * side
    m[o + 7] = 0
    m[o + 8] = nx * side; m[o + 9] = ny * side; m[o + 10] = nz * side; m[o + 11] = 0
    m[o + 12] = points[i]; m[o + 13] = points[i + 1]; m[o + 14] = points[i + 2]; m[o + 15] = 1
  }
  return m
}

/** Red, green and blue per row, as three.js reckons with colours: the colour of the cubes, and the second colour for
 *  the rows that joining added. */
export function cubeColours(kinds: Uint8Array, out?: Float32Array): Float32Array {
  const rows = kinds.length, c = out && out.length >= rows * 3 ? out : new Float32Array(rows * 3)
  const cube = new Color(CUBE_COLOUR), added = new Color(ADDED_COLOUR)
  for (let row = 0, o = 0; row < rows; row++, o += 3) {
    const colour = kinds[row] === ADDED ? added : cube
    c[o] = colour.r; c[o + 1] = colour.g; c[o + 2] = colour.b
  }
  return c
}

/** The sides of the rows: the mean and the largest; both 0 when there are none. */
export function cubeSides(sizes: Float32Array): { mean: number; largest: number } {
  let sum = 0, largest = 0
  for (let row = 0; row < sizes.length; row++) {
    sum += sizes[row]
    if (sizes[row] > largest) largest = sizes[row]
  }
  return { mean: sizes.length ? sum / sizes.length : 0, largest }
}

/** The cubes in the scene. */
export class Cubes {
  readonly object = new Group()
  private readonly box = new BoxGeometry(1, 1, 1)
  private readonly material: MeshLambertMaterial
  private mesh: InstancedMesh<BoxGeometry, MeshLambertMaterial> | null = null
  private room = 0                 // rows that the mesh can hold

  /** `lift` brings the cubes nearer to the eye by as much as the quads that they sit on. */
  constructor(lift: IUniform<number>) {
    this.material = changeShader(new MeshLambertMaterial(), BOX_EDGES, nearer(lift))
  }

  /** Draws the rows of `mesh` at `scale` of their sides; null or no rows draws none. */
  set(mesh: Snapshot | null, scale: number): void {
    const rows = mesh ? mesh.sizes.length : 0
    if (!mesh || rows === 0) {
      if (this.mesh) this.mesh.count = 0
      return
    }
    const cubes = this.holding(rows)
    cubeMatrices(mesh, scale, cubes.instanceMatrix.array as Float32Array)
    cubeColours(mesh.kinds, cubes.instanceColor!.array as Float32Array)
    cubes.instanceMatrix.needsUpdate = true
    cubes.instanceColor!.needsUpdate = true
    cubes.count = rows
  }

  /** The mesh, with room for `rows`: a larger one takes its place when it is too small. */
  private holding(rows: number): InstancedMesh<BoxGeometry, MeshLambertMaterial> {
    if (this.mesh && rows <= this.room) return this.mesh
    this.drop()
    this.room = Math.max(1024, Math.ceil(rows * 1.25))
    const mesh = new InstancedMesh(this.box, this.material, this.room)
    mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(this.room * 3), 3)
    mesh.frustumCulled = false     // the cubes are wherever the model is, and that is in view
    this.object.add(mesh)
    this.mesh = mesh
    return mesh
  }

  private drop(): void {
    if (!this.mesh) return
    this.object.remove(this.mesh)
    this.mesh.dispose()
    this.mesh = null
    this.room = 0
  }

  dispose(): void {
    this.drop()
    this.box.dispose()
    this.material.dispose()
  }
}
