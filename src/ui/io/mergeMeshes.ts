// Turns whatever a three.js loader returned into one indexed, welded triangle mesh, and keeps what the file has for its
// triangles besides: texture places, normals, painted colours and materials.
import { BufferGeometry, Color, InstancedMesh, Matrix3, Matrix4, Mesh, SRGBColorSpace, Vector3 } from 'three'
import type { Material, MeshStandardMaterial, Object3D } from 'three'
import type { Skin } from '../../engine/bake/types'

export interface TriangleMesh { positions: Float32Array; indices: Uint32Array }
/** `materials` are those that `skin.material` counts. */
export interface MergedMesh extends TriangleMesh { skin: Skin; materials: Material[] }
interface Part { geometry: BufferGeometry; matrix: Matrix4; materials: Material[] }

/** Every mesh under `root`, with its world transform applied. Null when there is not a single triangle. */
export function mergeMeshes(root: Object3D): MergedMesh | null {
  root.updateMatrixWorld(true)
  const parts: Part[] = []
  root.traverse(object => {
    if (!(object instanceof Mesh) || !(object.geometry instanceof BufferGeometry)) return
    if (!object.geometry.getAttribute('position')) return
    const materials = [object.material].flat() as Material[]
    if (object instanceof InstancedMesh) {
      for (let i = 0; i < object.count; i++) {
        const matrix = new Matrix4()
        object.getMatrixAt(i, matrix)
        parts.push({ geometry: object.geometry, matrix: matrix.premultiply(object.matrixWorld), materials })
      }
    } else {
      parts.push({ geometry: object.geometry, matrix: object.matrixWorld, materials })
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
  const welded = weldSoup(soup)
  return welded && { positions: welded.positions, indices: welded.indices, ...readSkin(parts, welded.from) }
}

/** What the parts have for the triangles in `from`, which count through all of them. */
function readSkin(parts: Part[], from: Uint32Array): { skin: Skin; materials: Material[] } {
  const count = from.length, materials = [...new Set(parts.flatMap(part => part.materials))]
  const any = (name: string): boolean => parts.some(({ geometry }) => geometry.getAttribute(name) !== undefined)
  const uvs = any('uv') ? new Float32Array(count * 6) : null, colors = any('color') ? new Uint8Array(count * 9).fill(255) : null
  // Normals only when every part has them: the engine makes better ones than none.
  const normals = parts.every(({ geometry }) => geometry.getAttribute('normal') !== undefined) ? new Int16Array(count * 9) : null
  const material = materials.length > 1 ? new Uint16Array(count) : null, n = new Vector3(), c = new Color()
  let start = 0, t = 0
  for (const { geometry, matrix, materials: own } of parts) {
    const index = geometry.getIndex(), triangles = cornerCount(geometry) / 3, mirrored = matrix.determinant() < 0, turn = new Matrix3().getNormalMatrix(matrix)
    const normal = geometry.getAttribute('normal'), color = geometry.getAttribute('color'), { groups } = geometry
    // A material may use another set of texture places than the first.
    const uvOf = own.map(m => {
      const { map, normalMap } = m as Partial<MeshStandardMaterial>, channel = map?.channel ?? normalMap?.channel ?? 0
      return geometry.getAttribute(channel > 0 ? `uv${channel}` : 'uv') ?? geometry.getAttribute('uv')
    })
    let group = 0
    for (; t < count && from[t] < start + triangles; t++) {
      const local = from[t] - start
      while (group + 1 < groups.length && local * 3 >= groups[group].start + groups[group].count) group++
      const which = own.length > 1 ? Math.min(own.length - 1, groups[group]?.materialIndex ?? 0) : 0, uv = uvOf[which]
      if (material) material[t] = materials.indexOf(own[which])
      for (let k = 0; k < 3; k++) {
        const corner = local * 3 + (mirrored && k > 0 ? 3 - k : k), v = index ? index.getX(corner) : corner
        if (uvs && uv) { uvs[t * 6 + k * 2] = uv.getX(v); uvs[t * 6 + k * 2 + 1] = uv.getY(v) }
        if (normals) {
          n.fromBufferAttribute(normal, v).applyMatrix3(turn).normalize()
          normals[t * 9 + k * 3] = Math.round(n.x * 32767); normals[t * 9 + k * 3 + 1] = Math.round(n.y * 32767); normals[t * 9 + k * 3 + 2] = Math.round(n.z * 32767)
        }
        if (colors && color) {
          const { r, g, b } = c.fromBufferAttribute(color as Parameters<Color['fromBufferAttribute']>[0], v).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace)
          colors.set([r, g, b].map(x => Math.round(255 * Math.min(1, Math.max(0, x)))), t * 9 + k * 3)
        }
      }
    }
    start += triangles
  }
  return { skin: { uvs, normals, colors, material }, materials }
}

function cornerCount(geometry: BufferGeometry): number {
  const count = geometry.getIndex()?.count ?? geometry.getAttribute('position').count
  return count - (count % 3)
}

/** Joins corners at exactly the same place. Triangles without area by index, or with a coordinate that is not a
 *  number, are left out; `from` has the triangle that each one left was. Null when nothing is left. */
export function weldSoup(soup: Float32Array): (TriangleMesh & { from: Uint32Array }) | null {
  const corners = Math.floor(soup.length / 9) * 3
  for (let i = 0; i < soup.length; i++) if (soup[i] === 0) soup[i] = 0      // -0 and 0 are the same place
  const bits = new Uint32Array(soup.buffer, soup.byteOffset, soup.length)
  let size = 16
  while (size < corners * 2) size *= 2
  const table = new Int32Array(size).fill(-1)            // open addressing; holds vertex ids
  const positions = new Float32Array(corners * 3), positionBits = new Uint32Array(positions.buffer)
  const indices = new Uint32Array(corners), from = new Uint32Array(corners / 3)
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
    from[written / 3] = t / 3
    indices[written++] = a; indices[written++] = b; indices[written++] = c
  }
  if (written === 0) return null
  return { positions: positions.slice(0, vertices * 3), indices: indices.slice(0, written), from: from.slice(0, written / 3) }
}
