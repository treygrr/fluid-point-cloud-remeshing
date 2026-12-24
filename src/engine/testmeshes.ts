// Sample meshes by formula: docs/DESIGN.md, section 4. Every mesh is indexed and welded, its triangles are
// counter-clockwise seen from outside and about evenly sized (all but `tube`, whose long faces are its point), and the
// same arguments always give the same mesh.
//
// `detail` is a number of segments, so the triangle count grows with its square.
import type { SourceInput } from './types'

type Point = (x: number, y: number, z: number) => readonly [number, number, number]

/** Seeded random numbers in [0, 1) (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function segments(detail: number, least: number): number {
  return Math.max(least, Math.round(detail))
}

function mapPoints(positions: Float32Array | Float64Array, f: Point): Float32Array {
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const p = f(positions[i], positions[i + 1], positions[i + 2])
    out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2]
  }
  return out
}

// ---- Geodesic sphere -------------------------------------------------------------------------------------------

/** Unit sphere from an icosahedron whose faces are cut into n * n triangles: 20 n^2 triangles. */
function geodesicSphere(n: number): { positions: Float64Array; indices: Uint32Array } {
  const g = (1 + Math.sqrt(5)) / 2
  const corners = [
    -1, g, 0, 1, g, 0, -1, -g, 0, 1, -g, 0, 0, -1, g, 0, 1, g,
    0, -1, -g, 0, 1, -g, g, 0, -1, g, 0, 1, -g, 0, -1, -g, 0, 1,
  ]
  const faces = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ]
  const positions = new Float64Array((10 * n * n + 2) * 3)
  const indices = new Uint32Array(20 * n * n * 3)
  // Ids: the 12 corners, then n - 1 vertices per edge (from its lower corner up), then the insides of the faces.
  const edgeStart = new Map<number, number>()
  let next = 12
  const id = new Uint32Array((n + 1) * (n + 1))      // id[i * (n + 1) + j]: i steps to corner b, j steps to c
  const edgeVertex = (a: number, b: number, step: number): number => {
    const lo = Math.min(a, b)
    const key = lo * 12 + Math.max(a, b)
    let start = edgeStart.get(key)
    if (start === undefined) {
      start = next
      next += n - 1
      edgeStart.set(key, start)
    }
    return start + (a === lo ? step : n - step) - 1
  }
  let w = 0
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f], b = faces[f + 1], c = faces[f + 2]
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const k = n - i - j
        let v: number
        if (k === n) v = a
        else if (i === n) v = b
        else if (j === n) v = c
        else if (j === 0) v = edgeVertex(a, b, i)
        else if (i === 0) v = edgeVertex(a, c, j)
        else if (k === 0) v = edgeVertex(b, c, j)
        else v = next++
        id[i * (n + 1) + j] = v
        const x = corners[a * 3] * k + corners[b * 3] * i + corners[c * 3] * j
        const y = corners[a * 3 + 1] * k + corners[b * 3 + 1] * i + corners[c * 3 + 1] * j
        const z = corners[a * 3 + 2] * k + corners[b * 3 + 2] * i + corners[c * 3 + 2] * j
        const l = 1 / Math.sqrt(x * x + y * y + z * z)
        positions[v * 3] = x * l; positions[v * 3 + 1] = y * l; positions[v * 3 + 2] = z * l
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        const p = i * (n + 1) + j, q = p + n + 1
        indices[w++] = id[p]; indices[w++] = id[q]; indices[w++] = id[p + 1]
        if (j < n - i - 1) {
          indices[w++] = id[q]; indices[w++] = id[q + 1]; indices[w++] = id[p + 1]
        }
      }
    }
  }
  return { positions, indices }
}

export const BLOB_DETAIL = 64
export const BLOB_SMALL_DETAIL = 16

/** The direction of the blob's nose, seen from its centre. */
export const BLOB_NOSE: readonly [number, number, number] = [0, 0, 1]

