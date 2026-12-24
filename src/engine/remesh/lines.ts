// The lines of a model (docs/DESIGN.md, section 2.4): its sharp edges, its borders and the borders of its gaps, as
// chains that run from corner to corner. Rows of cubes are laid along them and stay on them.
//
// Sharpness is judged on the model's own faces. Nothing here depends on the density or on paint.
import { Groups } from '../source/edges'
import { K, type BuildLines } from './contract'

export const buildLines: BuildLines = (source, candidates, dropped = null) => {
  const { edges, positions: p, faceNormals: n, vertexCount } = source
  const { edgeKind, gapTriangle } = candidates
  const ends = edges.vertices, count = edges.count

  // A line edge is sharp (it has other than two triangles, or its two faces are more than 30 degrees apart; the
  // candidates mark the same edges), or it has a gap on exactly one side.
  const edgeLine = new Uint8Array(count), length = new Float64Array(count)
  let lineEdges = 0
  for (let e = 0; e < count; e++) {
    const a = ends[e * 2] * 3, b = ends[e * 2 + 1] * 3
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2]
    length[e] = Math.sqrt(x * x + y * y + z * z)
    let line = (edgeKind[e] & 1) !== 0 || edges.uses[e] !== 2
    if (!line) {
      const s = edges.triangles[e * 2], t = edges.triangles[e * 2 + 1]
      line = n[s * 3] * n[t * 3] + n[s * 3 + 1] * n[t * 3 + 1] + n[s * 3 + 2] * n[t * 3 + 2] < K.SHARP_COS
        || (gapTriangle[s] === 1) !== (gapTriangle[t] === 1)
    }
    if (line && !dropped?.[e]) { edgeLine[e] = 1; lineEdges++ }
  }

  // Line edges that hang together but are short in all are noise, as a scan has it, and are dropped.
  const groups = new Groups(vertexCount), total = new Float64Array(vertexCount)
  for (let e = 0; e < count; e++) if (edgeLine[e]) groups.join(ends[e * 2], ends[e * 2 + 1])
  for (let e = 0; e < count; e++) if (edgeLine[e]) total[groups.find(ends[e * 2])] += length[e]
  const least = K.LINE_MIN * source.diagonal
  for (let e = 0; e < count; e++) {
    if (edgeLine[e] && total[groups.find(ends[e * 2])] < least) { edgeLine[e] = 0; lineEdges-- }
  }

  // The line edges at each vertex: how many, and the two of lowest id.
  const degree = new Uint32Array(vertexCount)
  const first = new Int32Array(vertexCount).fill(-1), second = new Int32Array(vertexCount).fill(-1)
  for (let e = 0; e < count; e++) {
    if (!edgeLine[e]) continue
    for (let k = 0; k < 2; k++) {
      const v = ends[e * 2 + k]
      if (degree[v] === 0) first[v] = e
      else if (degree[v] === 1) second[v] = e
      degree[v]++
    }
  }
  const other = (e: number, v: number): number => (ends[e * 2] === v ? ends[e * 2 + 1] : ends[e * 2])

  // A corner: a vertex where a line ends or lines meet, or where one line turns by more than 30 degrees.
  const vertexKind = new Uint8Array(vertexCount)
  let cornerCount = 0
  for (let v = 0; v < vertexCount; v++) {
    if (degree[v] === 0) continue
    let corner = degree[v] !== 2
    if (!corner) {
      const o = v * 3, a = other(first[v], v) * 3, b = other(second[v], v) * 3
      const ax = p[a] - p[o], ay = p[a + 1] - p[o + 1], az = p[a + 2] - p[o + 2]
      const bx = p[b] - p[o], by = p[b + 1] - p[o + 1], bz = p[b + 2] - p[o + 2]
      // A line that goes straight on leaves in the direction opposite to the one it came from.
      corner = !((ax * bx + ay * by + az * bz) / (length[first[v]] * length[second[v]]) <= -K.CORNER_COS)
    }
    vertexKind[v] = corner ? 2 : 1
    if (corner) cornerCount++
  }
  const corners = new Uint32Array(cornerCount)
  for (let v = 0, i = 0; v < vertexCount; v++) if (vertexKind[v] === 2) corners[i++] = v

  // The chains. Every line edge is in exactly one, so going through the edges in rising id and following each one
  // that is not yet in a chain numbers the chains by their lowest edge. A chain has an entry per vertex: an open one
  // has one more of them than it has edges, and at most as many chains are open as there are line edges.
  const chainVertices = new Uint32Array(lineEdges * 2), chainEdges = new Uint32Array(lineEdges * 2)
  const chainArc = new Float64Array(lineEdges * 2)
  const starts: number[] = [0], closedFlags: number[] = [], lengths: number[] = []
  const done = new Uint8Array(count)
  let entries = 0
  // Where a walk ended: the corner, and the edge it came to it by.
  let endVertex = 0, endEdge = 0
  /** Walks from vertex v, reached along edge e, on over the vertices that are not corners. False if it came round to
   *  edge `stop` again: then the line is a loop without a corner. */
  const walk = (v: number, e: number, stop: number): boolean => {
    while (vertexKind[v] !== 2) {
      e = first[v] === e ? second[v] : first[v]
      v = other(e, v)
      if (e === stop) return false
    }
    endVertex = v; endEdge = e
    return true
  }
  for (let e0 = 0; e0 < count; e0++) {
    if (!edgeLine[e0] || done[e0]) continue
    const lo = ends[e0 * 2], hi = ends[e0 * 2 + 1]
    let from: number, along: number
    const closed = !walk(lo, e0, e0)
    if (closed) {
      // A loop starts at its lowest vertex and leaves it by its lower edge.
      from = lo
      for (let v = hi, e = e0; v !== lo;) {
        if (v < from) from = v
        e = first[v] === e ? second[v] : first[v]
        v = other(e, v)
      }
      along = first[from]
    } else {
      // From the corner of lower id; a chain that comes back to its corner leaves it by its lower edge.
      const cornerA = endVertex, edgeA = endEdge
      walk(hi, e0, -1)
      const cornerB = endVertex, edgeB = endEdge
      const fromA = cornerA !== cornerB ? cornerA < cornerB : edgeA < edgeB
      from = fromA ? cornerA : cornerB
      along = fromA ? edgeA : edgeB
    }
    let v = from, e = along, arc = 0
    for (;;) {
      chainVertices[entries] = v; chainEdges[entries] = e; chainArc[entries++] = arc
      done[e] = 1
      arc += length[e]
      v = other(e, v)
      if (closed ? v === from : vertexKind[v] === 2) break
      e = first[v] === e ? second[v] : first[v]
    }
    // An open chain ends with its last vertex, which has no edge to a next one: it names the edge it was reached by.
    if (!closed) { chainVertices[entries] = v; chainEdges[entries] = e; chainArc[entries++] = arc }
    starts.push(entries); closedFlags.push(closed ? 1 : 0); lengths.push(arc)
  }

  return {
    edgeLine, vertexKind, corners,
    chainStart: Uint32Array.from(starts),
    chainVertices: chainVertices.slice(0, entries), chainEdges: chainEdges.slice(0, entries),
    chainArc: chainArc.slice(0, entries),
    chainClosed: Uint8Array.from(closedFlags), chainLength: Float64Array.from(lengths),
  }
}
