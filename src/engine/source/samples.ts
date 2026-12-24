// Points spread evenly by area over the source.

export interface Samples {
  count: number
  /** xyz per sample. */
  positions: Float32Array
  /** Unit surface normals, interpolated like SurfaceHit's. */
  normals: Float32Array
  triangles: Uint32Array
  /** The surface area one sample stands for. */
  areaEach: number
}

/** The surface is laid out as a line, triangle after triangle in the order of the search tree (so neighbours on the
 *  line are neighbours in space), and cut into `count` equal lengths; each gets one sample at a random place. */
export function sampleSurface(
  points: Float32Array, indices: Uint32Array, cornerNormals: Float32Array, faceAreas: Float32Array, area: number,
  order: Uint32Array, count: number,
): Samples {
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), triangles = new Uint32Array(count)
  let seed = 20261223
  const random = (): number => {                        // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1)
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  // Inside the triangles: the R2 sequence, which spreads better than random numbers when many fall in one triangle.
  let p = random(), q = random()
  let slot = 0, end = faceAreas[order[0]]
  for (let s = 0; s < count; s++) {
    const at = ((s + random()) / count) * area
    while (end < at && slot < order.length - 1) end += faceAreas[order[++slot]]
    const t = order[slot]
    p = (p + 0.7548776662466927) % 1; q = (q + 0.5698402909980532) % 1
    const v = p + q > 1 ? 1 - p : p, w = p + q > 1 ? 1 - q : q, u = 1 - v - w
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3, n = t * 9
    let nx = 0, ny = 0, nz = 0
    for (let k = 0; k < 3; k++) {
      positions[s * 3 + k] = u * points[a + k] + v * points[b + k] + w * points[c + k]
      const m = u * cornerNormals[n + k] + v * cornerNormals[n + 3 + k] + w * cornerNormals[n + 6 + k]
      if (k === 0) nx = m
      else if (k === 1) ny = m
      else nz = m
    }
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    normals[s * 3] = nx * l; normals[s * 3 + 1] = ny * l; normals[s * 3 + 2] = nz * l
    triangles[s] = t
  }
  return { count, positions, normals, triangles, areaEach: area / count }
}