/** A sphere pushed out of round by smooth noise, with a nose on +z. 20 detail^2 triangles: 81,920 by default. */
export function blob(detail = BLOB_DETAIL): SourceInput {
  const n = segments(detail, 2)
  const { positions, indices } = geodesicSphere(n)
  const random = seeded(7)
  const waves: { x: number; y: number; z: number; phase: number; size: number }[] = []
  for (let i = 0; i < 7; i++) {
    const z = random() * 2 - 1, turn = random() * 2 * Math.PI, r = Math.sqrt(1 - z * z)
    const rate = 1.4 + 2.2 * random()
    waves.push({
      x: r * Math.cos(turn) * rate, y: r * Math.sin(turn) * rate, z: z * rate,
      phase: random() * 2 * Math.PI, size: 0.11 / rate,
    })
  }
  const nose = 0.24                                     // its width, in radians
  const out = mapPoints(positions, (x, y, z) => {
    let r = 1
    for (const w of waves) r += w.size * Math.sin(w.x * x + w.y * y + w.z * z + w.phase)
    const dot = x * BLOB_NOSE[0] + y * BLOB_NOSE[1] + z * BLOB_NOSE[2]
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)))
    r += 0.38 * Math.exp(-((angle / nose) ** 2))
    return [x * r, y * r, z * r]
  })
  return { name: 'blob', positions: out, indices }
}

/** The same shape with 5,120 triangles, for fast tests. */
export function blobSmall(): SourceInput {
  return blob(BLOB_SMALL_DETAIL)
}

// ---- Boxes -----------------------------------------------------------------------------------------------------

/** A closed box around the origin with nx * ny * nz cells and half sizes hx, hy, hz. */
function box(name: string, nx: number, ny: number, nz: number, hx: number, hy: number, hz: number): SourceInput {
  const cells = [nx, ny, nz], half = [hx, hy, hz]
  const vertexCount = 2 * (nx * ny + ny * nz + nz * nx) + 2
  const positions = new Float32Array(vertexCount * 3)
  const indices = new Uint32Array(4 * (nx * ny + ny * nz + nz * nx) * 3)
  const ids = new Map<number, number>()
  const at = [0, 0, 0]
  const vertex = (): number => {
    const key = at[0] + (nx + 1) * (at[1] + (ny + 1) * at[2])
    let v = ids.get(key)
    if (v === undefined) {
      v = ids.size
      ids.set(key, v)
      for (let k = 0; k < 3; k++) positions[v * 3 + k] = half[k] * ((2 * at[k]) / cells[k] - 1)
    }
    return v
  }
  let w = 0
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3
    const row = cells[v] + 1
    const id = new Uint32Array((cells[u] + 1) * row)
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i <= cells[u]; i++) {
        for (let j = 0; j <= cells[v]; j++) {
          at[axis] = side * cells[axis]; at[u] = i; at[v] = j
          id[i * row + j] = vertex()
        }
      }
      for (let i = 0; i < cells[u]; i++) {
        for (let j = 0; j < cells[v]; j++) {
          const a = id[i * row + j], c = id[(i + 1) * row + j + 1]
          let b = id[(i + 1) * row + j], d = id[i * row + j + 1]
          if (side === 0) { const t = b; b = d; d = t }
          indices[w++] = a; indices[w++] = b; indices[w++] = c
          indices[w++] = a; indices[w++] = c; indices[w++] = d
        }
      }
    }
  }
  return { name, positions, indices }
}

/** The cube from -1 to 1. 12 detail^2 triangles: 19,200 by default. */
export function cube(detail = 40): SourceInput {
  const n = segments(detail, 1)
  return box('cube', n, n, n, 1, 1, 1)
}

/** The rotation that cubeTurned has against cube, as a row-major 3 by 3 matrix: 35 degrees about (1, 2, 3). */
export const CUBE_TURN: readonly number[] = (() => {
  const l = Math.sqrt(14), x = 1 / l, y = 2 / l, z = 3 / l
  const a = (35 * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), t = 1 - c
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ]
})()

/** The cube turned 35 degrees about the axis (1, 2, 3). */
export function cubeTurned(detail = 40): SourceInput {
  const { positions, indices } = cube(detail)
  const m = CUBE_TURN
  const turned = mapPoints(positions, (x, y, z) => [
    m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z,
  ])
  return { name: 'cubeTurned', positions: turned, indices }
}

