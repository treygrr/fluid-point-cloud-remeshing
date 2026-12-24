// The quads of a result: faces, each in one shade, and their edges as lines.
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial } from 'three'
import type { IUniform } from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { Snapshot } from '../../engine/types'
import { changeShader, nearer } from './shaders'
import { smoothNormals } from './smooth'

export interface QuadFaces {
  positions: Float32Array      // xyz of four corners per quad, in the order of the quad
  normals: Float32Array        // the normal of the quad at each of its corners
  indices: Uint32Array         // two triangles per quad, wound as the quad
}

/** The quads as triangles. Every quad has corners of its own, so that it is one flat shade: its normal is the one
 *  that its two diagonals share. It is cut along the shorter diagonal. */
export function quadFaces(points: Float32Array, quads: Uint32Array): QuadFaces {
  const count = quads.length >> 2
  const positions = new Float32Array(count * 12), normals = new Float32Array(count * 12)
  const indices = new Uint32Array(count * 6)
  for (let q = 0; q < count; q++) {
    const o = q * 12, a = quads[q * 4] * 3, b = quads[q * 4 + 1] * 3, c = quads[q * 4 + 2] * 3, d = quads[q * 4 + 3] * 3
    for (let k = 0; k < 3; k++) {
      positions[o + k] = points[a + k]; positions[o + 3 + k] = points[b + k]
      positions[o + 6 + k] = points[c + k]; positions[o + 9 + k] = points[d + k]
    }
    const ux = points[c] - points[a], uy = points[c + 1] - points[a + 1], uz = points[c + 2] - points[a + 2]
    const vx = points[d] - points[b], vy = points[d + 1] - points[b + 1], vz = points[d + 2] - points[b + 2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz) || 1
    nx /= length; ny /= length; nz /= length
    for (let k = 0; k < 12; k += 3) { normals[o + k] = nx; normals[o + k + 1] = ny; normals[o + k + 2] = nz }
    const v = q * 4, i = q * 6
    if (ux * ux + uy * uy + uz * uz <= vx * vx + vy * vy + vz * vz) {
      indices[i] = v; indices[i + 1] = v + 1; indices[i + 2] = v + 2
      indices[i + 3] = v; indices[i + 4] = v + 2; indices[i + 5] = v + 3
    } else {
      indices[i] = v; indices[i + 1] = v + 1; indices[i + 2] = v + 3
      indices[i + 3] = v + 1; indices[i + 4] = v + 2; indices[i + 5] = v + 3
    }
  }
  return { positions, normals, indices }
}

/** Every edge of the quads, or of faces with `each` corners, once, as two rows of the points, the lower row first. */
export function quadEdges(quads: Uint32Array, each = 4): Uint32Array {
  let size = 16
  while (size < quads.length * 2) size *= 2
  // A table of the edges met so far. The higher row is kept one up, so that 0 is an empty place.
  const lows = new Uint32Array(size), highs = new Uint32Array(size), mask = size - 1
  const edges = new Uint32Array(quads.length * 2)
  let count = 0
  for (let q = 0; q < quads.length; q += each) {
    for (let k = 0; k < each; k++) {
      const a = quads[q + k], b = quads[q + (k + 1 === each ? 0 : k + 1)], low = a < b ? a : b, high = (a < b ? b : a) + 1
      let hash = Math.imul(low, 0x9e3779b1) + high
      hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b)
      let place = (hash ^ (hash >>> 13)) & mask
      while (highs[place] !== 0 && (highs[place] !== high || lows[place] !== low)) place = (place + 1) & mask
      if (highs[place] !== 0) continue
      lows[place] = low; highs[place] = high
      edges[count++] = low; edges[count++] = high - 1
    }
  }
  return edges.slice(0, count)
}

/** The two ends of every edge, xyz each: what lines of a width are drawn from. `edges` holds two rows of `points`
 *  per edge. */
