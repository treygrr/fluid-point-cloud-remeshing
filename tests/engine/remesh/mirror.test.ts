// A symmetric cloud (docs/DESIGN.md, section 2.9, "Mirrored"): with mirror planes in the guides of a run the rows of
// one side are laid on the other as their images, and the cubes of the two sides stay images of each other while
// they settle. Whole runs through createSession, as a user runs them.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import {
  digest, expectedPoints, modelFacts, quadsOnlyFaults, recordRun, surfaceFaults, ON_SURFACE,
} from '../../../src/engine/invariants'
import { createSession } from '../../../src/engine/pipeline'
import { contextOf } from '../../../src/engine/remesh/context'
import { Cloud, K, KIND, mirrorPlanes } from '../../../src/engine/remesh/contract'
import { planPlaces } from '../../../src/engine/remesh/plan'
import { seed } from '../../../src/engine/remesh/seed'
import { prepareSource } from '../../../src/engine/source'
import { blobSmall, capsule, cube, cylinder, plate, torus, tube } from '../../../src/engine/testmeshes'
import type { Guides, SourceInput, Mirror, Session, Snapshot, Stats, Stroke } from '../../../src/engine/types'

interface Run { start: Snapshot; mesh: Snapshot; stats: Stats; passes: Snapshot[] }
async function run(session: Session, guides: Guides, density = 30): Promise<Run> {
  const passes: Snapshot[] = []
  let last: { mesh: Snapshot; stats: Stats } | null = null
  for await (const event of session.run(makeParams({ density }), guides)) {
    if (event.kind !== 'snapshot') continue
    passes.push({ ...event.mesh, points: event.mesh.points.slice(), kinds: event.mesh.kinds.slice() })
    last = event
  }
  if (!last) throw new Error('The run gave no snapshot.')
  return { start: passes[0], mesh: last.mesh, stats: last.stats, passes }
}
async function loaded(make: () => SourceInput): Promise<{ session: Session; middle: [number, number, number] }> {
  const session = createSession(), info = await session.loadSource(make())
  return { session, middle: [0, 1, 2].map(a => (info.bboxMin[a] + info.bboxMax[a]) / 2) as [number, number, number] }
}

/** For the rows of a snapshot: how far the image of each across the plane of axis `a` lies from the nearest row, in
 *  sides of the row, in rising order; and the share of the quads whose image is a quad. */
function mirrored(mesh: Snapshot, a: number, plane: number, rows = mesh.points.length / 3) {
  const P = mesh.points, all = P.length / 3
  let cell = 0
  for (let i = 0; i < all; i++) cell += mesh.sizes[i]
  cell = (cell / all) * 1.5
  const key = (x: number, y: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
  const grid = new Map<string, number[]>()
  for (let i = 0; i < all; i++) {
    const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])
    if (!grid.has(k)) grid.set(k, [])
    grid.get(k)!.push(i)
  }
  const image = new Int32Array(all).fill(-1), off: number[] = []
  for (let i = 0; i < all; i++) {
    const q = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]
    q[a] = 2 * plane - q[a]
    let best = -1, least = Infinity
    const c = q.map(x => Math.floor(x / cell))
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      for (const j of grid.get(`${c[0] + x},${c[1] + y},${c[2] + z}`) ?? []) {
        const d = (P[j * 3] - q[0]) ** 2 + (P[j * 3 + 1] - q[1]) ** 2 + (P[j * 3 + 2] - q[2]) ** 2
        if (d < least) { least = d; best = j }
      }
    }
    const sides = Math.min(2, Math.sqrt(least) / mesh.sizes[i])
    if (sides < 0.05) image[i] = best
    if (i < rows) off.push(sides)
  }
  off.sort((x, y) => x - y)
  const name = (q: number[]): string => [...q].sort((x, y) => x - y).join()
  const quads = new Set<string>(), Q = mesh.quads
  for (let q = 0; q < Q.length; q += 4) quads.add(name([Q[q], Q[q + 1], Q[q + 2], Q[q + 3]]))
  let same = 0
  for (let q = 0; q < Q.length; q += 4) {
    const there = [image[Q[q]], image[Q[q + 1]], image[Q[q + 2]], image[Q[q + 3]]]
    if (there.every(row => row >= 0) && quads.has(name(there))) same++
  }
  return {
    mean: off.reduce((x, y) => x + y, 0) / off.length, p99: off[Math.floor(off.length * 0.99)], max: off[off.length - 1],
    quads: Q.length ? same / (Q.length / 4) : 1,
  }
}

