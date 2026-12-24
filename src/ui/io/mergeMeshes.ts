// Turns whatever a three.js loader returned into one indexed, welded triangle mesh.
import { BufferGeometry, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three'
import type { Object3D } from 'three'

export interface TriangleMesh { positions: Float32Array; indices: Uint32Array }

/** Every mesh under `root`, with its world transform applied. Null when there is not a single triangle. */
export function mergeMeshes(root: Object3D): TriangleMesh | null {
  root.updateMatrixWorld(true)
  const parts: { geometry: BufferGeometry; matrix: Matrix4 }[] = []
  root.traverse(object => {
    if (!(object instanceof Mesh) || !(object.geometry instanceof BufferGeometry)) return
    if (!object.geometry.getAttribute('position')) return
    if (object instanceof InstancedMesh) {
      for (let i = 0; i < object.count; i++) {
        const matrix = new Matrix4()
        object.getMatrixAt(i, matrix)
        parts.push({ geometry: object.geometry, matrix: matrix.premultiply(object.matrixWorld) })
      }
    } else {
      parts.push({ geometry: object.geometry, matrix: object.matrixWorld })
    }
  })

  let corners = 0
  for (const { geometry } of parts) corners += cornerCount(geometry)
  const soup = new Float32Array(corners * 3)
  const v = new Vector3()
  let at = 0
  for (const { geometry, matrix } of parts) {
    const position = geometry.getAttribute('position'), index = geometry.getIndex()
    const mirrored = matrix.determinant() < 0            // a mirroring transform turns the triangles inside out
    const count = cornerCount(geometry)
    for (let i = 0; i < count; i++) {
      const corner = mirrored && i % 3 !== 0 ? i + (i % 3 === 1 ? 1 : -1) : i
      v.fromBufferAttribute(position, index ? index.getX(corner) : corner).applyMatrix4(matrix)
      soup[at++] = v.x; soup[at++] = v.y; soup[at++] = v.z
    }
  }
  return weldSoup(soup)
}

function cornerCount(geometry: BufferGeometry): number {
  const count = geometry.getIndex()?.count ?? geometry.getAttribute('position').count
  return count - (count % 3)
}

/** Joins corners at exactly the same place. Triangles without area by index, or with a coordinate that is not a
 *  number, are left out. Null when nothing is left. */
export function weldSoup(soup: Float32Array): TriangleMesh | null {
  const corners = Math.floor(soup.length / 9) * 3
  for (let i = 0; i < soup.length; i++) if (soup[i] === 0) soup[i] = 0      // -0 and 0 are the same place
  const bits = new Uint32Array(soup.buffer, soup.byteOffset, soup.length)
  let size = 16
  while (size < corners * 2) size *= 2
  const table = new Int32Array(size).fill(-1)            // open addressing; holds vertex ids
  const positions = new Float32Array(corners * 3), positionBits = new Uint32Array(positions.buffer)
  const indices = new Uint32Array(corners)
  let vertices = 0, written = 0

  const vertexAt = (corner: number): number => {
    const x = bits[corner * 3], y = bits[corner * 3 + 1], z = bits[corner * 3 + 2]
    let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d)
    h ^= h >>> 15
    h = Math.imul(h, 0x2c1b3c6d)
    let slot = (h ^ (h >>> 13)) & (size - 1)
    for (;;) {
      const id = table[slot]
      if (id < 0) {
        table[slot] = vertices
        positionBits[vertices * 3] = x; positionBits[vertices * 3 + 1] = y; positionBits[vertices * 3 + 2] = z
        return vertices++
      }
      if (positionBits[id * 3] === x && positionBits[id * 3 + 1] === y && positionBits[id * 3 + 2] === z) return id
      slot = (slot + 1) & (size - 1)
    }
  }

  for (let t = 0; t < corners; t += 3) {
    let finite = true
    for (let k = 0; k < 9; k++) finite = finite && Number.isFinite(soup[t * 3 + k])
    if (!finite) continue
    const a = vertexAt(t), b = vertexAt(t + 1), c = vertexAt(t + 2)
    if (a === b || b === c || c === a) continue
    indices[written++] = a; indices[written++] = b; indices[written++] = c
  }
  if (written === 0) return null
  return { positions: positions.slice(0, vertices * 3), indices: indices.slice(0, written) }
}
