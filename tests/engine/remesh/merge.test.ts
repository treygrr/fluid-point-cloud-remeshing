// The merge brush (docs/DESIGN.md, section 2.14): points closer together than the brush is wide become one.
import { describe, expect, it } from 'vitest'
import { modelFacts, quadsOnlyFaults, recordRun, surfaceFaults } from '../../../src/engine/invariants'
import { createSession } from '../../../src/engine/pipeline'
import { contextOf, newCache } from '../../../src/engine/remesh/context'
import { prepareSource } from '../../../src/engine/source'
import { cube, torus } from '../../../src/engine/testmeshes'
import type { Mirror, Params, SourceInput, Stroke } from '../../../src/engine/types'

const AT: Params = { density: 10, fillGaps: true, gapLength: 4 }
const merge = (points: number[], radius: number, amount = 1, mirror?: Mirror): Stroke =>
  ({ id: `m${amount}`, kind: 'merge', points, radius, amount, ...(mirror ? { mirror } : {}) })

async function run(input: SourceInput, strokes: Stroke[], mirror?: Mirror) {
  const source = prepareSource(input), session = createSession()
  await session.loadSource(input)
  const swept = await recordRun(AT, session.run(AT, { strokes, mirror }), source), { mesh, stats } = session.current()!
  const faults = [...quadsOnlyFaults(swept), ...surfaceFaults(swept, modelFacts(source))]
  // Of the points on the side of the model that faces up: a brush does not reach through a thin wall.
  const near = (at: number[], reach: number, up: number[]): number => {
    let count = 0
    for (let i = 0; i < mesh.points.length; i += 3) {
      if (up.reduce((sum, x, k) => sum + x * mesh.normals[i + k], 0) > 0 && Math.hypot(...at.map((x, k) => x - mesh.points[i + k])) < (reach / 100) * source.diagonal) count++
    }
    return count
  }
  return { faults, stats, near }
}

/** A slab with raised square studs on top: small creases with a corner every few vertices. */
function studs(n = 64, every = 16): SourceInput {
  const positions: number[] = [], indices: number[] = [], id = (i: number, j: number, top: number): number =>
    top * (n + 1) ** 2 + j * (n + 1) + i
  for (const top of [0, 1]) for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const up = top === 1 && i % every > 3 && i % every < 12 && j % every > 3 && j % every < 12
    positions.push((i / n) * 2 - 1, top ? (up ? 0.13 : 0.1) : -0.1, (j / n) * 2 - 1)
  }
  const quad = (a: number, b: number, c: number, d: number): void => { indices.push(a, b, c, a, c, d) }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    quad(id(i, j, 1), id(i, j + 1, 1), id(i + 1, j + 1, 1), id(i + 1, j, 1))
    quad(id(i, j, 0), id(i + 1, j, 0), id(i + 1, j + 1, 0), id(i, j + 1, 0))
  }
  for (let k = 0; k < n; k++) {
    quad(id(k + 1, 0, 0), id(k, 0, 0), id(k, 0, 1), id(k + 1, 0, 1))
    quad(id(k, n, 0), id(k + 1, n, 0), id(k + 1, n, 1), id(k, n, 1))
    quad(id(0, k, 0), id(0, k + 1, 0), id(0, k + 1, 1), id(0, k, 1))
    quad(id(n, k + 1, 0), id(n, k, 0), id(n, k, 1), id(n, k + 1, 1))
  }
  return { name: 'studs', positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

describe('merging', () => {
  it('makes one point of those under a dab, creases and corners too, and keeps the surface whole', async () => {
    const ring = torus(), start = Array.from(ring.positions.slice(0, 3)), out = Array.from(prepareSource(ring).vertexNormals.slice(0, 3))
    for (const [input, at, up] of [[studs(), [0, 0.1, 0], [0, 1, 0]], [ring, start, out]] as const) {
      const before = await run(input, []), after = await run(input, [merge([...at], 8)])
      expect(before.near([...at], 7.5, [...up])).toBeGreaterThan(5)
      // One or two as a rule; where creases ran out of the brush up to four.
      expect(after.near([...at], 7.5, [...up])).toBeLessThanOrEqual(4)
      expect(after.near([...at], 7.5, [...up]) * 2).toBeLessThan(before.near([...at], 7.5, [...up]))
      expect(after.stats.points).toBeLessThan(before.stats.points)
      expect(after.faults).toEqual([])
      expect(after.stats.folded).toBe(0)
    }
  })

  it('lets the corner of a cube and its long edges stay', () => {
    const source = prepareSource(cube(24)), at = Array.from(source.positions.slice(0, 3))
    const cache = newCache(), plain = contextOf(source, AT, { strokes: [] }, cache)
    const merged = contextOf(source, AT, { strokes: [merge(at, 8)] }, cache)
    expect(merged.lines).toBe(plain.lines)
  })

  it('erased, or never touched, is the run without it to the last bit', () => {
    const source = prepareSource(studs()), at = [0, 0.1, 0], cache = newCache()
    const plain = contextOf(source, AT, { strokes: [] }, cache)
    const erased = contextOf(source, AT, { strokes: [merge(at, 8), merge(at, 9, -1)] }, cache)
    expect(erased.paint.merge.every(width => width === 0)).toBe(true)
    expect(erased.lines).toBe(plain.lines)
    expect(erased.sizing).toEqual(plain.sizing)
  })

  it('merges on both sides of a mirror', async () => {
    const mirror: Mirror = [0, null, null], { near, faults } = await run(studs(), [merge([0.5, 0.1, 0], 8, 1, mirror)], mirror)
    expect(near([0.5, 0.1, 0], 7.5, [0, 1, 0])).toBeLessThanOrEqual(2)
    expect(near([-0.5, 0.1, 0], 7.5, [0, 1, 0])).toBeLessThanOrEqual(2)
    expect(faults).toEqual([])
  })
})
