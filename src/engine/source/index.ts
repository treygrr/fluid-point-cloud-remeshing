// The source side of the engine: prepareSource() cleans a loaded mesh and works out everything about it that does not
// depend on the settings of a run. It is done once per model and kept in the session. All distances here are in model
// units, not in percent.
import type { SourceInfo, SourceInput, Vec3 } from '../types'
import { Bvh } from './bvh'
import { cleanMesh, type CleanReport } from './clean'
import { Groups, type EdgeTable } from './edges'
import { buildCornerNormals, buildFaces, buildVertexNormals } from './normals'
import { sampleSurface, type Samples } from './samples'

export { Bvh } from './bvh'
export type { CleanReport } from './clean'
export type { EdgeTable } from './edges'
export type { Samples } from './samples'

export interface PrepareOptions {
  /** Degrees. An edge bent by more than this is sharp: normals do not lean over it. Default 30. */
  sharpAngle?: number
  /** Vertices closer than this share of the diagonal are merged. Default 1e-6. */
  weldTolerance?: number
  onProgress?: (stage: string, fraction: number) => void
}

/** Where a surface query ended. Make one and pass it to many queries; they overwrite it. */
export class SurfaceHit {
  x = 0; y = 0; z = 0
  /** Unit normal, interpolated over the triangle; it does not lean over at sharp edges. */
  nx = 0; ny = 0; nz = 1
  distance = 0
  triangle = -1
  /** Barycentric weights of the triangle's three corners. */
  u = 1; v = 0; w = 0
  /** closestFacing only: false if it had to fall back on a point that faces another way. */
  facing = true
}

export interface FacingOptions {
  /** How much further away than the plain closest point a facing one may be. Default: a tenth of the diagonal. */
  reach?: number
  /** Least dot product of the two normals, exclusive. Default 0. */
  minDot?: number
}

const DEG = Math.PI / 180

export class PreparedSource {
  readonly info: SourceInfo
  readonly cleaning: CleanReport

  /** The cleaned mesh. Vertex and triangle ids everywhere in this module refer to it, not to the input. */
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly edges: EdgeTable
  /** Per triangle, the triangle of the input that it is, or is a part of. */
  readonly origin: Uint32Array
  readonly vertexCount: number
  readonly triangleCount: number

  readonly diagonal: number
  readonly area: number
  readonly closed: boolean

  /** Unit normals: per triangle, per vertex, and per triangle corner (nine numbers per triangle). Corner normals
   *  leave out triangles beyond a sharp edge. */
  readonly faceNormals: Float32Array
  readonly vertexNormals: Float32Array
  readonly cornerNormals: Float32Array
  readonly faceAreas: Float32Array

  /** The tree behind the queries below. */
  readonly bvh: Bvh
  private sampleSet: Samples | null = null

  constructor(input: SourceInput, options: PrepareOptions = {}) {
    const began = performance.now()
    const report = options.onProgress ?? ((): void => {})

    report('Cleaning', 0)
    const mesh = cleanMesh(input.positions, input.indices, options.weldTolerance ?? 1e-6)
    const { positions, indices, edges } = mesh
    this.positions = positions; this.indices = indices; this.edges = edges; this.cleaning = mesh.report
    this.origin = mesh.origin
    this.vertexCount = positions.length / 3
    this.triangleCount = indices.length / 3
    const bboxMin: Vec3 = [Infinity, Infinity, Infinity], bboxMax: Vec3 = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < positions.length; i++) {
      const k = i % 3
      if (positions[i] < bboxMin[k]) bboxMin[k] = positions[i]
      if (positions[i] > bboxMax[k]) bboxMax[k] = positions[i]
    }
    this.diagonal = Math.hypot(bboxMax[0] - bboxMin[0], bboxMax[1] - bboxMin[1], bboxMax[2] - bboxMin[2])

    report('Normals', 0.3)
    const faces = buildFaces(positions, indices)
    this.faceNormals = faces.normals; this.faceAreas = faces.areas; this.area = faces.area
    this.vertexNormals = buildVertexNormals(positions, indices, faces.normals)
    this.cornerNormals = buildCornerNormals(
      positions, indices, faces.normals, this.vertexNormals, Math.cos((options.sharpAngle ?? 30) * DEG))

