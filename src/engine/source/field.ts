// F, the field surface (docs/DESIGN.md, section 2.1): the cleaned model cut by rows so that no edge is much longer
// than 1% of its diagonal. Paint, the cross field and the spacing live on its vertices, and cubes are kept on it. It
// depends on the model alone: no setting and no stroke changes it.
//
// What is sharp and which way a face looks is taken from the model's faces, never from the pieces they are cut into.
import { K, type BuildField, type FieldSurface, type Tessellation } from '../remesh/contract'
import { Bvh } from './bvh'
import { buildEdges } from './edges'
import type { FacingOptions, PreparedSource, SurfaceHit } from './index'
import { buildVertexNormals } from './normals'
import { tessellate } from './tessellate'

class Field implements FieldSurface {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly parent: Uint32Array
  readonly childStart: Uint32Array
  readonly sourceVertices: number
  readonly edgeStart: Uint32Array
  readonly edgeSegments: Uint32Array
  readonly vertexCount: number
  readonly triangleCount: number
  readonly faceNormals: Float32Array
  readonly cornerNormals: Float32Array
  readonly vertexNormals: Float32Array
  readonly vertexAreas: Float32Array
  readonly adjStart: Uint32Array
  readonly adj: Uint32Array
  readonly adjLength: Float32Array

  private readonly bvh: Bvh
  private readonly reach: number           // how much further than the closest point a facing one may be

  // The grid over the vertices: cubic cells counted from the lowest corner of the model, x before y before z.
  private readonly cell: number
  private readonly low = new Float64Array(3)
  private readonly cells = new Int32Array(3)
  private readonly cellStart: Uint32Array  // cell c holds cellItems[cellStart[c] .. cellStart[c + 1] - 1], rising
  private readonly cellItems: Uint32Array

  constructor(source: PreparedSource, mesh: Tessellation) {
    const { positions, indices, parent, childStart } = mesh
    this.positions = positions; this.indices = indices
    this.parent = parent; this.childStart = childStart; this.sourceVertices = mesh.sourceVertices
    this.edgeStart = mesh.edgeStart; this.edgeSegments = mesh.edgeSegments
    const vertices = this.vertexCount = positions.length / 3, triangles = this.triangleCount = indices.length / 3
    this.reach = 0.1 * source.diagonal
    const p = positions

    // A piece looks the way its model triangle does.
    const faceNormals = this.faceNormals = new Float32Array(triangles * 3)
    for (let f = 0; f < triangles; f++) {
      const o = parent[f] * 3
      faceNormals[f * 3] = source.faceNormals[o]
      faceNormals[f * 3 + 1] = source.faceNormals[o + 1]
      faceNormals[f * 3 + 2] = source.faceNormals[o + 2]
    }

    // The normal at a corner of a piece: the model triangle's three corner normals, weighed by where the corner lies
    // in it. So normals lean over inside a model triangle as they do on the model, and not over a sharp edge.
    const cornerNormals = this.cornerNormals = new Float32Array(triangles * 9), given = source.cornerNormals
    for (let t = 0; t < source.triangleCount; t++) {
      const from = childStart[t], to = childStart[t + 1], n = t * 9
      if (to - from === 1) {
        for (let k = 0; k < 9; k++) cornerNormals[from * 9 + k] = given[n + k]
        continue
      }
      const ia = source.indices[t * 3], ib = source.indices[t * 3 + 1], ic = source.indices[t * 3 + 2]
      const a = ia * 3, b = ib * 3, c = ic * 3
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz
      const det = uu * vv - uv * uv
      for (let corner = from * 3; corner < to * 3; corner++) {
        const x = indices[corner], o = corner * 3
        // A corner of the model triangle keeps its normal bit for bit.
        if (x === ia || x === ib || x === ic) {
          const own = n + (x === ia ? 0 : x === ib ? 3 : 6)
          cornerNormals[o] = given[own]; cornerNormals[o + 1] = given[own + 1]; cornerNormals[o + 2] = given[own + 2]
          continue
        }
        // The weights of the model triangle's second and third corner; the first has the rest.
        let wb = 0, wc = 0
        if (det > 0) {
          const dx = p[x * 3] - p[a], dy = p[x * 3 + 1] - p[a + 1], dz = p[x * 3 + 2] - p[a + 2]
          const du = dx * ux + dy * uy + dz * uz, dv = dx * vx + dy * vy + dz * vz
          wb = Math.max(0, (vv * du - uv * dv) / det)
          wc = Math.max(0, (uu * dv - uv * du) / det)
        }
        const wa = Math.max(0, 1 - wb - wc)
        const nx = wa * given[n] + wb * given[n + 3] + wc * given[n + 6]
        const ny = wa * given[n + 1] + wb * given[n + 4] + wc * given[n + 7]
        const nz = wa * given[n + 2] + wb * given[n + 5] + wc * given[n + 8]
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz), face = t * 3
        cornerNormals[o] = l > 0 ? nx / l : source.faceNormals[face]
        cornerNormals[o + 1] = l > 0 ? ny / l : source.faceNormals[face + 1]
        cornerNormals[o + 2] = l > 0 ? nz / l : source.faceNormals[face + 2]
      }
    }

