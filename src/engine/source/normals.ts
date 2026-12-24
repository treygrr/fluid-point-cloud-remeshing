// Face, vertex and corner normals.

export function buildFaces(
  positions: Float32Array, indices: Uint32Array,
): { normals: Float32Array; areas: Float32Array; area: number } {
  const normals = new Float32Array(indices.length), areas = new Float32Array(indices.length / 3)
  let area = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
    normals[i] = nx / l; normals[i + 1] = ny / l; normals[i + 2] = nz / l
    areas[i / 3] = l / 2
    area += l / 2
  }
  return { normals, areas, area }
}

/** The angle of the triangle at its corner k, in radians. */
function cornerAngle(positions: Float32Array, indices: Uint32Array, corner: number): number {
  const k = corner % 3, i = corner - k
  const a = indices[corner] * 3, b = indices[i + ((k + 1) % 3)] * 3, c = indices[i + ((k + 2) % 3)] * 3
  const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
  const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
  const dot = ux * vx + uy * vy + uz * vz
  const l = Math.sqrt((ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz))
  return Math.acos(Math.min(1, Math.max(-1, dot / l)))
}

/** Weighted by the angle at the vertex, so the way a face is cut into triangles does not matter. */
export function buildVertexNormals(positions: Float32Array, indices: Uint32Array, faceNormals: Float32Array): Float32Array {
  const sums = new Float64Array(positions.length)
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3, f = i - (i % 3), w = cornerAngle(positions, indices, i)
    sums[v] += w * faceNormals[f]; sums[v + 1] += w * faceNormals[f + 1]; sums[v + 2] += w * faceNormals[f + 2]
  }
  const out = new Float32Array(positions.length)
  const orphan = new Uint8Array(positions.length / 3)   // normals that cancel out
  let orphans = 0
  for (let v = 0; v < out.length; v += 3) {
    const l = Math.sqrt(sums[v] ** 2 + sums[v + 1] ** 2 + sums[v + 2] ** 2)
    if (l > 1e-6) { out[v] = sums[v] / l; out[v + 1] = sums[v + 1] / l; out[v + 2] = sums[v + 2] / l }
    else { orphan[v / 3] = 1; orphans++ }
  }
  for (let i = 0; orphans > 0 && i < indices.length; i++) {
    const v = indices[i]
    if (!orphan[v]) continue
    const f = i - (i % 3)
    for (let k = 0; k < 3; k++) out[v * 3 + k] = faceNormals[f + k]
    orphan[v] = 0
    orphans--
  }
  return out
}

/** For each corner of each triangle: the mean normal of the triangles around that vertex that face about the same way
 *  as this one (dot product at least `limit`). */
export function buildCornerNormals(
  positions: Float32Array, indices: Uint32Array, faceNormals: Float32Array, vertexNormals: Float32Array, limit: number,
): Float32Array {
  const vertexCount = positions.length / 3
  const start = new Uint32Array(vertexCount + 1)
  for (let i = 0; i < indices.length; i++) start[indices[i] + 1]++
  for (let v = 0; v < vertexCount; v++) start[v + 1] += start[v]
  const fill = start.slice(), around = new Uint32Array(indices.length)
  for (let i = 0; i < indices.length; i++) around[fill[indices[i]]++] = i
  const out = new Float32Array(indices.length * 3)
  // If every face is within half the limiting angle of the vertex normal, all pairs are within it.
  const easy = Math.sqrt((1 + Math.max(-1, limit)) / 2)
  for (let v = 0; v < vertexCount; v++) {
    const from = start[v], to = start[v + 1]
    const vx = vertexNormals[v * 3], vy = vertexNormals[v * 3 + 1], vz = vertexNormals[v * 3 + 2]
    let smooth = true
    for (let i = from; i < to && smooth; i++) {
      const f = around[i] - (around[i] % 3)
      smooth = faceNormals[f] * vx + faceNormals[f + 1] * vy + faceNormals[f + 2] * vz >= easy
    }
    for (let i = from; i < to; i++) {
      const corner = around[i], o = corner * 3
      if (smooth) { out[o] = vx; out[o + 1] = vy; out[o + 2] = vz; continue }
      const f = corner - (corner % 3), fx = faceNormals[f], fy = faceNormals[f + 1], fz = faceNormals[f + 2]
      let x = 0, y = 0, z = 0
      for (let j = from; j < to; j++) {
        const g = around[j] - (around[j] % 3), gx = faceNormals[g], gy = faceNormals[g + 1], gz = faceNormals[g + 2]
        if (j !== i && fx * gx + fy * gy + fz * gz < limit) continue
        const w = cornerAngle(positions, indices, around[j])
        x += w * gx; y += w * gy; z += w * gz
      }
      const l = Math.sqrt(x * x + y * y + z * z)
      out[o] = l > 0 ? x / l : fx; out[o + 1] = l > 0 ? y / l : fy; out[o + 2] = l > 0 ? z / l : fz
    }
  }
  return out
}