describe('a symmetric cloud', () => {
  it('on the torus every cube is the image of another, in every round from the eighth on and at rest', async () => {
    const { session, middle } = await loaded(torus)
    const plain = await run(session, { strokes: [] })
    const symmetric = await run(session, { strokes: [], mirror: [middle[0], null, null] })
    expect(mirrored(plain.mesh, 0, middle[0], plain.stats.points).mean).toBeGreaterThan(0.2)      // not by itself
    const at = mirrored(symmetric.mesh, 0, middle[0], symmetric.stats.points)
    expect(at.max).toBeLessThan(1e-3)
    expect(at.quads).toBeGreaterThan(0.8)
    // The cubes start on vertices as ever, flow to their places, and are images of each other from then on.
    expect(symmetric.stats.points).toBe(plain.stats.points)
    expect(Array.from(symmetric.start.points)).toEqual(Array.from(plain.start.points))
    expect(symmetric.passes.length).toBeGreaterThan(K.FLOW_ROUNDS + 2)
    expect(mirrored(symmetric.passes[K.FLOW_ROUNDS - 2], 0, middle[0]).mean).toBeGreaterThan(0.05)     // still on their way
    // Before the last snapshot the stream holds the cubes alone: a cube whose image is a place that no cube took
    // has no image to be seen yet. On the torus those are under 1 in 100.
    expect(symmetric.stats.added).toBeLessThan(0.01 * symmetric.stats.points)
    for (let pass = K.FLOW_ROUNDS; pass < symmetric.passes.length - 1; pass++) {
      expect(mirrored(symmetric.passes[pass], 0, middle[0]).p99, `round ${pass}`).toBeLessThan(1e-3)
    }
    expect(symmetric.stats.stopped).toBe('settled')
    // And the mesh is as good.
    expect(symmetric.stats.folded).toBe(0)
    expect(symmetric.stats.regular).toBeGreaterThan(plain.stats.regular - 0.02)
  })

  it.each([
    ['cube', cube, 0.99], ['capsule', capsule, 0.85], ['cylinder', cylinder, 0.8], ['plate', plate, 0.85], ['tube', tube, 0.9],
  ] as const)('on the %s the cubes are images of each other, and most of the quads are', async (_name, make, quads) => {
    const { session, middle } = await loaded(make)
    const source = prepareSource(make()), model = modelFacts(source)
    const plain = await run(session, { strokes: [] })
    const guides: Guides = { strokes: [], mirror: [middle[0], null, null] }
    const symmetric = await run(session, guides)
    const at = mirrored(symmetric.mesh, 0, middle[0], symmetric.stats.points)
    expect(at.mean).toBeLessThan(0.005)
    expect(at.p99).toBeLessThan(0.05)
    expect(at.quads).toBeGreaterThan(quads)
    // It is a result as any other: the count, quads only, the surface of the model, on the surface, at rest.
    const recorded = await recordRun(makeParams(), session.run(makeParams(), guides), source)
    expect(recorded.stats.points).toBe(expectedPoints(recorded.stats.candidates, 30))
    expect(quadsOnlyFaults(recorded)).toEqual([])
    expect(surfaceFaults(recorded, model)).toEqual([])
    expect(recorded.distMax).toBeLessThan(ON_SURFACE)
    expect(recorded.stats.stopped).toBe('settled')
    expect(recorded.stats.folded).toBe(0)
    expect(recorded.digest).toBe(digest(symmetric.mesh))                // the same every time
    expect(symmetric.stats.regular).toBeGreaterThan(plain.stats.regular - 0.02)
  })

  it('across two planes every cube has its three images', async () => {
    const { session, middle } = await loaded(torus)
    const symmetric = await run(session, { strokes: [], mirror: [middle[0], middle[1], null] })
    for (const a of [0, 1]) expect(mirrored(symmetric.mesh, a, middle[a], symmetric.stats.points).max, `axis ${a}`).toBeLessThan(1e-3)
    expect(symmetric.stats.folded).toBe(0)
    expect(symmetric.stats.quads).toBeGreaterThan(0)
    // The cube with its eight corners, across all three.
    const box = await loaded(cube)
    const all = await run(box.session, { strokes: [], mirror: box.middle })
    for (const a of [0, 1, 2]) {
      const at = mirrored(all.mesh, a, box.middle[a], all.stats.points)
      expect(at.p99, `axis ${a}`).toBeLessThan(0.05)
      expect(at.quads, `axis ${a}`).toBeGreaterThan(0.95)
    }
  })

  it('without a plane a run is the plain run, bit for bit', async () => {
    const { session } = await loaded(blobSmall)
    const plain = await run(session, { strokes: [] })
    for (const mirror of [undefined, [null, null, null], [NaN, null, null]] as (Mirror | undefined)[]) {
      expect(digest((await run(session, { strokes: [], mirror })).mesh)).toBe(digest(plain.mesh))
    }
    expect(mirrorPlanes(undefined)).toBeNull()
    expect(mirrorPlanes([null, null, null])).toBeNull()
    expect(Array.from(mirrorPlanes([null, 2, null])!)).toEqual([NaN, 2, NaN])
  })

  it('on a model that is not symmetric it mirrors as far as the model is, and the result is whole', async () => {
    const make = blobSmall, { session, middle } = await loaded(make)
    const source = prepareSource(make()), guides: Guides = { strokes: [], mirror: [middle[0], null, null] }
    const recorded = await recordRun(makeParams(), session.run(makeParams(), guides), source)
    expect(recorded.stats.points).toBe(expectedPoints(recorded.stats.candidates, 30))
    expect(quadsOnlyFaults(recorded)).toEqual([])
    expect(surfaceFaults(recorded, modelFacts(source))).toEqual([])
    expect(recorded.distMax).toBeLessThan(ON_SURFACE)
    expect(recorded.stats.folded).toBe(0)
    // No hole and no crowd: about as many vertices as cubes.
    expect(recorded.stats.added).toBeLessThan(0.05 * recorded.stats.points)
    expect(recorded.stats.dropped).toBeLessThan(0.02 * recorded.stats.points)
  })

  it('leaves held cubes where they are held, on either side', async () => {
    const { session, middle } = await loaded(cube)
    const vertices = session.vertices(makeParams())!
    // A vertex on the side that is not kept, away from the plane and from the edges of the cube.
    let v = -1
    for (let i = 0; i < vertices.modelVertices && v < 0; i++) {
      const [x, y, z] = vertices.positions.subarray(i * 3, i * 3 + 3)
      if (x < -0.3 && x > -0.7 && Math.abs(y) < 0.5 && z > 0.999) v = i
    }
    expect(v).toBeGreaterThanOrEqual(0)
    const at = Array.from(vertices.positions.subarray(v * 3, v * 3 + 3))
    const held: Stroke = { id: 'set-1', kind: 'density', points: at, radius: 0, amount: 1, single: true }
    const symmetric = await run(session, { strokes: [held], mirror: [middle[0], null, null] })
    let row = -1
    for (let i = 0; i < symmetric.stats.points; i++) {
      if (symmetric.mesh.points[i * 3] === at[0] && symmetric.mesh.points[i * 3 + 1] === at[1] && symmetric.mesh.points[i * 3 + 2] === at[2]) row = i
    }
    expect(row).toBeGreaterThanOrEqual(0)
    expect(symmetric.mesh.kinds[row]).toBe(KIND.HELD)
    expect(symmetric.stats.folded).toBe(0)
    expect(mirrored(symmetric.mesh, 0, middle[0], symmetric.stats.points).p99).toBeLessThan(0.6)   // the rest is still mirrored
    expect(mirrored(symmetric.mesh, 0, middle[0], symmetric.stats.points).mean).toBeLessThan(0.02)
  })
})

