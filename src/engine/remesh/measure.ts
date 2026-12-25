// The measured figures of a mesh. Everything here is read from the snapshot and from the model. Nothing is taken from
// the step that made the mesh, so that a figure says what the result is and not what a step meant it to be.
import type { Snapshot, Stats } from '../types'
import { type MeasureQuads } from './contract'

/** A quad counts as weak when the least sine of its corners is under this. */
const WEAK_SINE = 0.5

export const measureQuads: MeasureQuads = (ctx, mesh) => {
  const rows = mesh.points.length / 3, quads = mesh.quads.length >> 2
  const shape = quadShapes(mesh, quads), { regular, open, crowded } = edgesOf(mesh.quads, quads, rows)
  return {
    vertices: rows, quads,
    distMax: furthestOff(ctx.source, mesh.points, rows) / ctx.percentOfD,
    regular, open, crowded,
    sineMean: shape.sineMean, weak: shape.weak, folded: shape.folded.length,
  }
}

/** The figures that are not those of the half, for a mesh that was made of a half and its image. */
export function measureBoth(mesh: Snapshot): Pick<Stats, 'vertices' | 'quads' | 'regular' | 'open' | 'crowded' | 'folded'> {
  const rows = mesh.points.length / 3, quads = mesh.quads.length >> 2
  return { vertices: rows, quads, ...edgesOf(mesh.quads, quads, rows), folded: foldedQuads(mesh).length }
}

/** The quads that face against the model. */
export const foldedQuads = (mesh: Pick<Snapshot, 'points' | 'normals' | 'quads'>): number[] => quadShapes(mesh, mesh.quads.length >> 2).folded

/** The distance of the row that lies furthest from the model, in model units. */
export function furthestOff(source: { distanceTo(x: number, y: number, z: number): number }, p: Float32Array, rows: number): number {
  let worst = 0
  for (let i = 0; i < rows * 3; i += 3) {
    const distance = source.distanceTo(p[i], p[i + 1], p[i + 2])
    if (distance > worst) worst = distance
  }
  return worst
}

/** The shape of the quads. The face of a quad is the side that the cross product of its diagonals points to.
 *  The sine of a corner is that of the angle between its two edges, seen from the face: below 0 where the corner is
 *  turned in. A quad without area has the sine 0.
 *  A quad is folded if its face looks along the normal of none of its four rows: it faces against the model. */
function quadShapes(mesh: Pick<Snapshot, 'points' | 'normals' | 'quads'>, quads: number): { sineMean: number; weak: number; folded: number[] } {
  const p = mesh.points, n = mesh.normals, q = mesh.quads
  const at = new Float64Array(12)
  const folded: number[] = []
  let sum = 0, weak = 0
  for (let f = 0; f < quads; f++) {
    for (let k = 0; k < 4; k++) {
      const o = q[f * 4 + k] * 3
      at[k * 3] = p[o]; at[k * 3 + 1] = p[o + 1]; at[k * 3 + 2] = p[o + 2]
    }
    const ex = at[6] - at[0], ey = at[7] - at[1], ez = at[8] - at[2]
    const fx = at[9] - at[3], fy = at[10] - at[4], fz = at[11] - at[5]
    let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz)

    let faces = false
    for (let k = 0; k < 4 && !faces; k++) {
      const o = q[f * 4 + k] * 3
      faces = nx * n[o] + ny * n[o + 1] + nz * n[o + 2] > 0
    }
    if (!faces) folded.push(f)

    let least = 0
    if (length > 0) {
      nx /= length; ny /= length; nz /= length
      least = Infinity
      for (let k = 0; k < 4; k++) {
        const c = k * 3, to = ((k + 1) & 3) * 3, from = ((k + 3) & 3) * 3
        const ax = at[to] - at[c], ay = at[to + 1] - at[c + 1], az = at[to + 2] - at[c + 2]
        const bx = at[from] - at[c], by = at[from + 1] - at[c + 1], bz = at[from + 2] - at[c + 2]
        const lengths = Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz))
        const sine = lengths > 0
          ? ((ay * bz - az * by) * nx + (az * bx - ax * bz) * ny + (ax * by - ay * bx) * nz) / lengths : 0
        if (sine < least) least = sine
      }
    }
    sum += least
    if (least < WEAK_SINE) weak++
  }
  return { sineMean: quads ? sum / quads : 0, weak: quads ? weak / quads : 0, folded }
}

/** `regular`: the share of the inner vertices that have four edges. A vertex is inner if none of its edges is a border, which is
 *  an edge with one quad. Rows that no quad uses are no vertices of the mesh. Where no vertex is inner, nothing is
 *  irregular: 1; without quads there is no figure: 0. `open`: the edges with one quad, and `crowded`: with more than two. */
export function edgesOf(q: Uint32Array, quads: number, rows: number): { regular: number; open: number; crowded: number } {
  if (quads === 0) return { regular: 0, open: 0, crowded: 0 }
  // Every side of every quad as one number that is the same from both of its ends, sorted: the sides of one edge
  // then follow each other.
  const sides = new Float64Array(quads * 4)
  for (let f = 0; f < quads; f++) {
    for (let k = 0; k < 4; k++) {
      const a = q[f * 4 + k], b = q[f * 4 + ((k + 1) & 3)]
      sides[f * 4 + k] = a < b ? a * rows + b : b * rows + a
    }
  }
  sides.sort()
  const edges = new Uint32Array(rows), border = new Uint8Array(rows)
  let open = 0, crowded = 0
  for (let i = 0; i < sides.length;) {
    let end = i + 1
    while (end < sides.length && sides[end] === sides[i]) end++
    const a = Math.floor(sides[i] / rows), b = sides[i] - a * rows
    edges[a]++; edges[b]++
    if (end - i === 1) { border[a] = border[b] = 1; open++ } else if (end - i > 2) crowded++
    i = end
  }
  let inner = 0, four = 0
  for (let v = 0; v < rows; v++) {
    if (edges[v] === 0 || border[v]) continue
    inner++
    if (edges[v] === 4) four++
  }
  return { regular: inner ? four / inner : 1, open, crowded }
}
