// The edge table of a triangle mesh.

export interface EdgeTable {
  count: number
  /** Two vertex ids per edge, the smaller one first. */
  vertices: Uint32Array
  /** Two triangles per edge, -1 where there is none. An edge with more than two keeps the first two. */
  triangles: Int32Array
  /** Triangles at each edge: 1 on a border, 2 inside, more where the mesh is not manifold. */
  uses: Uint32Array
  /** Three edge ids per triangle: corner 0 to 1, 1 to 2, 2 to 0. */
  ofTriangle: Uint32Array
}

export function buildEdges(indices: Uint32Array, vertexCount: number): EdgeTable {
  const half = indices.length
  // Edges are bucketed by their smaller vertex, so a search only passes the few edges of one vertex.
  const start = new Uint32Array(vertexCount + 1)
  for (let h = 0; h < half; h++) {
    const a = indices[h], b = indices[h % 3 === 2 ? h - 2 : h + 1]
    start[Math.min(a, b) + 1]++
  }
  for (let v = 0; v < vertexCount; v++) start[v + 1] += start[v]
  const filled = new Uint32Array(vertexCount)
  const other = new Uint32Array(half), id = new Uint32Array(half)
  const vertices = new Uint32Array(half * 2), triangles = new Int32Array(half * 2).fill(-1)
  const uses = new Uint32Array(half), ofTriangle = new Uint32Array(half)
  let count = 0
  for (let h = 0; h < half; h++) {
    const a = indices[h], b = indices[h % 3 === 2 ? h - 2 : h + 1]
    const lo = Math.min(a, b), hi = Math.max(a, b)
    const from = start[lo], to = from + filled[lo]
    let i = from
    while (i < to && other[i] !== hi) i++
    if (i === to) {
      other[i] = hi; id[i] = count; filled[lo]++
      vertices[count * 2] = lo; vertices[count * 2 + 1] = hi
      count++
    }
    const e = id[i], t = (h / 3) | 0
    if (uses[e] < 2) triangles[e * 2 + uses[e]] = t
    uses[e]++
    ofTriangle[h] = e
  }
  return {
    count, ofTriangle,
    vertices: vertices.slice(0, count * 2), triangles: triangles.slice(0, count * 2), uses: uses.slice(0, count),
  }
}

/** Disjoint sets with path halving. */
export class Groups {
  private readonly parent: Uint32Array
  constructor(n: number) {
    this.parent = new Uint32Array(n)
    for (let i = 0; i < n; i++) this.parent[i] = i
  }
  find(a: number): number {
    const p = this.parent
    while (p[a] !== a) { p[a] = p[p[a]]; a = p[a] }
    return a
  }
  join(a: number, b: number): void {
    const x = this.find(a), y = this.find(b)
    if (x !== y) this.parent[Math.max(x, y)] = Math.min(x, y)
  }
}
