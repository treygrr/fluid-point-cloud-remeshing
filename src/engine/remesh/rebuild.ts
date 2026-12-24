// The rebuild (docs/DESIGN.md): from the film at rest to a mesh of quads only. Every knot of the film is a vertex and
// every square is a face. Because the plan laid the squares over the whole model as one lattice, they close by
// themselves, and nothing has to be filled in.
//
// Should the squares not close, on a model that the lattice could not be laid over without a flaw, the vertices are
// joined over the surface of the model instead (join.ts), with the squares as the quads that are wanted: that gives
// quads only from any vertices, with the parts and holes of the model.
import { SurfaceHit } from '../source'
import type { Snapshot } from '../types'
import { Cloud, KIND, NO_ORIGIN, type RunContext } from './contract'
import { readCross } from './cross'
import { join } from './join'
import type { Film, Fluid } from './tension'

export interface Rebuilt {
  mesh: Snapshot
  /** Four per sphere: the vertices of its square. */
  corner: Int32Array
  /** The squares are the mesh as they are. */
  direct: boolean
}

/** Whether the squares make a surface by themselves: each has four corners, no side is used twice the same way, and
 *  a side with a square on one side only is at an end of the model. */
function closes(cloud: Cloud, fluid: Fluid): boolean {
  const { knot, knots, link } = fluid, sides = new Set<number>()
  for (let i = 0; i < cloud.count; i++) {
    const o = i * 4
    for (let s = 0; s < 4; s++) {
      if (link[o + s] === -1) return false
      const a = knot[o + ((s + 3) & 3)], b = knot[o + s]
      if (a === b || a === knot[o + ((s + 1) & 3)]) return false
      const key = a * knots + b
      if (sides.has(key)) return false
      sides.add(key)
    }
  }
  return true
}

/** The quads: yields the name of each stage before it starts. */
export function* rebuild(ctx: RunContext, cloud: Cloud, fluid: Fluid, film: Film): Generator<string, Rebuilt> {
  const { knots, points, normals, held } = film, corner = fluid.knot
  yield 'Rebuilding'
  // How large the squares are around every vertex, and how they are turned there.
  const sizes = new Float32Array(knots), axes = new Float32Array(knots * 3), n = new Uint16Array(knots), hit = new SurfaceHit()
  for (let a = 0; a < cloud.count * 4; a++) { sizes[corner[a]] += cloud.sizes[a >> 2]; n[corner[a]]++ }
  for (let k = 0; k < knots; k++) sizes[k] /= n[k] || 1
  if (closes(cloud, fluid)) {
    const kinds = new Uint8Array(knots)
    for (let a = cloud.count * 4 - 1; a >= 0; a--) for (let q = 0; q < 3; q++) axes[corner[a] * 3 + q] = cloud.axes[(a >> 2) * 3 + q]
    for (let k = 0; k < knots; k++) kinds[k] = held[k] ? KIND.LINE : KIND.FREE
    const mesh: Snapshot = { points: points.slice(), normals: normals.slice(), sizes, axes, kinds, quads: Uint32Array.from(corner.subarray(0, cloud.count * 4)) }
    return { mesh, corner, direct: true }
  }
  const vertices = new Cloud()
  vertices.resize(knots)
  vertices.scale = cloud.scale
  for (let k = 0; k < knots; k++) {
    const o = k * 3
    for (let q = 0; q < 3; q++) { vertices.positions[o + q] = vertices.starts[o + q] = points[o + q]; vertices.normals[o + q] = normals[o + q] }
    vertices.sizes[k] = sizes[k]
    vertices.origins[k] = NO_ORIGIN; vertices.lineEdge[k] = -1; vertices.lineVertex[k] = -1
    vertices.kinds[k] = KIND.FREE
    ctx.field.closest(points[o], points[o + 1], points[o + 2], hit)
    vertices.triangles[k] = hit.triangle
    readCross(ctx.field, ctx.cross, hit, normals[o], normals[o + 1], normals[o + 2], vertices.axes, o)
  }
  const squares: number[] = []
  for (let i = 0; i < cloud.count; i++) {
    const [a, b, c, d] = [corner[i * 4], corner[i * 4 + 1], corner[i * 4 + 2], corner[i * 4 + 3]]
    if (new Set([a, b, c, d]).size === 4) squares.push(a, b, c, d, b, c, d, a)
  }
  const joined = yield* join(ctx, vertices, Uint32Array.from(squares))
  return { mesh: joined.mesh, corner, direct: false }
}
