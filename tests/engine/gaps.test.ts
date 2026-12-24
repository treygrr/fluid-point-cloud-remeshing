// Fill Long Gaps through whole runs: docs/DESIGN.md, section 5, item 18. The tube has 9,728 vertices, all within half
// a unit of its two ends, and 5 units between them without any. What the filling does to the candidates and to the
// start of the cloud alone is in remesh/candidates.test.ts and remesh/cloud.test.ts.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../src/engine/defaults'
import { modelFacts, quadsOnlyFaults, surfaceFaults } from '../../src/engine/invariants'
import { K, KIND } from '../../src/engine/remesh/contract'
import { blobSmall, cube, SAMPLE_NAMES, TEST_MESHES, tube, TUBE } from '../../src/engine/testmeshes'
import type { Snapshot, Vec3 } from '../../src/engine/types'
import {
  candidatesOf, dab, distance, NONE, onModel, open, pickedIn, quadEdges, recorded, rowsNear, sameRow, type SnapshotEvent,
} from './runs'

/** A value made once, when it is first asked for. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null
  return () => (made ??= { value: make() }).value
}

/** Half the length of the stretch without vertices: from the middle of the tube to where a collar begins. */
const BARE = TUBE.length / 2 - TUBE.collar
const inBareStretch = (p: ArrayLike<number>, i: number, margin = 1e-6): boolean => Math.abs(p[i * 3 + 2]) < BARE - margin

const theTube = once(async () => {
  const opened = await open(tube())
  return { opened, model: modelFacts(opened.source) }
})
const filled = once(async () => recorded((await theTube()).opened))
const bare = once(async () => recorded((await theTube()).opened, { fillGaps: false }))

/** The longest edge of the quads, in sizes of the larger and of the smaller of the two cubes at its ends. */
function longestEdge(mesh: Snapshot): { ofLarger: number; ofSmaller: number } {
  let ofLarger = 0, ofSmaller = 0
  for (const [i, j, long] of quadEdges(mesh)) {
    ofLarger = Math.max(ofLarger, long / Math.max(mesh.sizes[i], mesh.sizes[j]))
    ofSmaller = Math.max(ofSmaller, long / Math.min(mesh.sizes[i], mesh.sizes[j]))
  }
  return { ofLarger, ofSmaller }
}