    // Vertex normals weighed by angle, so they do not depend on how a face was cut. A vertex of the model has the
    // angles around it that it had, and keeps the model's normal bit for bit.
    const vertexNormals = this.vertexNormals = buildVertexNormals(positions, indices, faceNormals)
    vertexNormals.set(source.vertexNormals)

    // A vertex stands for a third of the triangles around it.
    const areas = new Float64Array(vertices)
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2], a = ia * 3, b = ib * 3, c = ic * 3
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      const third = Math.sqrt(nx * nx + ny * ny + nz * nz) / 6
      areas[ia] += third; areas[ib] += third; areas[ic] += third
    }
    this.vertexAreas = Float32Array.from(areas)

    // Neighbours along the edges, in rising id.
    const edges = buildEdges(indices, vertices)
    const adjStart = this.adjStart = new Uint32Array(vertices + 1)
    for (let i = 0; i < edges.count * 2; i++) adjStart[edges.vertices[i] + 1]++
    for (let v = 0; v < vertices; v++) adjStart[v + 1] += adjStart[v]
    const adj = this.adj = new Uint32Array(edges.count * 2), fill = adjStart.slice(0, vertices)
    for (let e = 0; e < edges.count; e++) {
      const a = edges.vertices[e * 2], b = edges.vertices[e * 2 + 1]
      adj[fill[a]++] = b
      adj[fill[b]++] = a
    }
    const adjLength = this.adjLength = new Float32Array(adj.length)
    for (let v = 0; v < vertices; v++) {
      adj.subarray(adjStart[v], adjStart[v + 1]).sort()
      for (let i = adjStart[v]; i < adjStart[v + 1]; i++) {
        const a = v * 3, b = adj[i] * 3, x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2]
        adjLength[i] = Math.sqrt(x * x + y * y + z * z)
      }
    }

    const corners = new Float32Array(triangles * 9)
    for (let c = 0; c < indices.length; c++) {
      const v = indices[c] * 3
      corners[c * 3] = p[v]; corners[c * 3 + 1] = p[v + 1]; corners[c * 3 + 2] = p[v + 2]
    }
    this.bvh = new Bvh(corners, faceNormals)

    // The grid over the vertices, by counting sort: the vertices of a cell stay in rising order.
    const cell = this.cell = K.PAINT_CELL * source.diagonal, low = this.low, cells = this.cells
    const high = [-Infinity, -Infinity, -Infinity]
    low.fill(Infinity)
    for (let i = 0; i < p.length; i++) {
      const k = i % 3
      if (p[i] < low[k]) low[k] = p[i]
      if (p[i] > high[k]) high[k] = p[i]
    }
    for (let k = 0; k < 3; k++) cells[k] = Math.floor((high[k] - low[k]) / cell) + 1
    const cellStart = this.cellStart = new Uint32Array(cells[0] * cells[1] * cells[2] + 1)
    const cellOf = new Uint32Array(vertices)
    for (let v = 0; v < vertices; v++) {
      const cx = Math.floor((p[v * 3] - low[0]) / cell), cy = Math.floor((p[v * 3 + 1] - low[1]) / cell)
      const cz = Math.floor((p[v * 3 + 2] - low[2]) / cell)
      cellOf[v] = (cx * cells[1] + cy) * cells[2] + cz
      cellStart[cellOf[v] + 1]++
    }
    for (let c = 0; c < cellStart.length - 1; c++) cellStart[c + 1] += cellStart[c]
    const cellItems = this.cellItems = new Uint32Array(vertices), next = cellStart.slice(0, cellStart.length - 1)
    for (let v = 0; v < vertices; v++) cellItems[next[cellOf[v]]++] = v
  }

  closest(x: number, y: number, z: number, out: SurfaceHit, maxDistance = Infinity): boolean {
    if (!this.bvh.closest(x, y, z, maxDistance)) return false
    this.fill(out)
    return true
  }

  /** The closest point whose model triangle faces the way of the normal (nx, ny, nz): its dot product with that
   *  normal is above options.minDot. If there is none within options.reach of the plain closest distance, `out` is the
   *  plain closest point with out.facing false. Returns out.facing. */
  closestFacing(
    x: number, y: number, z: number, nx: number, ny: number, nz: number, out: SurfaceHit, options?: FacingOptions,
  ): boolean {
    const { bvh, faceNormals } = this, minDot = options?.minDot ?? 0
    bvh.closest(x, y, z)
    this.fill(out)
    const t = out.triangle * 3
    if (faceNormals[t] * nx + faceNormals[t + 1] * ny + faceNormals[t + 2] * nz > minDot) return true
    out.facing = false
    if (nx === 0 && ny === 0 && nz === 0) return false
    if (!bvh.closestFacing(x, y, z, nx, ny, nz, minDot, out.distance + (options?.reach ?? this.reach))) return false
    this.fill(out)
    return true
  }

  near(x: number, y: number, z: number, radius: number, visit: (vertex: number) => void): void {
    const { positions: p, cell, low, cells, cellStart, cellItems } = this
    const x0 = Math.max(0, Math.floor((x - radius - low[0]) / cell))
    const x1 = Math.min(cells[0] - 1, Math.floor((x + radius - low[0]) / cell))
    const y0 = Math.max(0, Math.floor((y - radius - low[1]) / cell))
    const y1 = Math.min(cells[1] - 1, Math.floor((y + radius - low[1]) / cell))
    const z0 = Math.max(0, Math.floor((z - radius - low[2]) / cell))
    const z1 = Math.min(cells[2] - 1, Math.floor((z + radius - low[2]) / cell))
    const limit = radius * radius
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const row = (cx * cells[1] + cy) * cells[2]
        for (let i = cellStart[row + z0], end = cellStart[row + z1 + 1]; i < end; i++) {
          const v = cellItems[i], o = v * 3, dx = p[o] - x, dy = p[o + 1] - y, dz = p[o + 2] - z
          if (dx * dx + dy * dy + dz * dz <= limit) visit(v)
        }
      }
    }
  }

  basis(vertex: number, out: Float64Array): void {
    const n = this.vertexNormals, o = vertex * 3, nx = n[o], ny = n[o + 1], nz = n[o + 2]
    // The world axis that the normal leans on least, x before y before z, made perpendicular to the normal.
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz)
    const k = ax <= ay && ax <= az ? 0 : ay <= az ? 1 : 2, along = n[o + k]
    let ex = (k === 0 ? 1 : 0) - along * nx, ey = (k === 1 ? 1 : 0) - along * ny, ez = (k === 2 ? 1 : 0) - along * nz
    const l = 1 / Math.sqrt(ex * ex + ey * ey + ez * ez)
    ex *= l; ey *= l; ez *= l
    out[0] = ex; out[1] = ey; out[2] = ez
    out[3] = ny * ez - nz * ey; out[4] = nz * ex - nx * ez; out[5] = nx * ey - ny * ex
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

export const buildField: BuildField = source => {
  const { edges, positions: p } = source
  // Every edge is cut into the fewest equal segments that are no longer than the edge wanted on F.
  const wanted = K.FIELD_EDGE * source.diagonal
  const segments = new Uint32Array(edges.count), target = new Float64Array(edges.count).fill(wanted)
  for (let e = 0; e < edges.count; e++) {
    const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2]
    segments[e] = Math.max(1, Math.ceil(Math.sqrt(x * x + y * y + z * z) / wanted - 1e-9))
  }
  return new Field(source, tessellate(p, source.indices, edges, segments, target))
}
