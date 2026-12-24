// Normals for smooth shading: every corner of a face gets the mean of the faces around its vertex that turn away
// from its own face by less than an angle. So curved parts look round, and hard edges stay hard.

/** Two faces that turn away from each other by more than this, in degrees, meet in a hard edge. */
export const CREASE_ANGLE = 40

/** The normal of every corner. `corners` holds the vertex of each corner, `each` corners per face one after another;
 *  `faces` one normal per face, xyz, which counts for as much as it is long. */
export function smoothNormals(corners: Uint32Array, each: number, faces: Float32Array, vertices: number): Float32Array {
  const count = corners.length, normals = new Float32Array(count * 3), hard = Math.cos((CREASE_ANGLE * Math.PI) / 180)
  // The faces around every vertex, one vertex after another.
  const first = new Uint32Array(vertices + 1)
  for (let c = 0; c < count; c++) first[corners[c] + 1]++
  for (let v = 0; v < vertices; v++) first[v + 1] += first[v]
  const next = first.slice(), around = new Uint32Array(count)
  for (let c = 0; c < count; c++) around[next[corners[c]]++] = Math.floor(c / each)
  const lengths = new Float32Array(faces.length / 3)
  for (let f = 0; f < lengths.length; f++) lengths[f] = Math.hypot(faces[f * 3], faces[f * 3 + 1], faces[f * 3 + 2])
  for (let c = 0; c < count; c++) {
    const own = Math.floor(c / each), nx = faces[own * 3], ny = faces[own * 3 + 1], nz = faces[own * 3 + 2]
    let x = 0, y = 0, z = 0
    for (let k = first[corners[c]]; k < first[corners[c] + 1]; k++) {
      const f = around[k], fx = faces[f * 3], fy = faces[f * 3 + 1], fz = faces[f * 3 + 2]
      if (nx * fx + ny * fy + nz * fz < hard * lengths[own] * lengths[f]) continue
      x += fx; y += fy; z += fz
    }
    const length = Math.hypot(x, y, z) || 1
    normals[c * 3] = x / length; normals[c * 3 + 1] = y / length; normals[c * 3 + 2] = z / length
  }
  return normals
}

/** For every vertex the first one at exactly the same place: a file may hold a vertex once per face. */
export function samePlaces(positions: Float32Array): Uint32Array {
  const count = Math.floor(positions.length / 3), at = positions.map(x => x + 0)       // -0 and 0 are one place
  const bits = new Uint32Array(at.buffer, at.byteOffset, at.length)
  let size = 16
  while (size < count * 2) size *= 2
  const table = new Uint32Array(size), mask = size - 1, same = new Uint32Array(count)  // the table holds vertices + 1
  for (let v = 0; v < count; v++) {
    const a = bits[v * 3], b = bits[v * 3 + 1], c = bits[v * 3 + 2]
    let hash = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35)
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d)
    let place = (hash ^ (hash >>> 13)) & mask
    for (; table[place] !== 0; place = (place + 1) & mask) {
      const w = table[place] - 1
      if (bits[w * 3] === a && bits[w * 3 + 1] === b && bits[w * 3 + 2] === c) break
    }
    if (table[place] === 0) table[place] = v + 1
    same[v] = table[place] - 1
  }
  return same
}

/** Triangles with corners of their own, and the smooth normal of each corner. */
export function smoothTriangles(positions: Float32Array, indices: Uint32Array): { positions: Float32Array; normals: Float32Array } {
  const same = samePlaces(positions), count = indices.length
  const out = new Float32Array(count * 3), corners = new Uint32Array(count), faces = new Float32Array(count)
  for (let c = 0; c < count; c++) {
    const p = indices[c] * 3
    corners[c] = same[indices[c]]
    out[c * 3] = positions[p]; out[c * 3 + 1] = positions[p + 1]; out[c * 3 + 2] = positions[p + 2]
  }
  for (let t = 0; t < count; t += 3) {
    const o = t * 3
    const ux = out[o + 3] - out[o], uy = out[o + 4] - out[o + 1], uz = out[o + 5] - out[o + 2]
    const vx = out[o + 6] - out[o], vy = out[o + 7] - out[o + 1], vz = out[o + 8] - out[o + 2]
    faces[t] = uy * vz - uz * vy; faces[t + 1] = uz * vx - ux * vz; faces[t + 2] = ux * vy - uy * vx
  }
  return { positions: out, normals: smoothNormals(corners, 3, faces, same.length) }
}
