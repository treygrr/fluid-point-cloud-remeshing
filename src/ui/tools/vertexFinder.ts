// Finds the vertex nearest to a place, among the vertices that a cloud may start on: for the point edit, which works
// on one of them at a time.
import { PointGrid } from '../../engine/remesh/grid'
import type { Vec3, VertexSet } from '../../engine/types'

/** A vertex counts as lying on the same side of the model as a normal when the two agree at least this much. */
const SAME_SIDE = 0.2

export class VertexFinder {
  readonly count: number
  private readonly grid = new PointGrid()
  private readonly cell: number

  constructor(readonly set: VertexSet) {
    this.count = set.positions.length / 3
    // Cells about as wide as the vertices are apart where they are furthest apart, but never very many per vertex.
    let widest = 0, sum = 0
    for (let v = 0; v < this.count; v++) {
      sum += set.spacing[v]
      if (set.spacing[v] > widest) widest = set.spacing[v]
    }
    this.cell = Math.max(this.count ? sum / this.count : 0, widest / 4) || 1
    this.grid.build(set.positions, this.count, this.cell)
  }

  position(v: number): Vec3 {
    const p = this.set.positions
    return [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]
  }

  normal(v: number): Vec3 {
    const n = this.set.normals
    return [n[v * 3], n[v * 3 + 1], n[v * 3 + 2]]
  }

  /** The vertex nearest to `point`, the lowest of equals; -1 for none. With `normal`, only vertices on that side of
   *  the model count: a click on one face of a thin wall does not find a vertex of the other. `within` says how far
   *  the vertex may be, in spacings of the vertices where it is. */
  nearest(point: ArrayLike<number>, normal?: ArrayLike<number> | null, within = Infinity): number {
    const [x, y, z] = [point[0], point[1], point[2]]
    if (this.count === 0 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1
    const P = this.set.positions, N = this.set.normals
    let best = -1, least = Infinity
    const look = (v: number): void => {
      const o = v * 3
      if (normal && !(N[o] * normal[0] + N[o + 1] * normal[1] + N[o + 2] * normal[2] > SAME_SIDE)) return
      const d = (P[o] - x) ** 2 + (P[o + 1] - y) ** 2 + (P[o + 2] - z) ** 2
      if (d < least || (d === least && v < best)) { least = d; best = v }
    }
    // Wider and wider, until what was found is nearer than what has not been looked at.
    let reach = this.cell
    for (let step = 0; step < 24; step++, reach *= 4) {
      this.grid.around(x, y, z, reach, look)
      if (best >= 0 && least <= reach * reach) break
    }
    if (best < 0) for (let v = 0; v < this.count; v++) look(v)
    if (best < 0) return -1
    return Math.sqrt(least) <= within * this.set.spacing[best] ? best : -1
  }
}
