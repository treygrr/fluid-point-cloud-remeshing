import type { SourceInput } from '../../../src/engine/types'

export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The mesh as an STL file gives it: every triangle with three vertices of its own. */
export function soup(input: SourceInput): SourceInput {
  const positions = new Float32Array(input.indices.length * 3)
  input.indices.forEach((v, i) => positions.set(input.positions.subarray(v * 3, v * 3 + 3), i * 3))
  return { name: input.name, positions, indices: Uint32Array.from(input.indices, (_, i) => i) }
}

export function mesh(positions: number[], indices: number[]): SourceInput {
  return { name: 'test', positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

/** Distance from a point to a triangle, worked out in another way than the engine does: the plane if the foot of the
 *  perpendicular is inside, else the nearest of the three sides. */
export function triangleDistance(p: number[], a: number[], b: number[], c: number[]): number {
  const sub = (u: number[], v: number[]) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]]
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
  const cross = (u: number[], v: number[]) =>
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
  const n = cross(sub(b, a), sub(c, a))
  const inside = [[a, b], [b, c], [c, a]].every(([s, e]) => dot(cross(sub(e, s), sub(p, s)), n) >= 0)
  if (inside) return Math.abs(dot(sub(p, a), n)) / Math.sqrt(dot(n, n))
  return Math.min(...[[a, b], [b, c], [c, a]].map(([s, e]) => {
    const d = sub(e, s), t = Math.min(1, Math.max(0, dot(sub(p, s), d) / dot(d, d)))
    return Math.hypot(p[0] - s[0] - t * d[0], p[1] - s[1] - t * d[1], p[2] - s[2] - t * d[2])
  }))
}
