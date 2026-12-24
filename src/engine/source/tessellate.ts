// The tessellation by rows (docs/DESIGN.md, section 2.1). Every edge of the model is cut into the number of equal
// segments asked for. That is a matter of the edge alone, so the triangles at an edge agree on its points bit for bit
// and the cut mesh has no seam. A triangle is then filled with rows that run across it from one of its cut edges to
// another, and every row is zipped to the one before it. It makes F, the field surface, and G, the mesh that joining
// works on.
import type { Tessellate } from '../remesh/contract'

// The edge of its triangle that a point lies on, one bit each. The apex C lies on two.
const ON_CA = 1, ON_CB = 2, ON_AB = 4

// A row that is a whole number of segments long gets that number, and not one more because its ends were rounded to
// float32: in segments. On a model whose faces are exact (a box, a tube) many rows are a whole number long, and the
// same model at another size or in another place must be cut the same way.
const ROW_SLACK = 1e-4

export const tessellate: Tessellate = (positions, indices, edges, segments, target) => {
  const sourceVertices = positions.length / 3, triangles = indices.length / 3
  const ends = edges.vertices, ofTriangle = edges.ofTriangle

  // Ids: the model's vertices keep theirs; then the points on the edges, edge after edge; then the points inside the
  // triangles, as they are made.
  const edgeSegments = new Uint32Array(edges.count), edgeStart = new Uint32Array(edges.count)
  let vertices = sourceVertices
  for (let e = 0; e < edges.count; e++) {
    edgeSegments[e] = Math.max(1, segments[e])
    edgeStart[e] = vertices
    vertices += edgeSegments[e] - 1
  }

  // Positions are worked on as float64 that hold float32 values: what is measured here is what will be stored.
  let pos = new Float64Array(vertices * 6 + 192)
  pos.set(positions)
  /** A new vertex k parts of n along the way from vertex p to vertex q. */
  const between = (at: number, p: number, q: number, k: number, n: number): void => {
    const o = at * 3, a = p * 3, b = q * 3
    pos[o] = Math.fround(pos[a] + ((pos[b] - pos[a]) * k) / n)
    pos[o + 1] = Math.fround(pos[a + 1] + ((pos[b + 1] - pos[a + 1]) * k) / n)
    pos[o + 2] = Math.fround(pos[a + 2] + ((pos[b + 2] - pos[a + 2]) * k) / n)
  }
  // The points of an edge are counted from its vertex of lower id, whichever way a triangle runs along it.
  for (let e = 0; e < edges.count; e++) {
    const n = edgeSegments[e]
    for (let k = 1; k < n; k++) between(edgeStart[e] + k - 1, ends[e * 2], ends[e * 2 + 1], k, n)
  }
  /** The vertex k segments from the corner `from` along edge e. */
  const onEdge = (e: number, from: number, k: number): number => {
    const n = edgeSegments[e], lo = ends[e * 2], j = from === lo ? k : n - k
    return j === 0 ? lo : j === n ? ends[e * 2 + 1] : edgeStart[e] + j - 1
  }
  const inside = (p: number, q: number, k: number, n: number): number => {
    if (vertices * 3 + 3 > pos.length) {
      const grown = new Float64Array(pos.length * 2)
      grown.set(pos)
      pos = grown
    }
    between(vertices, p, q, k, n)
    return vertices++
  }
  /** The distance between two vertices, squared. */
  const apart = (p: number, q: number): number => {
    const a = p * 3, b = q * 3, x = pos[a] - pos[b], y = pos[a + 1] - pos[b + 1], z = pos[a + 2] - pos[b + 2]
    return x * x + y * y + z * z
  }

  let out = new Uint32Array(triangles * 6 + 48), parent = new Uint32Array(triangles * 2 + 16), made = 0
  const childStart = new Uint32Array(triangles + 1)
  const put = (a: number, b: number, c: number, t: number): void => {
    if (made * 3 + 3 > out.length) {
      const more = new Uint32Array(out.length * 2), moreParents = new Uint32Array(parent.length * 2)
      more.set(out); moreParents.set(parent)
      out = more; parent = moreParents
    }
    out[made * 3] = a; out[made * 3 + 1] = b; out[made * 3 + 2] = c
    parent[made++] = t
  }

  // Three lists of vertices with their bits: the row before (`upper`), the row being laid (`lower`), and the chain
  // that the row being laid is zipped to (`chain`).
  let upper = new Uint32Array(64), upperBits = new Uint8Array(64)
  let lower = new Uint32Array(64), lowerBits = new Uint8Array(64)
  let chain = new Uint32Array(64), chainBits = new Uint8Array(64)
  const room = (n: number): void => {
    if (n <= upper.length) return
    const wide = (old: Uint32Array): Uint32Array<ArrayBuffer> => {
      const next = new Uint32Array(n * 2)
      next.set(old)
      return next
    }
    const bits = (old: Uint8Array): Uint8Array<ArrayBuffer> => {
      const next = new Uint8Array(n * 2)
      next.set(old)
      return next
    }
    upper = wide(upper); lower = wide(lower); chain = wide(chain)
    upperBits = bits(upperBits); lowerBits = bits(lowerBits); chainBits = bits(chainBits)
  }

  for (let t = 0; t < triangles; t++) {
    childStart[t] = made
    const e0 = ofTriangle[t * 3], e1 = ofTriangle[t * 3 + 1], e2 = ofTriangle[t * 3 + 2]
    const v0 = indices[t * 3], v1 = indices[t * 3 + 1], v2 = indices[t * 3 + 2]
    const s0 = edgeSegments[e0], s1 = edgeSegments[e1], s2 = edgeSegments[e2]
    if (s0 === 1 && s1 === 1 && s2 === 1) { put(v0, v1, v2, t); continue }

    // The base AB is the edge with the fewest segments, the first such; the apex C is opposite. A, B, C keep the
    // winding. The rows run from CA to CB and step down from C to the base.
    let A = v0, B = v1, C = v2, eAB = e0, eBC = e1, eCA = e2
    if (!(s0 <= s1 && s0 <= s2)) {
      if (s1 <= s2) { A = v1; B = v2; C = v0; eAB = e1; eBC = e2; eCA = e0 }
      else { A = v2; B = v0; C = v1; eAB = e2; eBC = e0; eCA = e1 }
    }
    const na = edgeSegments[eBC], nb = edgeSegments[eCA], nc = edgeSegments[eAB], rows = Math.min(na, nb)
    // How long a segment of a row may be. Without a length to go by, a row is one segment.
    const least = Math.min(target[e0], target[e1], target[e2]), rowTarget = least > 0 ? least : Infinity
    room(na + nb + nc + 8)

    // Row 0 is the apex alone. `left` and `right` say how far down CA and CB the upper row has come.
    let upperCount = 1, left = 0, right = 0
    upper[0] = C; upperBits[0] = ON_CA | ON_CB
    for (let r = 1; r <= rows; r++) {
      // The row ends at point i on CA and at point j on CB, counted from C: one step on the edge with fewer
      // segments, and as far as that is on the other.
      const last = r === rows
      const i = last ? nb : nb <= na ? r : Math.round((r * nb) / na)
      const j = last ? na : nb <= na ? Math.round((r * na) / nb) : r

      let lowerCount = 0
      if (last) {
        for (let k = 0; k <= nc; k++) {
          lower[lowerCount] = onEdge(eAB, A, k)
          lowerBits[lowerCount++] = ON_AB | (k === 0 ? ON_CA : 0) | (k === nc ? ON_CB : 0)
        }
      } else {
        const p = onEdge(eCA, C, i), q = onEdge(eBC, C, j)
        const parts = Math.max(1, Math.ceil(Math.sqrt(apart(p, q)) / rowTarget - ROW_SLACK))
        room(parts + 1 + na + nb)
        lower[lowerCount] = p; lowerBits[lowerCount++] = ON_CA
        for (let k = 1; k < parts; k++) { lower[lowerCount] = inside(p, q, k, parts); lowerBits[lowerCount++] = 0 }
        lower[lowerCount] = q; lowerBits[lowerCount++] = ON_CB
      }

      // What the row is zipped to: the points it skipped on CA, from below upwards, the upper row, and the points it
      // skipped on CB.
      let chainCount = 0
      for (let k = i - 1; k > left; k--) { chain[chainCount] = onEdge(eCA, C, k); chainBits[chainCount++] = ON_CA }
      for (let k = 0; k < upperCount; k++) { chain[chainCount] = upper[k]; chainBits[chainCount++] = upperBits[k] }
      const skippedOnCB = j - right > 1
      for (let k = right + 1; k < j; k++) { chain[chainCount] = onEdge(eBC, C, k); chainBits[chainCount++] = ON_CB }

      // The zip, from the CA side: of the two triangles that can come next, the one whose new edge is shorter, the
      // one on the chain if they are equal. A triangle whose three points share a bit would lie flat on an edge and
      // is not made. Where points were skipped on CB, the end of the row waits for the end of the chain, or they
      // would be left with nothing to join.
      let x = 0, w = 0
      while (x < chainCount - 1 || w < lowerCount - 1) {
        let onChain = x < chainCount - 1 && (chainBits[x] & chainBits[x + 1] & lowerBits[w]) === 0
        let onRow = w < lowerCount - 1 && (chainBits[x] & lowerBits[w] & lowerBits[w + 1]) === 0
          && (w + 1 < lowerCount - 1 || x === chainCount - 1 || !skippedOnCB)
        // Neither is allowed: go on with what is left, so that the zip always ends.
        if (!onChain && !onRow) { onChain = x < chainCount - 1; onRow = !onChain }
        if (onChain && onRow) {
          if (apart(chain[x + 1], lower[w]) <= apart(chain[x], lower[w + 1])) onRow = false
          else onChain = false
        }
        if (onChain) { put(chain[x], lower[w], chain[x + 1], t); x++ }
        else { put(chain[x], lower[w], lower[w + 1], t); w++ }
      }

      upper.set(lower.subarray(0, lowerCount)); upperBits.set(lowerBits.subarray(0, lowerCount))
      upperCount = lowerCount; left = i; right = j
    }
  }
  childStart[triangles] = made

  return {
    positions: new Float32Array(pos.subarray(0, vertices * 3)), indices: out.slice(0, made * 3),
    parent: parent.slice(0, made), childStart, sourceVertices, edgeStart, edgeSegments,
  }
}