export function edgeLines(points: Float32Array, edges: Uint32Array): Float32Array {
  const lines = new Float32Array(edges.length * 3)
  for (let e = 0, o = 0; e < edges.length; e++, o += 3) {
    const p = edges[e] * 3
    lines[o] = points[p]; lines[o + 1] = points[p + 1]; lines[o + 2] = points[p + 2]
  }
  return lines
}

const BARE_EDGE = 0xb9c4d4

/** The quads in the scene. */
export class Quads {
  readonly object = new Group()
  private readonly faces: Mesh<BufferGeometry, MeshStandardMaterial>
  private readonly edges: LineSegments2
  private any = false
  private mesh: Snapshot | null = null           // the one whose quads are drawn
  private flat: Float32Array | null = null       // its normals for flat shading
  private smooth = false
  private withFaces = true
  private withEdges = true

  /** `lift` brings them nearer to the eye, in front of the model that they follow. */
  constructor(private readonly colours: { face: number; edge: number }, lift: IUniform<number>) {
    // The faces a little back in depth, so that their own edges are drawn in front of them.
    this.faces = new Mesh(new BufferGeometry(), changeShader(new MeshStandardMaterial({
      color: colours.face, roughness: 0.8, metalness: 0, side: DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }), nearer(lift)))
    // One pixel of the page wide, also on a screen with finer pixels.
    this.edges = new LineSegments2(new LineSegmentsGeometry(), changeShader(new LineMaterial({
      color: colours.edge, linewidth: 1,
    }), nearer(lift)))
    this.faces.frustumCulled = this.edges.frustumCulled = false
    this.faces.visible = this.edges.visible = false
    this.edges.renderOrder = 1
    this.object.add(this.faces, this.edges)
  }

  /** Which of the two are drawn, when there are quads: the faces, the edges, or both. `bare` edges have nothing but
   *  the dark background behind them, and are drawn light. */
  show(faces: boolean, edges: boolean, bare = false): void {
    this.edges.material.color.set(bare ? BARE_EDGE : this.colours.edge)
    this.withFaces = faces
    this.withEdges = edges
    this.faces.visible = this.any && faces
    this.edges.visible = this.any && edges
  }

  /** Shades the faces smooth, except across hard edges; or each in one shade. */
  setSmooth(smooth: boolean): void {
    if (smooth === this.smooth) return
    this.smooth = smooth
    this.shade()
  }

  private shade(): void {
    const { mesh, flat } = this
    if (!mesh || !flat) return
    let normals = flat
    if (this.smooth) {
      const faces = new Float32Array(flat.length / 4)
      for (let f = 0; f < faces.length; f += 3) for (let k = 0; k < 3; k++) faces[f + k] = flat[f * 4 + k]
      normals = smoothNormals(mesh.quads, 4, faces, mesh.points.length / 3)
    }
    this.faces.geometry.setAttribute('normal', new BufferAttribute(normals, 3))
  }

  /** Draws the quads of `mesh`; null or no quads draws none. Says whether there are any. */
  set(mesh: Snapshot | null): boolean {
    this.faces.geometry.dispose()
    this.edges.geometry.dispose()
    this.faces.geometry = new BufferGeometry()
    this.edges.geometry = new LineSegmentsGeometry()
    this.any = mesh !== null && mesh.quads.length > 0
    this.mesh = this.any ? mesh : null
    this.flat = null
    this.show(this.withFaces, this.withEdges)
    if (!mesh || !this.any) return false
    const { positions, normals, indices } = quadFaces(mesh.points, mesh.quads)
    this.faces.geometry.setAttribute('position', new BufferAttribute(positions, 3))
    this.flat = normals
    this.shade()
    this.faces.geometry.setIndex(new BufferAttribute(indices, 1))
    this.edges.geometry.setPositions(edgeLines(mesh.points, quadEdges(mesh.quads)))
    return true
  }

  dispose(): void {
    this.faces.geometry.dispose()
    this.faces.material.dispose()
    this.edges.geometry.dispose()
    this.edges.material.dispose()
  }
}