    report('Search Tree', 0.5)
    const corners = new Float32Array(indices.length * 3)
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i] * 3
      corners[i * 3] = positions[v]; corners[i * 3 + 1] = positions[v + 1]; corners[i * 3 + 2] = positions[v + 2]
    }
    this.bvh = new Bvh(corners, faces.normals)

    report('Facts', 0.9)
    let boundaryEdges = 0
    for (let e = 0; e < edges.count; e++) if (edges.uses[e] === 1) boundaryEdges++
    this.closed = boundaryEdges === 0
    const groups = new Groups(this.vertexCount)
    for (let e = 0; e < edges.count; e++) groups.join(edges.vertices[e * 2], edges.vertices[e * 2 + 1])
    let components = 0
    for (let v = 0; v < this.vertexCount; v++) if (groups.find(v) === v) components++

    report('Ready', 1)
    this.info = {
      name: input.name, triangles: this.triangleCount, vertices: this.vertexCount, bboxMin, bboxMax,
      diagonal: this.diagonal, area: this.area, closed: this.closed, boundaryEdges, components,
      prepareMs: performance.now() - began,
    }
  }

  // ---- Queries -------------------------------------------------------------------------------------------------

  /** The closest surface point. False if nothing lies within maxDistance; `out` is then unchanged. */
  closest(x: number, y: number, z: number, out: SurfaceHit, maxDistance = Infinity): boolean {
    if (!this.bvh.closest(x, y, z, maxDistance)) return false
    this.fill(out)
    return true
  }

  /** The closest point whose triangle faces the same way as the normal (nx, ny, nz), which need not have length 1
   *  unless minDot is given. If there is none within `reach` of the plain closest distance, the plain closest point,
   *  with out.facing false. Always finds something. */
  closestFacing(
    x: number, y: number, z: number, nx: number, ny: number, nz: number, out: SurfaceHit, options?: FacingOptions,
  ): void {
    const { bvh, faceNormals } = this, minDot = options?.minDot ?? 0
    bvh.closest(x, y, z)
    this.fill(out)
    const t = out.triangle * 3
    if (faceNormals[t] * nx + faceNormals[t + 1] * ny + faceNormals[t + 2] * nz > minDot) return
    if (nx === 0 && ny === 0 && nz === 0) { out.facing = false; return }
    const limit = out.distance + (options?.reach ?? 0.1 * this.diagonal)
    if (bvh.closestFacing(x, y, z, nx, ny, nz, minDot, limit)) this.fill(out)
    else out.facing = false
  }

  /** Distance to the closest surface point. */
  distanceTo(x: number, y: number, z: number): number {
    this.bvh.closest(x, y, z)
    return this.bvh.distance
  }

  /** The first point the ray meets, from either side of the surface. */
  raycast(
    ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, out: SurfaceHit, maxDistance = Infinity,
  ): boolean {
    if (!this.bvh.raycast(ox, oy, oz, dx, dy, dz, maxDistance)) return false
    this.fill(out)
    return true
  }

  // ---- Made on demand and kept ---------------------------------------------------------------------------------

  /** `count` points spread evenly by area, from a seeded generator: the same ones every time. The last set asked for
   *  is kept, so treat it as read-only. */
  samples(count: number): Samples {
    count = Math.max(1, Math.round(count))
    if (this.sampleSet?.count !== count) {
      this.sampleSet = sampleSurface(
        this.positions, this.indices, this.cornerNormals, this.faceAreas, this.area, this.bvh.order, count)
    }
    return this.sampleSet
  }

  private fill(out: SurfaceHit): void {
    const { bvh, cornerNormals } = this, o = bvh.tri * 9, v = bvh.v, w = bvh.w, u = 1 - v - w
    out.x = bvh.x; out.y = bvh.y; out.z = bvh.z
    out.distance = bvh.distance
    out.triangle = bvh.tri
    out.u = u; out.v = v; out.w = w
    out.facing = true
    const nx = u * cornerNormals[o] + v * cornerNormals[o + 3] + w * cornerNormals[o + 6]
    const ny = u * cornerNormals[o + 1] + v * cornerNormals[o + 4] + w * cornerNormals[o + 7]
    const nz = u * cornerNormals[o + 2] + v * cornerNormals[o + 5] + w * cornerNormals[o + 8]
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    out.nx = nx * l; out.ny = ny * l; out.nz = nz * l
  }
}

/** Cleans the mesh and works out everything about it that does not depend on the run. The input is not changed.
 *  Throws if it has no usable triangle. */
export function prepareSource(input: SourceInput, options: PrepareOptions = {}): PreparedSource {
  return new PreparedSource(input, options)
}