/** A closed plate of 2 by 2, 0.04 thick, lying in xy. About 4 detail^2 triangles: 14,880 by default. */
export function plate(detail = 60): SourceInput {
  const n = segments(detail, 1)
  return box('plate', n, n, Math.max(1, Math.round(n * 0.02)), 1, 1, 0.02)
}

// ---- Bodies of revolution --------------------------------------------------------------------------------------

const SECTORS = 6

/** Rings from the top (+z) down, each given by its radius, height and number of steps per sector (0: a pole). Two
 *  rings that follow each other have equal steps, or differ by one. */
function revolve(name: string, rings: { r: number; z: number; steps: number }[]): SourceInput {
  const start: number[] = []
  let vertexCount = 0, triangleCount = 0
  rings.forEach((ring, i) => {
    start.push(vertexCount)
    vertexCount += ring.steps === 0 ? 1 : ring.steps * SECTORS
    if (i > 0) triangleCount += (ring.steps + rings[i - 1].steps) * SECTORS
  })
  const positions = new Float32Array(vertexCount * 3)
  const indices = new Uint32Array(triangleCount * 3)
  rings.forEach((ring, i) => {
    const count = Math.max(1, ring.steps * SECTORS)
    for (let k = 0; k < count; k++) {
      const a = (2 * Math.PI * k) / count, v = (start[i] + k) * 3
      positions[v] = ring.steps === 0 ? 0 : ring.r * Math.cos(a)
      positions[v + 1] = ring.steps === 0 ? 0 : ring.r * Math.sin(a)
      positions[v + 2] = ring.z
    }
  })
  let w = 0
  const add = (a: number, b: number, c: number): void => {
    indices[w++] = a; indices[w++] = b; indices[w++] = c
  }
  for (let i = 1; i < rings.length; i++) {
    const up = rings[i - 1].steps, low = rings[i].steps
    const upper = (s: number, t: number): number => start[i - 1] + (up === 0 ? 0 : (s * up + t) % (up * SECTORS))
    const lower = (s: number, t: number): number => start[i] + (low === 0 ? 0 : (s * low + t) % (low * SECTORS))
    for (let s = 0; s < SECTORS; s++) {
      if (low > up) {
        for (let t = 0; t < low; t++) add(lower(s, t), lower(s, t + 1), upper(s, t))
        for (let t = 0; t < up; t++) add(upper(s, t), lower(s, t + 1), upper(s, t + 1))
      } else if (low < up) {
        for (let t = 0; t < up; t++) add(upper(s, t + 1), upper(s, t), lower(s, t))
        for (let t = 0; t < low; t++) add(lower(s, t), lower(s, t + 1), upper(s, t + 1))
      } else {
        for (let t = 0; t < low; t++) {
          add(lower(s, t), lower(s, t + 1), upper(s, t + 1))
          add(lower(s, t), upper(s, t + 1), upper(s, t))
        }
      }
    }
  }
  return { name, positions, indices }
}

/** A round bar along z with half spheres at its ends: radius 0.5, length 3. About 58 detail^2 triangles: 39,000. */
export function capsule(detail = 26): SourceInput {
  const n = segments(detail, 2), radius = 0.5, half = 1
  const rows = Math.max(1, Math.round((2 * half * SECTORS * n) / (2 * Math.PI * radius)))
  const rings: { r: number; z: number; steps: number }[] = []
  for (let i = 0; i <= n; i++) {
    const a = (Math.PI / 2) * (i / n)
    rings.push({ r: radius * Math.sin(a), z: half + (i === n ? 0 : radius * Math.cos(a)), steps: i })
  }
  for (let i = 1; i < rows; i++) rings.push({ r: radius, z: half * (1 - (2 * i) / rows), steps: n })
  for (let i = n; i >= 0; i--) rings.push({ r: rings[i].r, z: -rings[i].z, steps: i })
  return revolve('capsule', rings)
}