describe('the places of a symmetric cloud', () => {
  /** The plan of a model at 30% with a mirror across x through the middle of its box. */
  function planned(make: () => SourceInput, axes = [0]) {
    const source = prepareSource(make()), info = source.info
    const mirror: Mirror = [null, null, null]
    for (const a of axes) mirror[a] = (info.bboxMin[a] + info.bboxMax[a]) / 2
    const ctx = contextOf(source, makeParams(), { strokes: [], mirror })
    const cloud = new Cloud()
    seed(ctx, cloud)
    const planning = planPlaces(ctx, cloud)
    let step = planning.next()
    while (!step.done) step = planning.next()
    return { places: step.value.places, mirror, cloud }
  }

  it('are a place and its images: mirrored within a thousandth of a side, on the side that is not kept', () => {
    const { places, mirror } = planned(torus), plane = mirror[0] as number
    let images = 0, onPlane = 0, alone = 0
    for (let g = 0; g < places.count; g++) {
      if (places.kinds[g] !== KIND.FREE) continue
      const first = places.twinOf[g], x = places.positions[g * 3], size = places.sizes[g]
      if (first < 0) { alone++; continue }
      if (first === g) {
        if (places.onPlane[g]) { onPlane++; expect(Math.abs(x - plane)).toBeLessThan(1e-3 * size) }
        else expect(x - plane).toBeGreaterThanOrEqual(K.MIRROR_SNAP * size * 0.999)
        expect(places.flips[g]).toBe(0)
        continue
      }
      images++
      expect(places.flips[g]).toBe(1)
      expect(places.twinOf[first]).toBe(first)
      expect(places.onPlane[first]).toBe(0)
      const there = [2 * plane - places.positions[first * 3], places.positions[first * 3 + 1], places.positions[first * 3 + 2]]
      const off = Math.hypot(x - there[0], places.positions[g * 3 + 1] - there[1], places.positions[g * 3 + 2] - there[2])
      expect(off).toBeLessThan(1e-3 * size)
      expect(x).toBeLessThan(plane)
      expect(places.sizes[g]).toBe(places.sizes[first])
    }
    expect(images).toBeGreaterThan(0.4 * places.count)
    expect(onPlane).toBeGreaterThan(0)
    expect(alone).toBeLessThan(0.01 * places.count)
    // No two places lie on each other.
    for (let g = 0; g < places.count; g++) {
      for (let k = g + 1; k < Math.min(places.count, g + 40); k++) {
        const d = Math.hypot(places.positions[g * 3] - places.positions[k * 3], places.positions[g * 3 + 1] - places.positions[k * 3 + 1],
          places.positions[g * 3 + 2] - places.positions[k * 3 + 2])
        expect(d).toBeGreaterThan(0.3 * places.sizes[g])
      }
    }
  })

  it('tell the cloud which cubes go together', () => {
    const { cloud } = planned(torus)
    // planPlaces does not write the cloud: the plan itself does.
    expect(Array.from(cloud.mirrorRep.subarray(0, cloud.count)).every(x => x === 0)).toBe(true)
  })

  it('count the places of a closed line from where it crosses the plane, so that they are images too', () => {
    const { places, mirror } = planned(cylinder), plane = mirror[0] as number
    const lines: number[] = []
    for (let g = 0; g < places.count; g++) if (places.kinds[g] === KIND.LINE) lines.push(g)
    expect(lines.length).toBeGreaterThan(20)
    let worst = 0
    for (const g of lines) {
      const there = [2 * plane - places.positions[g * 3], places.positions[g * 3 + 1], places.positions[g * 3 + 2]]
      let least = Infinity
      for (const k of lines) {
        least = Math.min(least, Math.hypot(places.positions[k * 3] - there[0], places.positions[k * 3 + 1] - there[1],
          places.positions[k * 3 + 2] - there[2]))
      }
      worst = Math.max(worst, least / places.sizes[g])
    }
    expect(worst).toBeLessThan(0.02)
  })
})
