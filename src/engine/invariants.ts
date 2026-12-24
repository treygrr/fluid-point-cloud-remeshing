// What a list of faces is as a surface: surfaceFacts() is given faces as numbers and knows nothing of the engine. It is
// run on the triangles of the model and on the quads of a result, and the two are compared (sameSurface). No Node and
// no DOM in here.
import type { PreparedSource } from './source'

// ---- The surface that a list of faces is -----------------------------------------------------------------------

/** What a list of faces is as a surface. Two faces are joined across an edge when they are the only two at it and
 *  run along it in opposite directions; everywhere else the surface has a border. A fan is the faces around a vertex
 *  as far as they are joined there, so a vertex where two sheets only touch has two fans. Parts, border loops and
 *  Euler numbers are those of the surface cut apart in this way: for a mesh that is a surface already, its own. */
export interface SurfaceFacts {
  faces: number                 // the faces that count: those without a repeated corner
  repeated: number              // faces with a corner twice; they are left out of everything below
  edges: { one: number; two: number; more: number }   // the edges, by the number of faces at them
  directedTwice: number         // sides of faces that run along an edge the way another side already does
  vertices: number              // vertices that a face uses
  manyFans: number              // of them, those with more than one fan
  parts: number
  borderLoops: number
  euler: number[]               // the Euler number of every part, rising
}

/** A set of numbers in groups that can be merged. */
function groups(size: number): { find(i: number): number; join(a: number, b: number): void } {
  const parent = new Int32Array(size)
  for (let i = 0; i < size; i++) parent[i] = i
  const find = (i: number): number => {
    let root = i
    while (parent[root] !== root) root = parent[root]
    while (parent[i] !== root) { const up = parent[i]; parent[i] = root; i = up }
    return root
  }
  return {
    find,
    join(a, b) {
      const ra = find(a), rb = find(b)
      if (ra !== rb) parent[ra > rb ? ra : rb] = ra > rb ? rb : ra
    },
  }
}

/** The facts of the faces `faces`, each of `cornersPerFace` vertex ids below `vertices`. */
export function surfaceFacts(faces: ArrayLike<number>, cornersPerFace: number, vertices: number): SurfaceFacts {
  const k = cornersPerFace, total = Math.floor(faces.length / k), sides = total * k
  // Side s = f * k + i runs from the corner i of face f to its next corner, and is also the name of that corner.
  const after = (s: number): number => (s % k === k - 1 ? s - k + 1 : s + 1)

  const sound = new Uint8Array(total)
  let repeated = 0
  for (let f = 0; f < total; f++) {
    let twice = false
    for (let i = 0; i < k && !twice; i++) {
      for (let j = i + 1; j < k && !twice; j++) twice = faces[f * k + i] === faces[f * k + j]
    }
    if (twice) repeated++
    else sound[f] = 1
  }
  const counted = total - repeated

  // The sides of one edge follow each other when they are sorted by the two vertices of the edge.
  const key = new Float64Array(sides), order = new Uint32Array(counted * k)
  for (let s = 0, n = 0; s < sides; s++) {
    if (!sound[(s / k) | 0]) continue
    const a = faces[s], b = faces[after(s)]
    key[s] = a < b ? a * vertices + b : b * vertices + a
    order[n++] = s
  }
  order.sort((a, b) => key[a] - key[b] || a - b)

  const twin = new Int32Array(sides).fill(-1)
  const edges = { one: 0, two: 0, more: 0 }
  let directedTwice = 0
  for (let i = 0; i < order.length;) {
    let end = i + 1
    while (end < order.length && key[order[end]] === key[order[i]]) end++
    let up = 0
    for (let j = i; j < end; j++) if (faces[order[j]] < faces[after(order[j])]) up++
    const down = end - i - up
    directedTwice += Math.max(0, up - 1) + Math.max(0, down - 1)
    if (end - i === 1) edges.one++
    else if (end - i === 2) edges.two++
    else edges.more++
    if (up === 1 && down === 1) { twin[order[i]] = order[i + 1]; twin[order[i + 1]] = order[i] }
    i = end
  }

  // Faces joined across an edge are of one part; their corners at either end of it are of one fan.
  const part = groups(total), fan = groups(sides)
  for (let s = 0; s < sides; s++) {
    const t = twin[s]
    if (t < s) continue
    part.join((s / k) | 0, (t / k) | 0)
    fan.join(s, after(t))
    fan.join(after(s), t)
  }

  const fansAt = new Uint32Array(vertices), corners = new Int32Array(total), open = new Int32Array(total)
  for (let s = 0; s < sides; s++) {
    const f = (s / k) | 0
    if (!sound[f]) continue
    const of = part.find(f)
    if (fan.find(s) === s) { fansAt[faces[s]]++; corners[of]++ }
    if (twin[s] < 0 || twin[s] > s) open[of]++
  }
  let used = 0, manyFans = 0
  for (let v = 0; v < vertices; v++) {
    if (fansAt[v] > 0) used++
    if (fansAt[v] > 1) manyFans++
  }
  const size = new Int32Array(total)
  for (let f = 0; f < total; f++) if (sound[f]) size[part.find(f)]++
  const euler: number[] = []
  for (let f = 0; f < total; f++) if (size[f] > 0) euler.push(corners[f] - open[f] + size[f])
  euler.sort((a, b) => a - b)

  // A border loop: from a side without a twin to the one that leaves the fan in which it ends, until it comes back.
  const leaves = new Int32Array(sides).fill(-1)
  for (let s = 0; s < sides; s++) if (sound[(s / k) | 0] && twin[s] < 0) leaves[fan.find(s)] = s
  const seen = new Uint8Array(sides)
  let borderLoops = 0
  for (let s = 0; s < sides; s++) {
    if (!sound[(s / k) | 0] || twin[s] >= 0 || seen[s]) continue
    borderLoops++
    for (let at = s; at >= 0 && !seen[at]; at = leaves[fan.find(after(at))]) seen[at] = 1
  }

  return { faces: counted, repeated, edges, directedTwice, vertices: used, manyFans, parts: euler.length, borderLoops, euler }
}