/** A cylinder along z with flat caps and sharp rims: radius 0.5, height 1.2. About 40 detail^2 triangles: 19,000. */
export function cylinder(detail = 22): SourceInput {
  const n = segments(detail, 1), radius = 0.5, half = 0.6
  const rows = Math.max(1, Math.round((2 * half * SECTORS * n) / (2 * Math.PI * radius)))
  const rings: { r: number; z: number; steps: number }[] = []
  for (let i = 0; i <= n; i++) rings.push({ r: (radius * i) / n, z: half, steps: i })
  for (let i = 1; i < rows; i++) rings.push({ r: radius, z: half * (1 - (2 * i) / rows), steps: n })
  for (let i = n; i >= 0; i--) rings.push({ r: (radius * i) / n, z: -half, steps: i })
  return revolve('cylinder', rings)
}

/** A ring around z: large radius 1, small radius 0.4. 5 detail^2 triangles: 20,480 by default. */
export function torus(detail = 64): SourceInput {
  const nv = segments(detail, 4), nu = Math.round(nv * 2.5)
  const big = 1, small = 0.4
  const positions = new Float32Array(nu * nv * 3)
  const indices = new Uint32Array(nu * nv * 6)
  let w = 0
  for (let i = 0; i < nu; i++) {
    const a = (2 * Math.PI * i) / nu, i1 = (i + 1) % nu
    for (let j = 0; j < nv; j++) {
      const b = (2 * Math.PI * j) / nv, j1 = (j + 1) % nv
      const v = (i * nv + j) * 3, r = big + small * Math.cos(b)
      positions[v] = r * Math.cos(a); positions[v + 1] = r * Math.sin(a); positions[v + 2] = small * Math.sin(b)
      const p = i * nv + j, q = i1 * nv + j, s = i1 * nv + j1, t = i * nv + j1
      indices[w++] = p; indices[w++] = q; indices[w++] = s
      indices[w++] = p; indices[w++] = s; indices[w++] = t
    }
  }
  return { name: 'torus', positions, indices }
}

// ---- An open sheet ---------------------------------------------------------------------------------------------

/** The spike of `spikes`: where it stands, how high and how wide it is. */
export const SPIKE = { x: -0.45, y: 0.1, height: 0.8, width: 0.16 } as const

/** An open sheet over [-1, 1]^2, facing +z: a height field with one tall narrow spike and gentle bumps.
 *  2 detail^2 triangles: 39,200 by default. */
export function spikes(detail = 140): SourceInput {
  const n = segments(detail, 8)
  // x, y, height, width
  const bumps = [
    [0.02, -0.15, -0.16, 0.34], [0.3, 0.15, 0.1, 0.26], [0.75, -0.1, 0.18, 0.32],
    [0.5, 0.75, -0.1, 0.36], [-0.5, -0.7, 0.12, 0.34], [-0.7, 0.75, 0.08, 0.3],
  ]
  // An even grid would leave long, large triangles on the flanks of the spike. So inside a circle around it the grid
  // is drawn in towards the spike, such that every grid cell covers the same area of the spike's surface.
  const reach = 0.5, steps = 2000
  const area = new Float64Array(steps + 1)
  for (let i = 1; i <= steps; i++) {
    const r = (reach * (i - 0.5)) / steps
    const slope = ((-2 * r) / SPIKE.width ** 2) * SPIKE.height * Math.exp(-((r / SPIKE.width) ** 2))
    area[i] = area[i - 1] + r * Math.sqrt(1 + slope * slope)
  }
  const drawnIn = (g: number): number => {              // grid radius to radius on the sheet
    const want = area[steps] * (g / reach) ** 2
    let lo = 0, hi = steps
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (area[mid] <= want) lo = mid
      else hi = mid
    }
    // Between two entries the area grows with the square of the radius.
    const f = (want - area[lo]) / (area[hi] - area[lo])
    return (reach / steps) * Math.sqrt(lo * lo + f * (hi * hi - lo * lo))
  }
  const positions = new Float32Array((n + 1) * (n + 1) * 3)
  const indices = new Uint32Array(n * n * 6)
  let w = 0
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      let x = (2 * i) / n - 1, y = (2 * j) / n - 1
      const dx = x - SPIKE.x, dy = y - SPIKE.y, g = Math.sqrt(dx * dx + dy * dy)
      if (g > 0 && g < reach) {
        const s = drawnIn(g) / g
        x = SPIKE.x + dx * s; y = SPIKE.y + dy * s
      }
      let z = SPIKE.height * Math.exp(-((x - SPIKE.x) ** 2 + (y - SPIKE.y) ** 2) / SPIKE.width ** 2)
      for (const b of bumps) z += b[2] * Math.exp(-((x - b[0]) ** 2 + (y - b[1]) ** 2) / b[3] ** 2)
      const p = i * (n + 1) + j
      positions[p * 3] = x; positions[p * 3 + 1] = y; positions[p * 3 + 2] = z
      if (i < n && j < n) {
        const q = p + n + 1
        indices[w++] = p; indices[w++] = q; indices[w++] = q + 1
        indices[w++] = p; indices[w++] = q + 1; indices[w++] = p + 1
      }
    }
  }
  return { name: 'spikes', positions, indices }
}