describe('18: long gaps, filled (the default)', () => {
  it('the tube has 50,432 vertices to stand on, 40,704 of them filled, and the cloud starts on 15,130', async () => {
    const { opened } = await theTube(), { seen, run } = await filled()
    expect(opened.info.vertices).toBe(9728)
    for (const { stats } of seen) expect([stats.candidates, stats.filled, stats.points]).toEqual([50432, 40704, 15130])
    expect(run.stats.stopped).toBe('settled')
  })

  // Measured: 30.13% of the 40,704 candidates in the bare stretch.
  it('along the stretch without vertices the cloud starts as dense as elsewhere: on 27% to 33% of the filled vertices', async () => {
    const { opened } = await theTube(), { seen } = await filled()
    const candidates = candidatesOf(opened.source), on = pickedIn(candidates, seen[0])
    let there = 0, taken = 0
    for (let v = 0; v < candidates.count; v++) {
      if (!inBareStretch(candidates.positions, v)) continue
      there++
      taken += on[v]
    }
    expect(there).toBe(40704)
    expect(taken / there).toBeGreaterThanOrEqual(0.27)
    expect(taken / there).toBeLessThanOrEqual(0.33)
  })

  // Measured: the longest edge is 1.68 sizes of the cubes at its ends; 12,497 of the 15,502 quads lie in the stretch.
  it('the quads cover the long faces with cubes at every corner: no edge longer than 3 times the size of the cubes at its ends', async () => {
    const { model } = await theTube(), { seen, run } = await filled(), { mesh, stats } = seen.at(-1)!
    const longest = longestEdge(mesh)
    expect(longest.ofLarger).toBeLessThanOrEqual(3)
    expect(longest.ofSmaller).toBeLessThanOrEqual(3)
    // A third of the quads at least lie in the stretch that has no vertex of the model.
    let there = 0
    for (let f = 0; f < mesh.quads.length; f += 4) {
      if ([0, 1, 2, 3].every(k => inBareStretch(mesh.points, mesh.quads[f + k]))) there++
    }
    expect(there).toBeGreaterThan(stats.quads / 3)
    expect(quadsOnlyFaults(run)).toEqual([])
    expect(surfaceFaults(run, model)).toEqual([])
    expect(stats.folded).toBe(0)
  })

  // Measured: the cloud starts on 93.3% and 92.5% of the 134 candidates in the middle of the dab (30.6% without it),
  // and the longest edge of the result is 2.02 sizes of the larger cube at its ends (2.27 of the smaller).
  it.each([[0.5, 0.1, 0.2], [0.1, 0.5, -1.3]] as Vec3[])(
    'a density dab of +1 in the middle of a long face, near (%s, %s, %s): the cloud starts on nearly every filled vertex under it', async (...near) => {
      const { opened } = await theTube(), { point, normal } = onModel(opened.source, near), r = 0.1 * opened.info.diagonal
      expect(inBareStretch(point, 0, 1)).toBe(true)
      const { seen, run } = await recorded(opened, {}, { strokes: [dab('density', point, 1)] })
      const candidates = candidatesOf(opened.source), on = pickedIn(candidates, seen[0]), before = pickedIn(candidates, (await filled()).seen[0])
      // The candidates under the dab: on its side of the wall, which is thinner than the brush is wide.
      let middle = 0, taken = 0, takenBefore = 0, changedBeyond = 0
      for (let v = 0; v < candidates.count; v++) {
        const d = distance(candidates.positions, v, point), n = candidates.normals
        if (d > r && on[v] !== before[v]) changedBeyond++
        if (d >= r / 3 || n[v * 3] * normal[0] + n[v * 3 + 1] * normal[1] + n[v * 3 + 2] * normal[2] <= K.THROUGH_DOT) continue
        middle++
        taken += on[v]
        takenBefore += before[v]
        expect(candidates.kinds[v]).not.toBe(0)                 // a filled vertex, none of the model's
      }
      expect(middle).toBeGreaterThan(50)
      expect(taken / middle).toBeGreaterThanOrEqual(0.85)
      expect(takenBefore / middle).toBeLessThan(0.4)
      expect(changedBeyond).toBe(0)
      expect(run.stats.stopped).toBe('settled')
      expect(run.stats.points).toBeGreaterThan(15130)
      expect(longestEdge(seen.at(-1)!.mesh).ofLarger).toBeLessThanOrEqual(3)
    })

  // Measured: 94 cubes start under the dab within half its radius, all held and still; 111 are held in all; the 102
  // of the inner wall that are as near are free.
  it('a magnetism dab of +1 there holds the cubes on the filled vertices they start on', async () => {
    const { opened } = await theTube(), { point, normal } = onModel(opened.source, [0.5, 0.1, 0.2]), r = 0.1 * opened.info.diagonal
    const { seen } = await recorded(opened, {}, { strokes: [dab('magnetism', point, 1)] })
    const first = seen[0].mesh, result = seen.at(-1)!, n = first.normals
    // The cubes under the dab: on its side of the wall. Those of the inner wall behind it are in reach, and are left
    // free.
    const inReach = rowsNear(first, point, 0.5 * r, result.stats.points)
    const under = inReach.filter(i => n[i * 3] * normal[0] + n[i * 3 + 1] * normal[1] + n[i * 3 + 2] * normal[2] > K.THROUGH_DOT)
    const behind = inReach.filter(i => n[i * 3] * normal[0] + n[i * 3 + 1] * normal[1] + n[i * 3 + 2] * normal[2] < -0.9)
    expect(under.length).toBeGreaterThan(40)
    expect(under.filter(i => result.mesh.kinds[i] !== KIND.HELD || !sameRow(first, result.mesh, i))).toEqual([])
    expect(behind.length).toBeGreaterThan(40)
    expect(behind.filter(i => result.mesh.kinds[i] === KIND.HELD)).toEqual([])
    expect(result.stats.held).toBeGreaterThanOrEqual(under.length)
    expect(result.stats.held).toBeLessThan(2 * under.length)
  })
})