/** The volume that the faces enclose, counted positive where they are seen counter-clockwise from outside. It means
 *  something for a closed surface only. A face of four corners that do not lie in one plane is taken as the mean of
 *  the two ways to cut it into triangles. */
export function signedVolume(points: ArrayLike<number>, faces: ArrayLike<number>, cornersPerFace: number): number {
  if (points.length < 3) return 0
  // From the first point, so that a model far from the origin loses nothing.
  const ox = points[0], oy = points[1], oz = points[2]
  const cone = (a: number, b: number, c: number): number => {
    const ax = points[a * 3] - ox, ay = points[a * 3 + 1] - oy, az = points[a * 3 + 2] - oz
    const bx = points[b * 3] - ox, by = points[b * 3 + 1] - oy, bz = points[b * 3 + 2] - oz
    const cx = points[c * 3] - ox, cy = points[c * 3 + 1] - oy, cz = points[c * 3 + 2] - oz
    return ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  }
  let sum = 0
  for (let f = 0; f + cornersPerFace <= faces.length; f += cornersPerFace) {
    for (let i = 1; i + 1 < cornersPerFace; i++) sum += cone(faces[f], faces[f + i], faces[f + i + 1])
    if (cornersPerFace === 4) {
      sum += cone(faces[f], faces[f + 1], faces[f + 3]) + cone(faces[f + 1], faces[f + 2], faces[f + 3])
    }
  }
  return sum / (cornersPerFace === 4 ? 12 : 6)
}

/** What a sweep keeps of the model, to compare its results with. */
export interface ModelFacts {
  surface: SurfaceFacts         // of its triangles
  volume: number                // signed; it means something where the model has no border
}

export function modelFacts(source: PreparedSource): ModelFacts {
  return {
    surface: surfaceFacts(source.indices, 3, source.vertexCount),
    volume: signedVolume(source.positions, source.indices, 3),
  }
}

/** Whether the faces of a result are the surface that the model is: as many parts, the same border loops, the same
 *  handles in every part, and no edge or vertex where it is not a surface. */
export function sameSurface(result: SurfaceFacts, model: SurfaceFacts): boolean {
  return result.parts === model.parts && result.borderLoops === model.borderLoops
    && result.euler.length === model.euler.length && result.euler.every((e, i) => e === model.euler[i])
    && result.edges.more === 0 && result.manyFans === 0 && result.directedTwice === 0 && result.repeated === 0
}