// ---- A hard-surface part with long gaps ------------------------------------------------------------------------

/** The tube: half its width outside and inside, its length along z, and the length of the dense part at each end. */
export const TUBE = { outer: 0.5, inner: 0.35, length: 6, collar: 0.5 } as const

/** A long hollow square tube along z with sharp edges, closed (it has the shape of a ring). It is dense at its two
 *  ends, but between them every face runs the whole way in one piece: long, thin triangles with no vertex along
 *  them. This is the one sample that is not evenly sized, on purpose. About 18 detail^2 triangles: 19,456. */
export function tube(detail = 32): SourceInput {
  const n = segments(detail, 2), around = 4 * n
  const m = Math.max(1, Math.round((n * TUBE.collar) / (2 * TUBE.outer)))             // rings in a dense end
  const r = Math.max(1, Math.round((n * (TUBE.outer - TUBE.inner)) / (2 * TUBE.outer)))   // steps across the wall
  const half = TUBE.length / 2
  // The profile is a closed loop: up the outside, in over the end at +z, down the inside, out over the end at -z.
  // Each entry is a height and how far in from the outside (0) to the inside (1).
  const heights: number[] = []
  for (let k = 0; k <= m; k++) heights.push(-half + (TUBE.collar * k) / m)
  for (let k = 0; k <= m; k++) heights.push(half - TUBE.collar + (TUBE.collar * k) / m)
  const profile: [number, number][] = heights.map(z => [z, 0])
  for (let k = 1; k < r; k++) profile.push([half, k / r])
  for (let k = heights.length - 1; k >= 0; k--) profile.push([heights[k], 1])
  for (let k = 1; k < r; k++) profile.push([-half, 1 - k / r])

  const rows = profile.length
  const positions = new Float32Array(rows * around * 3)
  const indices = new Uint32Array(rows * around * 6)
  let w = 0
  for (let j = 0; j < rows; j++) {
    const [z, inward] = profile[j], h = TUBE.outer + (TUBE.inner - TUBE.outer) * inward, j1 = (j + 1) % rows
    for (let i = 0; i < around; i++) {
      // Around the square, counter-clockwise seen from +z, starting at the corner (h, -h).
      const side = Math.floor(i / n), t = (2 * h * (i % n)) / n, v = (j * around + i) * 3
      positions[v] = side === 0 ? h : side === 1 ? h - t : side === 2 ? -h : -h + t
      positions[v + 1] = side === 0 ? -h + t : side === 1 ? h : side === 2 ? h - t : -h
      positions[v + 2] = z
      const i1 = (i + 1) % around
      const p = j * around + i, q = j1 * around + i, s = j1 * around + i1, u = j * around + i1
      indices[w++] = p; indices[w++] = u; indices[w++] = s
      indices[w++] = p; indices[w++] = s; indices[w++] = q
    }
  }
  return { name: 'tube', positions, indices }
}

// ---- The list --------------------------------------------------------------------------------------------------

/** In display order. */
export const SAMPLE_NAMES = [
  'blob', 'cube', 'cubeTurned', 'capsule', 'cylinder', 'torus', 'plate', 'spikes', 'tube',
] as const

export type SampleName = (typeof SAMPLE_NAMES)[number]

export const TEST_MESHES: Record<SampleName, (detail?: number) => SourceInput> = {
  blob, cube, cubeTurned, capsule, cylinder, torus, plate, spikes, tube,
}