describe('18: long gaps, not filled', () => {
  it('the tube has its 9,728 vertices to stand on, and the cloud starts on 2,918 of them, bit for bit', async () => {
    const { opened } = await theTube(), { seen } = await bare()
    for (const { stats } of seen) expect([stats.candidates, stats.filled, stats.points]).toEqual([9728, 0, 2918])
    const vertices = new Set<string>(), model = opened.input.positions, start = seen[0].mesh.points, own = new Set<string>()
    for (let v = 0; v < model.length; v += 3) vertices.add(model.subarray(v, v + 3).join())
    for (let i = 0; i < 2918; i++) own.add(start.subarray(i * 3, i * 3 + 3).join())
    expect(own.size).toBe(2918)
    expect([...own].every(point => vertices.has(point))).toBe(true)
  })

  // Measured: no cube and no added vertex anywhere in the bare stretch; the deepest cube lies 0.000 into it.
  it('at rest no cube lies in the middle 4 units of the stretch without vertices, in any round', async () => {
    const { seen } = await bare()
    for (const { mesh, stats, pass } of seen) {
      const inside = rowsNear(mesh, [0, 0, 0], Infinity, stats.points).filter(i => Math.abs(mesh.points[i * 3 + 2]) < 2)
      expect(inside, `round ${pass}`).toEqual([])
    }
    const { mesh } = seen.at(-1)!
    expect(rowsNear(mesh, [0, 0, 0], Infinity).filter(i => Math.abs(mesh.points[i * 3 + 2]) < 2)).toEqual([])
  })

  // Measured: 132 quads with two edges of 5 units each; no other edge is longer than 0.073 units.
  it('the stretch is spanned by long quads: two edges of 4.5 units or more, and both short ends on cubes of the collars', async () => {
    const { model } = await theTube(), { seen, run } = await bare(), { mesh, stats } = seen.at(-1)!, p = mesh.points
    let long = 0, others = 0
    for (let f = 0; f < mesh.quads.length; f += 4) {
      let edges = 0, across = 0
      for (let k = 0; k < 4; k++) {
        const i = mesh.quads[f + k], j = mesh.quads[f + ((k + 1) & 3)]
        if (Math.hypot(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2]) >= 4.5) edges++
        if (p[i * 3 + 2] * p[j * 3 + 2] < 0) across++
      }
      if (edges === 2 && across === 2) long++
      else if (edges > 0 || across > 0) others++
    }
    expect(long).toBeGreaterThanOrEqual(100)
    expect(others).toBe(0)
    expect(run.stats.stopped).toBe('settled')
    expect(quadsOnlyFaults(run)).toEqual([])
    expect(surfaceFaults(run, model)).toEqual([])
    expect(stats.folded).toBe(0)
    // The quads elsewhere are as large as their cubes.
    expect(stats.quads).toBeGreaterThan(2500)
  })
})

describe('18: what counts as long', () => {
  /** The start of a run, which is then cancelled: the stats of snapshot 0 say what was filled. */
  async function start(session: Awaited<ReturnType<typeof open>>['session'], gapLength: number): Promise<SnapshotEvent> {
    const signal = { cancelled: false }
    let first: SnapshotEvent | null = null
    for await (const event of session.run(makeParams({ gapLength }), NONE, signal)) {
      if (event.kind !== 'snapshot') continue
      first ??= event
      signal.cancelled = true
    }
    return first!
  }

  it.each([...SAMPLE_NAMES.filter(name => name !== 'tube'), 'blobSmall'] as const)('%s: with the gap length at 50 nothing is long, and nothing is filled', async name => {
    const { session, info } = await open(name === 'blobSmall' ? blobSmall() : TEST_MESHES[name]())
    const { stats } = await start(session, 50)
    expect([stats.candidates, stats.filled]).toEqual([info.vertices, 0])
    session.dispose()
  })

  // Measured: tube(8), 640 vertices: 2,560 filled at a gap length of 2 to 16, none at 50. cube(4), 98 vertices: 4,416
  // filled at 2 and 4, none from 8 on.
  it('the gap length decides it: a face that is long at 4 typical edges is not long at 50', async () => {
    const short = await open(tube(8)), box = await open(cube(4))
    const filledAt = async (session: typeof short.session, gapLength: number): Promise<number> => (await start(session, gapLength)).stats.filled
    expect([await filledAt(short.session, 4), await filledAt(short.session, 16), await filledAt(short.session, 50)]).toEqual([2560, 2560, 0])
    expect([await filledAt(box.session, 2), await filledAt(box.session, 4), await filledAt(box.session, 8)]).toEqual([4416, 4416, 0])
    // What is not filled is not a candidate: the cloud is counted from the vertices of the model alone.
    expect((await start(short.session, 50)).stats).toMatchObject({ candidates: 640, points: 192 })
    expect((await start(short.session, 4)).stats).toMatchObject({ candidates: 3200, points: 960 })
    short.session.dispose()
    box.session.dispose()
  })

  // Its long edges are 5 units, its typical edge about 0.03: long at any gap length that can be set.
  it('the tube: with the gap length at 50 its long faces are filled as they are by default', async () => {
    const { opened } = await theTube()
    expect((await start(opened.session, 50)).stats).toMatchObject({ candidates: 50432, filled: 40704, points: 15130 })
    expect((await start(opened.session, 4)).stats).toMatchObject({ candidates: 50432, filled: 40704, points: 15130 })
  })
})
