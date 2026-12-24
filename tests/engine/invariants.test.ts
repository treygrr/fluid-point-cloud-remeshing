// The checkers must see what is wrong: surfaceFacts on surfaces that are known, latticeShare on a lattice, and every
// item of checkSweep on a sweep that is sound and on one that breaks it.
import { describe, expect, it } from 'vitest'
import { emptySnapshot, makeParams, ZERO_STATS } from '../../src/engine/defaults'
import {
  checkSweep, digest, expectedPoints, facing, FOLDED, LATTICE, latticeLimit, latticeShare, modelFacts, ON_SURFACE,
  QUALITY, QUALITY_BARE, qualityFaults, qualityLimits, quadsOnlyFaults, recordRun, REST_PASSES, signedVolume, SPEED,
  surfaceFacts, surfaceFaults, timeRun, type InvariantResult, type MeshFacts, type ModelFacts, type SpeedRun,
  type SurfaceFacts, type Sweep, type SweepRun,
} from '../../src/engine/invariants'
import { buildWorkMesh } from '../../src/engine/remesh/table'
import { prepareSource } from '../../src/engine/source'
import { cube, torus } from '../../src/engine/testmeshes'
import type { Guides, RunEvent, Session, Snapshot, Stats } from '../../src/engine/types'
import { AWKWARD } from './remesh/awkward'

// ---- Surfaces made by hand -------------------------------------------------------------------------------------

// A cube of 8 vertices: vertex i has bit 0 for x, bit 1 for y, bit 2 for z. Faces counter-clockwise from outside.
const BOX_POINTS = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, (i >> 2) & 1]).flat()
const BOX_QUADS = [0, 2, 3, 1, 4, 5, 7, 6, 0, 1, 5, 4, 2, 6, 7, 3, 0, 4, 6, 2, 1, 3, 7, 5]
const triangles = (quads: number[]): number[] =>
  Array.from({ length: quads.length / 4 }, (_, f) => quads.slice(f * 4, f * 4 + 4)).flatMap(([a, b, c, d]) => [a, b, c, a, c, d])

/** A sheet of `across` by `up` quads; with `around`, its last column is joined to its first, turned over if `twist`. */
function sheet(across: number, up: number, around = false, twist = false): { quads: number[]; vertices: number } {
  const columns = around ? across : across + 1, quads: number[] = []
  const id = (i: number, j: number): number => (i < columns ? i * (up + 1) + j : twist ? up - j : j)
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < up; j++) quads.push(id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1))
  }
  return { quads, vertices: columns * (up + 1) }
}

describe('surfaceFacts', () => {
  const facts = (faces: number[], corners: number, vertices: number): SurfaceFacts => surfaceFacts(faces, corners, vertices)

  it('a closed box, as quads and as triangles', () => {
    expect(facts(BOX_QUADS, 4, 8)).toEqual({
      faces: 6, repeated: 0, edges: { one: 0, two: 12, more: 0 }, directedTwice: 0, vertices: 8, manyFans: 0, parts: 1,
      borderLoops: 0, euler: [2],
    })
    expect(facts(triangles(BOX_QUADS), 3, 8)).toMatchObject({
      faces: 12, edges: { one: 0, two: 18, more: 0 }, parts: 1, borderLoops: 0, euler: [2],
    })
  })

  it('open sheets: a disc, a ring, a torus', () => {
    const disc = sheet(3, 2)
    expect(facts(disc.quads, 4, disc.vertices)).toMatchObject({
      faces: 6, edges: { one: 10, two: 7, more: 0 }, vertices: 12, parts: 1, borderLoops: 1, euler: [1],
    })
    const ring = sheet(8, 2, true)
    expect(facts(ring.quads, 4, ring.vertices)).toMatchObject({ edges: { one: 16, two: 24, more: 0 }, borderLoops: 2, euler: [0] })
    // A torus: a ring whose two borders are joined as well.
    const tube = sheet(8, 5, true).quads.map(v => (v % 6 === 5 ? v - 5 : v))
    expect(facts(tube, 4, 48)).toMatchObject({ edges: { one: 0, two: 80, more: 0 }, parts: 1, borderLoops: 0, euler: [0], manyFans: 0 })
  })

  it('a box with a face missing, and one with a face turned over', () => {
    expect(facts(BOX_QUADS.slice(4), 4, 8)).toMatchObject({ edges: { one: 4, two: 8, more: 0 }, borderLoops: 1, euler: [1] })
    // The turned face runs along its four edges the way its neighbours do: it is joined to none of them.
    const turned = [...BOX_QUADS.slice(0, 4).reverse(), ...BOX_QUADS.slice(4)]
    expect(facts(turned, 4, 8)).toMatchObject({
      edges: { one: 0, two: 12, more: 0 }, directedTwice: 4, parts: 2, borderLoops: 2, euler: [1, 1], manyFans: 4,
    })
  })

  it('surfaces that only touch: in a vertex, and along an edge', () => {
    // A second box that uses vertex 7 of the first.
    const second = BOX_QUADS.map(v => (v === 0 ? 7 : v + 8))
    expect(facts([...BOX_QUADS, ...second], 4, 16)).toMatchObject({
      vertices: 15, manyFans: 1, parts: 2, borderLoops: 0, euler: [2, 2], edges: { one: 0, two: 24, more: 0 },
    })
    // A second box that uses the edge 6-7 of the first: four faces at that edge, so all four end there.
    const along = BOX_QUADS.map(v => (v === 0 ? 6 : v === 1 ? 7 : v + 8))
    expect(facts([...BOX_QUADS, ...along], 4, 16)).toMatchObject({
      vertices: 14, edges: { one: 0, two: 22, more: 1 }, manyFans: 2, parts: 2, borderLoops: 2, euler: [1, 1],
    })
  })

  it('a fin on a sheet: three faces at an edge', () => {
    const base = sheet(2, 1)                                   // vertices 0 to 5; the edge 2-3 is in the middle
    const fin = [2, 3, 7, 6]
    expect(facts([...base.quads, ...fin], 4, 8)).toMatchObject({
      edges: { one: 9, two: 0, more: 1 }, parts: 3, borderLoops: 3, euler: [1, 1, 1],
    })
  })

  it('a strip with a half twist has one side: it is cut where its faces cannot agree', () => {
    const strip = sheet(8, 1, true, true)
    expect(facts(strip.quads, 4, strip.vertices)).toMatchObject({
      faces: 8, edges: { one: 16, two: 8, more: 0 }, directedTwice: 1, parts: 1, borderLoops: 1, euler: [1],
    })
  })

  it('a face that uses a vertex twice is counted and left out', () => {
    expect(facts([...BOX_QUADS, 0, 1, 1, 2], 4, 8)).toMatchObject({ faces: 6, repeated: 1, edges: { one: 0, two: 12, more: 0 }, euler: [2] })
  })

  it.each(Object.keys(AWKWARD))('%s: the parts and Euler numbers of the corner table that the engine cuts', name => {
    const source = prepareSource(AWKWARD[name]()), found = surfaceFacts(source.indices, 3, source.vertexCount)
    const work = buildWorkMesh(source.positions, source.indices, 0, 0)
    let borders = 0
    for (let c = 0; c < work.triangles * 3; c++) if (work.op[c] < 0) borders++
    const edges = (work.triangles * 3 + borders) / 2
    expect(found.euler.reduce((sum, x) => sum + x, 0)).toBe(work.vertices - edges + work.triangles)
    expect(found.edges.one + found.edges.two + found.edges.more).toBe(source.edges.count)
    expect(found.manyFans > 0 || found.edges.more > 0 || found.directedTwice > 0).toBe(work.vertices > source.vertexCount)
  })

  it('samples: a cube is a sphere, a torus is a torus', () => {
    const box = prepareSource(cube(4)), ring = prepareSource(torus(12))
    expect(modelFacts(box)).toMatchObject({ surface: { parts: 1, borderLoops: 0, euler: [2], manyFans: 0 } })
    expect(modelFacts(ring).surface).toMatchObject({ parts: 1, borderLoops: 0, euler: [0] })
    expect(modelFacts(box).volume).toBeCloseTo(8, 5)
  })
})

describe('signedVolume and facing', () => {
  it('the volume of a box, whichever way its quads are cut, and negative inside out', () => {
    expect(signedVolume(BOX_POINTS, BOX_QUADS, 4)).toBeCloseTo(1, 12)
    expect(signedVolume(BOX_POINTS, triangles(BOX_QUADS), 3)).toBeCloseTo(1, 12)
    expect(signedVolume(BOX_POINTS.map(x => x * 2 + 5000), BOX_QUADS, 4)).toBeCloseTo(8, 6)
    const inside = Array.from({ length: 6 }, (_, f) => BOX_QUADS.slice(f * 4, f * 4 + 4).reverse()).flat()
    expect(signedVolume(BOX_POINTS, inside, 4)).toBeCloseTo(-1, 12)
  })

  it('counts the quads that are turned against the model', () => {
    const source = prepareSource(cube(4))                      // the cube from -1 to 1
    const points = new Float32Array(BOX_POINTS.map(x => x * 2 - 1))
    expect(facing({ points, quads: new Uint32Array(BOX_QUADS) }, source)).toEqual({ against: 0, least: 1 })
    const turned = new Uint32Array([...BOX_QUADS.slice(0, 4).reverse(), ...BOX_QUADS.slice(4)])
    expect(facing({ points, quads: turned }, source)).toEqual({ against: 1, least: -1 })
  })
})

describe('latticeShare', () => {
  /** A square lattice of n by n rows with side h on the plane z = 0: the rows on its rim are held, the others free. */
  function lattice(n: number, h: number): Snapshot {
    const mesh = emptySnapshot(new Float32Array(n * n * 3))
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const row = i * n + j
        mesh.points.set([i * h, j * h, 0], row * 3)
        mesh.normals.set([0, 0, 1], row * 3)
        mesh.axes.set([1, 0, 0], row * 3)
        mesh.sizes[row] = h
        mesh.kinds[row] = i === 0 || j === 0 || i === n - 1 || j === n - 1 ? 3 : 0
      }
    }
    return mesh
  }

  it('is 1 on a square lattice, at any size, and for axes turned by a quarter', () => {
    expect(latticeShare(lattice(6, 1), 0.15)).toBe(1)
    expect(latticeShare(lattice(6, 1024), 0.15)).toBe(1)
    const turned = lattice(6, 0.01)
    for (let row = 0; row < 36; row++) turned.axes.set([0, 1, 0], row * 3)
    expect(latticeShare(turned, 0.15)).toBe(1)
    expect(latticeShare(emptySnapshot(), 0.35)).toBe(1)
  })

  it('counts a cube out when one of its four neighbours is off its place by more than the tolerance', () => {
    const mesh = lattice(6, 2)
    mesh.points[(2 * 6 + 2) * 3] += 0.2 * 2                    // one free row, a fifth of a side along x
    // It has no neighbour where a lattice wants them, and its four neighbours miss it: 5 of the 16 free rows.
    expect(latticeShare(mesh, 0.15)).toBeCloseTo(11 / 16, 12)
    expect(latticeShare(mesh, 0.35)).toBe(1)
  })

  it('does not count a row on the other side of the model', () => {
    const mesh = lattice(6, 1)
    mesh.normals.set([0, 0, -1], (2 * 6 + 2) * 3)
    // The four around it miss it. The row itself finds none on its side.
    expect(latticeShare(mesh, 0.15)).toBeCloseTo(11 / 16, 12)
  })
})

// ---- checkSweep ------------------------------------------------------------------------------------------------

const SOURCE = { name: 'blob', triangles: 81920, vertices: 40962, prepareMs: 300 }
const SPHERE: SurfaceFacts = {
  faces: 100, repeated: 0, edges: { one: 0, two: 200, more: 0 }, directedTwice: 0, vertices: 102, manyFans: 0, parts: 1,
  borderLoops: 0, euler: [2],
}
const MODEL: ModelFacts = { surface: { ...SPHERE, faces: 81920 }, volume: 4 }
const MESH: MeshFacts = { corners: 400, surface: SPHERE, volume: 3.9, facing: { against: 0, least: 0.9 } }

function run(
  density: number, change: Partial<SweepRun> = {}, stats: Partial<Stats> = {}, mesh: Partial<MeshFacts> | null = {},
): SweepRun {
  const points = expectedPoints(SOURCE.vertices, density)
  return {
    params: makeParams({ density }),
    stats: {
      ...ZERO_STATS, points, candidates: SOURCE.vertices, distMax: 1e-6, passes: 1, ms: 5, stopped: 'settled',
      vertices: points, quads: 100, regular: 0.95, sineMean: 0.95, weak: 0.02, onVertex: density >= 100 ? 1 : 0, ...stats,
    },
    events: [{ pass: 0, final: false, rows: points, quads: 0 }, { pass: 1, final: true, rows: points, quads: 100 }],
    digest: 'aaaa0000',
    distMax: stats.distMax ?? 1e-6,
    moved: density >= 100 ? 0 : points,
    mesh: mesh && { ...MESH, ...mesh },
    lattice: mesh && 0.9,
    ...change,
  }
}
const sweepOf = (runs: SweepRun[], change: Partial<Sweep> = {}): Sweep =>
  ({ source: SOURCE, runs, broken: [], model: MODEL, ...change })
function result(sweep: Sweep, id: InvariantResult['id']): InvariantResult {
  return checkSweep(sweep).find(r => r.id === id)!
}
const status = (sweep: Sweep, id: InvariantResult['id']): string => result(sweep, id).status

describe('checkSweep', () => {
  it('passes a sound sweep, and says what it could not judge', () => {
    const results = checkSweep(sweepOf([run(10), run(30), run(100)]))
    expect(results.map(r => [r.id, r.status])).toEqual([
      ['1', 'pass'], ['2', 'pass'], ['4', 'pass'], ['5', 'pass'], ['6', 'skipped'], ['8', 'pass'], ['9', 'pass'],
      ['10', 'pass'], ['11', 'pass'], ['12', 'pass'], ['13', 'pass'], ['14', 'pass'], ['20', 'skipped'],
    ])
    for (const r of results) expect(r.detail).not.toBe('')
  })

  it('1: a run that threw, or did not end with its one final snapshot', () => {
    const events = (...finals: boolean[]): Partial<SweepRun> =>
      ({ events: finals.map((final, pass) => ({ pass, final, rows: 12289, quads: 0 })) })
    expect(result(sweepOf([run(30)], { broken: [{ density: 60, message: 'boom' }] }), '1'))
      .toMatchObject({ status: 'fail', detail: expect.stringContaining('at 60% it threw: boom') })
    expect(status(sweepOf([run(30, events(true, true))]), '1')).toBe('fail')
    expect(status(sweepOf([run(30, events(true, false))]), '1')).toBe('fail')
    expect(status(sweepOf([run(30, events(false))]), '1')).toBe('fail')
    expect(status(sweepOf([run(30)], { broken: undefined }), '1')).toBe('skipped')
  })

  it('2: passes that are skipped, out of order, or not the ones the stats count', () => {
    const events = (...passes: number[]): Partial<SweepRun> =>
      ({ events: passes.map((pass, i) => ({ pass, final: i === passes.length - 1, rows: 12289, quads: 0 })) })
    expect(status(sweepOf([run(30, events(1, 2), { passes: 2 })]), '2')).toBe('fail')
    expect(status(sweepOf([run(30, events(0, 2), { passes: 2 })]), '2')).toBe('fail')
    expect(status(sweepOf([run(30, events(0, 1, 0), { passes: 0 })]), '2')).toBe('fail')
    expect(status(sweepOf([run(30, events(0, 1), { passes: 5 })]), '2')).toBe('fail')
    expect(status(sweepOf([run(30, events(0, 1, 2, 3), { passes: 3 })]), '2')).toBe('pass')
    // A cancelled run gives the pass it was at a second time, as its final snapshot.
    expect(status(sweepOf([run(30, events(0, 0), { passes: 0, stopped: 'cancelled' })]), '2')).toBe('pass')
  })

  it('2: a snapshot before the final one that is not the cubes alone, or a last one that lacks some', () => {
    const events = (...rows: [number, number][]): Partial<SweepRun> =>
      ({ events: rows.map(([n, quads], pass) => ({ pass, final: pass === rows.length - 1, rows: n, quads })) })
    expect(status(sweepOf([run(30, events([12289, 0], [12400, 12398]))]), '2')).toBe('pass')
    expect(result(sweepOf([run(30, events([12290, 0], [12400, 12398]))]), '2'))
      .toMatchObject({ status: 'fail', detail: expect.stringContaining('12289 cubes') })
    expect(result(sweepOf([run(30, events([12289, 4], [12400, 12398]))]), '2'))
      .toMatchObject({ status: 'fail', detail: expect.stringContaining('has quads') })
    expect(status(sweepOf([run(30, events([12289, 0], [12288, 12000]))]), '2')).toBe('fail')
  })

  it('4: a point too many or too few, but not in a run that was cancelled', () => {
    expect(result(sweepOf([run(10), run(30, {}, { points: 12288 })]), '4'))
      .toMatchObject({ status: 'fail', detail: 'at 30% there are 12288 points, not 12289' })
    expect(status(sweepOf([run(10), run(30, {}, { points: 5, stopped: 'cancelled' })]), '4')).toBe('pass')
    expect(status(sweepOf([run(30, {}, { stopped: 'cancelled' })]), '4')).toBe('skipped')
  })

  it('4: counts in the candidates, which are the vertices of the model unless long gaps are filled', () => {
    // The tube: 9,728 vertices, and 50,432 candidates with its long gaps filled.
    const filled = { points: expectedPoints(50432, 30), candidates: 50432, filled: 40704 }
    expect(status(sweepOf([run(30, {}, filled)]), '4')).toBe('pass')
    expect(status(sweepOf([run(30, {}, { ...filled, points: expectedPoints(SOURCE.vertices, 30) })]), '4')).toBe('fail')
    const bare = makeParams({ density: 30, fillGaps: false })
    expect(status(sweepOf([run(30, { params: bare })]), '4')).toBe('pass')
    expect(result(sweepOf([run(30, { params: bare }, filled)]), '4'))
      .toMatchObject({ status: 'fail', detail: expect.stringContaining('50432 candidates, the model has 40962 vertices') })
  })

  it('5: a point off the surface, in any snapshot of the run', () => {
    expect(status(sweepOf([run(30, {}, { distMax: ON_SURFACE })]), '5')).toBe('pass')
    expect(status(sweepOf([run(30, {}, { distMax: ON_SURFACE * 1.01 })]), '5')).toBe('fail')
    expect(status(sweepOf([run(30, {}, { distMax: NaN })]), '5')).toBe('fail')
    // The last snapshot is on the surface, one before it was not.
    expect(status(sweepOf([run(30, { distMax: ON_SURFACE * 2 }, { distMax: 0 })]), '5')).toBe('fail')
  })

  it('6: a second run that differs from the first', () => {
    expect(status(sweepOf([run(10), run(30, { repeatDigest: 'aaaa0000' })]), '6')).toBe('pass')
    expect(status(sweepOf([run(10), run(30, { repeatDigest: 'bbbb1111' })]), '6')).toBe('fail')
  })

  it('8: a slow start, on the blob only', () => {
    expect(status(sweepOf([run(30)], { source: { ...SOURCE, prepareMs: SPEED.prepareMs + 1 } }), '8')).toBe('fail')
    expect(status(sweepOf([run(30)], { source: { ...SOURCE, name: 'cube', prepareMs: 9999 } }), '8')).toBe('skipped')
    expect(status(sweepOf([run(30)], { source: { ...SOURCE, triangles: 5120, prepareMs: 9999 } }), '8')).toBe('skipped')
  })

  const timed = (density: number, ms: number, stretch = 100, paintWait: number | null = null): SpeedRun =>
    ({ density, stats: { ...ZERO_STATS, ms }, stretch, stretchAfter: 'Settling', paintWait })

  it('8: a whole run that takes too long, or keeps its caller waiting at 100%', () => {
    const speed = (...runs: SpeedRun[]): Sweep => sweepOf([run(30)], { speed: runs })
    expect(result(speed(timed(30, 5999), timed(60, 99999, 9999), timed(100, 29999, 250)), '8')).toMatchObject({
      status: 'pass', detail: expect.stringContaining('a whole run at 30% in 5999 ms (limit 6000 ms)'),
    })
    expect(status(speed(timed(30, 6000)), '8')).toBe('fail')
    expect(status(speed(timed(100, 30000)), '8')).toBe('fail')
    expect(result(speed(timed(100, 500, 251)), '8')).toMatchObject({
      status: 'fail', detail: expect.stringContaining("the event after 'Settling' took 251 ms to come (limit 250 ms)"),
    })
    // Only at 100% is the wait judged; and without a timed run the item says that none was.
    expect(status(speed(timed(30, 500, 9999)), '8')).toBe('pass')
    expect(result(sweepOf([run(30)]), '8').detail).toContain('no whole run was timed')
    expect(status(sweepOf([run(30)], { source: { ...SOURCE, name: 'cube' }, speed: [timed(30, 99999)] }), '8')).toBe('skipped')
  })

  it('9: no quads, a row count that is no multiple of four, a quad with a row twice, a part that was split', () => {
    const fails = (bad: SweepRun, what: string): void => {
      expect(quadsOnlyFaults(bad).join('; ')).toContain(what)
      expect(result(sweepOf([run(10), bad]), '9')).toMatchObject({ status: 'fail', detail: expect.stringContaining(what) })
    }
    expect(quadsOnlyFaults(run(30))).toEqual([])
    fails(run(30, {}, {}, null), 'there are no quads')
    fails(run(30, {}, {}, { corners: 401 }), 'not four per quad')
    fails(run(30, {}, {}, { surface: { ...SPHERE, faces: 99, repeated: 1 } }), '1 quads use a row twice')
    fails(run(30, {}, { splitParts: 2 }), '2 parts had their faces split')
    // A cancelled run has no quads and is not asked for any.
    expect(status(sweepOf([run(10), run(30, {}, { stopped: 'cancelled' }, null)]), '9')).toBe('pass')
    expect(status(sweepOf([run(30, {}, { stopped: 'cancelled' }, null)]), '9')).toBe('skipped')
  })

  it('10: a mesh that is not the surface of the model', () => {
    const fails = (mesh: Partial<MeshFacts>, what: string, model = MODEL): void => {
      expect(surfaceFaults(run(30, {}, {}, mesh), model).join('; ')).toContain(what)
      expect(status(sweepOf([run(10), run(30, {}, {}, mesh)], { model }), '10')).toBe('fail')
    }
    expect(surfaceFaults(run(30), MODEL)).toEqual([])
    fails({ surface: { ...SPHERE, edges: { one: 0, two: 198, more: 1 } } }, '1 edges lie in more than two quads')
    fails({ surface: { ...SPHERE, directedTwice: 2 } }, '2 sides run along an edge the same way')
    fails({ surface: { ...SPHERE, manyFans: 1 } }, '1 vertices have more than one fan')
    fails({ surface: { ...SPHERE, edges: { one: 4, two: 196, more: 0 }, borderLoops: 1, euler: [1] } }, 'the model has no border')
    fails({ surface: { ...SPHERE, parts: 2, euler: [2, 2] } }, '2 parts, the model has 1')
    fails({ surface: { ...SPHERE, euler: [0] } }, 'Euler numbers 0, the model has 2')
    fails({ volume: -3.9 }, 'turned inside out')
    fails({ facing: { against: 2, least: -1 } }, '2 of 100 quads face against the model')
    // One quad in a hundred may: it lies across an edge.
    expect(surfaceFaults(run(30, {}, {}, { facing: { against: 1, least: 0 } }), MODEL)).toEqual([])
    // A model with a border: the mesh must have its loops, and the volume says nothing.
    const open: ModelFacts = { surface: { ...SPHERE, edges: { one: 8, two: 190, more: 0 }, borderLoops: 2, euler: [0] }, volume: 0 }
    expect(surfaceFaults(run(30, {}, {}, { surface: open.surface, volume: -1 }), open)).toEqual([])
    fails({}, '0 border loops, the model has 2', open)
    expect(status(sweepOf([run(30)], { model: undefined }), '10')).toBe('skipped')
  })

  it('11: a folded quad, anywhere but on the spikes', () => {
    expect(result(sweepOf([run(10), run(30, {}, { folded: 1 })]), '11'))
      .toMatchObject({ status: 'fail', detail: 'at 30% 1 of 100 quads are folded' })
    const spikes = { ...SOURCE, name: FOLDED.name }
    expect(status(sweepOf([run(30, {}, { folded: 5, quads: 1000 })], { source: spikes }), '11')).toBe('pass')
    expect(status(sweepOf([run(30, {}, { folded: 6, quads: 1000 })], { source: spikes }), '11')).toBe('fail')
  })

  it('12: a mesh that is worse than its sample may be at 30%, and the blob at 10% and 60%', () => {
    const blob = QUALITY.blob, at30 = (stats: Partial<Stats>): Sweep => sweepOf([run(10), run(30, {}, stats)])
    expect(result(sweepOf([run(10), run(30), run(60), run(100)]), '12')).toMatchObject({
      status: 'pass', detail: expect.stringContaining('at 30% 95.0% of the inner vertices have four edges'),
    })
    expect(status(at30({ regular: blob.regular, sineMean: blob.sineMean, weak: blob.weak, vertices: 2000, added: 30 }), '12')).toBe('pass')
    expect(result(at30({ regular: blob.regular - 0.001 }), '12'))
      .toMatchObject({ status: 'fail', detail: expect.stringContaining('at 30% 87.9% of the inner vertices have four edges (at least 88.0%)') })
    expect(status(at30({ sineMean: blob.sineMean - 0.001 }), '12')).toBe('fail')
    expect(status(at30({ weak: blob.weak + 0.001 }), '12')).toBe('fail')
    expect(result(at30({ vertices: 2000, added: 31 }), '12'))
      .toMatchObject({ status: 'fail', detail: expect.stringContaining('1.6% of the vertices are added ones (at most 1.5%)') })
    // The blob at 10% and at 60%: the share of regular vertices alone.
    expect(status(sweepOf([run(10, {}, { regular: 0.82, sineMean: 0, weak: 1 }), run(60, {}, { regular: 0.9 })]), '12')).toBe('pass')
    expect(status(sweepOf([run(10, {}, { regular: 0.819 })]), '12')).toBe('fail')
    expect(status(sweepOf([run(60, {}, { regular: 0.899 })]), '12')).toBe('fail')
    // Other densities are not judged, nor a model that is no sample at its default size.
    expect(status(sweepOf([run(1, {}, { regular: 0 }), run(100, {}, { regular: 0 })]), '12')).toBe('skipped')
    expect(status(sweepOf([run(30, {}, { regular: 0 })], { source: { ...SOURCE, name: 'cube' } }), '12')).toBe('skipped')
    // Every sample has limits of its own: what the small blob may be, the blob may not.
    const small = { ...SOURCE, triangles: QUALITY.blobSmall.triangles }, rough = { regular: 0.76, sineMean: 0.87, weak: 0.08 }
    expect(status(sweepOf([run(30, {}, rough)], { source: small }), '12')).toBe('pass')
    expect(status(sweepOf([run(30, {}, rough)]), '12')).toBe('fail')
    expect(qualityLimits({ name: 'cylinder', triangles: QUALITY.cylinder.triangles }, makeParams())).toBe(QUALITY.cylinder)
    expect(qualityLimits({ name: 'cylinder', triangles: QUALITY.cylinder.triangles }, makeParams({ density: 60 }))).toBeNull()
    // The tube with nothing filled is judged by its added vertices alone.
    const tube = { ...SOURCE, name: 'tube', triangles: QUALITY.tube.triangles }, bare = makeParams({ fillGaps: false })
    expect(qualityLimits(tube, bare)).toBe(QUALITY_BARE)
    expect(qualityFaults(tube, run(30, { params: bare }, { regular: 0.1, sineMean: 0.1, weak: 0.9, vertices: 1000, added: 50 }))).toEqual([])
    expect(qualityFaults(tube, run(30, { params: bare }, { vertices: 1000, added: 51 }))).toHaveLength(1)
    expect(qualityFaults(tube, run(30, {}, { regular: 0.1, sineMean: 0.1, weak: 0.9, vertices: 1000, added: 50 }))).toHaveLength(4)
  })

  it('13: a run that did not come to rest, took too many rounds, or left too few cubes in a square lattice', () => {
    expect(result(sweepOf([run(10), run(30, {}, { passes: REST_PASSES })]), '13')).toMatchObject({
      status: 'pass', detail: expect.stringContaining('at 30% 90.0% of the free cubes stand in a square lattice (at least 85%)'),
    })
    expect(status(sweepOf([run(30, {}, { stopped: 'maxPasses' })]), '13')).toBe('fail')
    expect(status(sweepOf([run(10, {}, { passes: REST_PASSES + 1 })]), '13')).toBe('fail')
    expect(status(sweepOf([run(30, { lattice: LATTICE.least.blob })]), '13')).toBe('pass')
    expect(status(sweepOf([run(30, { lattice: LATTICE.least.blob - 0.001 })]), '13')).toBe('fail')
    // The lattice is asked for at 30% only, and of the samples that the design names.
    expect(status(sweepOf([run(60, { lattice: 0.1 })]), '13')).toBe('pass')
    expect(status(sweepOf([run(30, { lattice: 0.1 })], { source: { ...SOURCE, triangles: 5120 } }), '13')).toBe('pass')
    expect(latticeLimit({ name: 'cube', triangles: QUALITY.cube.triangles }, makeParams())).toBe(0.98)
    expect(latticeLimit({ name: 'torus', triangles: QUALITY.torus.triangles }, makeParams())).toBe(0.78)
    expect(latticeLimit({ name: 'capsule', triangles: QUALITY.capsule.triangles }, makeParams())).toBe(0)
    expect(status(sweepOf([run(30, { params: { ...makeParams(), density: 30 } }, { stopped: 'cancelled' })]), '13')).toBe('skipped')
  })

  it('20: a request for paint that waits too long during the run at 100%', () => {
    const asked = (wait: number | null, density = 100): Sweep => sweepOf([run(100)], { speed: [timed(density, 500, 100, wait)] })
    expect(result(asked(SPEED.paintMs), '20')).toMatchObject({ status: 'pass', detail: expect.stringContaining('within 250 ms') })
    expect(result(asked(SPEED.paintMs + 1), '20')).toMatchObject({ status: 'fail', detail: expect.stringContaining('waited 251 ms') })
    expect(status(asked(null), '20')).toBe('skipped')
    expect(status(asked(9999, 30), '20')).toBe('skipped')
    expect(status(sweepOf([run(100)]), '20')).toBe('skipped')
  })

  it('14: at 100% a cube off its vertex, a second pass, or more than 1% of added vertices', () => {
    const full = (change: Partial<SweepRun> = {}, stats: Partial<Stats> = {}): Sweep => sweepOf([run(30), run(100, change, stats)])
    expect(status(full(), '14')).toBe('pass')
    expect(result(full({ moved: 3 }), '14')).toMatchObject({ status: 'fail', detail: expect.stringContaining('3 cubes are off their vertex') })
    expect(status(full({}, { onVertex: 0.999 }), '14')).toBe('fail')
    expect(status(full({}, { travelMax: 0.1 }), '14')).toBe('fail')
    expect(status(full({}, { passes: 2 }), '14')).toBe('fail')
    expect(status(full({}, { vertices: 41372, added: 410 }), '14')).toBe('pass')
    expect(status(full({}, { vertices: 41382, added: 420 }), '14')).toBe('fail')
    expect(status(sweepOf([run(30), run(60)]), '14')).toBe('skipped')
  })
})

describe('what a sweep keeps of a run', () => {
  const mesh = (x: number): Snapshot => emptySnapshot(new Float32Array([x, 0, 0]), new Float32Array([0, 0, 1]))

  it('expectedPoints is the share of the candidates, between one and all', () => {
    expect(expectedPoints(40962, 30)).toBe(12289)
    expect(expectedPoints(100, 0.1)).toBe(1)
    expect(expectedPoints(100, 400)).toBe(100)
  })

  it('digest tells snapshots apart, down to a bit, in every one of the six arrays', () => {
    expect(digest(mesh(1))).toBe(digest(mesh(1)))
    expect(digest(mesh(1))).toMatch(/^[0-9a-f]{8}$/)
    expect(digest(mesh(1))).not.toBe(digest(mesh(Math.fround(1 + 2 ** -23))))
    expect(digest(mesh(0))).not.toBe(digest(mesh(-0)))
    expect(digest({ ...emptySnapshot(), points: new Float32Array(3), normals: new Float32Array(0) }))
      .not.toBe(digest({ ...emptySnapshot(), points: new Float32Array(0), normals: new Float32Array(3) }))
    const changes: ((m: Snapshot) => void)[] = [
      m => { m.points[1] = 1e-20 }, m => { m.normals[0] = 1e-20 }, m => { m.sizes[0] = 1e-20 }, m => { m.axes[2] = 1e-20 },
      m => { m.kinds[0] = 4 }, m => { m.quads = new Uint32Array([0, 0, 0, 0]) },
    ]
    const seen = new Set([digest(mesh(1))])
    for (const change of changes) {
      const changed = mesh(1)
      change(changed)
      seen.add(digest(changed))
    }
    expect(seen.size).toBe(7)
  })

  it('recordRun follows a run to its end', async () => {
    const stats = (passes: number, distMax: number): Stats =>
      ({ ...ZERO_STATS, points: 1, distMax, passes, ms: 1, stopped: 'settled' })
    async function* events(): AsyncGenerator<RunEvent> {
      yield { kind: 'progress', stage: 'x', fraction: 0 }
      yield { kind: 'snapshot', pass: 0, final: false, mesh: mesh(1), stats: stats(0, 0) }
      yield { kind: 'snapshot', pass: 1, final: false, mesh: mesh(2), stats: stats(1, 0.5) }
      yield { kind: 'snapshot', pass: 2, final: true, mesh: mesh(2), stats: stats(2, 0.25) }
    }
    const params = makeParams()
    expect(await recordRun(params, events())).toEqual({
      params, stats: stats(2, 0.25), digest: digest(mesh(2)), distMax: 0.5, moved: 1, mesh: null, lattice: null,
      events: [
        { pass: 0, final: false, rows: 1, quads: 0 }, { pass: 1, final: false, rows: 1, quads: 0 },
        { pass: 2, final: true, rows: 1, quads: 0 },
      ],
    })
    await expect(recordRun(params, (async function* (): AsyncGenerator<RunEvent> {})())).rejects.toThrow('without a snapshot')
  })

  it('timeRun times a run as its caller waits for it, and a request for paint after every event', async () => {
    const busy = (ms: number): void => { for (const until = performance.now() + ms; performance.now() < until;); }
    // The engine is busy for 30 ms before its last event, and an answer about paint takes 150 ms. The limits leave
    // 100 ms for a machine that does other things as well.
    const ENGINE = 30, ANSWER = 150, SLACK = 100
    const asked: number[] = []
    const session = {
      async *run(): AsyncGenerator<RunEvent> {
        yield { kind: 'progress', stage: 'Quick', fraction: 0 }
        yield { kind: 'snapshot', pass: 0, final: false, mesh: mesh(1), stats: { ...ZERO_STATS, ms: 1 } }
        yield { kind: 'progress', stage: 'Slow', fraction: 0.5 }
        busy(ENGINE)
        yield { kind: 'snapshot', pass: 1, final: true, mesh: mesh(2), stats: { ...ZERO_STATS, ms: 7, passes: 1 } }
      },
      paint(_kind: unknown, guides: Guides) {
        asked.push(guides.strokes.at(-1)!.points.length / 3)
        busy(ANSWER)
        return null
      },
    } as unknown as Session
    const plain = await timeRun(session, makeParams({ density: 60 }), { strokes: [] })
    expect(plain).toMatchObject({ density: 60, stats: { ms: 7, passes: 1 }, stretchAfter: 'Slow', paintWait: null })
    expect(plain.stretch).toBeGreaterThanOrEqual(ENGINE)
    expect(plain.stretch).toBeLessThan(ENGINE + SLACK)
    expect(asked).toEqual([])
    // The wait of a request is the wait for the event after which it is heard, and the time its answer takes. The
    // stroke in hand grows by a point from one request to the next, and starts again when it is whole.
    const stroke = { id: 's', kind: 'density' as const, points: [0, 0, 0, 1, 0, 0, 2, 0, 0], radius: 4, amount: 1 }
    const painting = await timeRun(session, makeParams(), { strokes: [] }, { strokes: [stroke] })
    expect(asked).toEqual([1, 2, 3, 1])
    expect(painting.paintWait).toBeGreaterThanOrEqual(ENGINE + ANSWER)
    expect(painting.paintWait).toBeLessThan(ENGINE + ANSWER + SLACK)
    // What the caller does between two events is not the engine's wait: the answers are no part of it.
    expect(painting.stretch).toBeGreaterThanOrEqual(ENGINE)
    expect(painting.stretch).toBeLessThan(ENGINE + SLACK)
    await expect(timeRun({ ...session, async *run() {} } as unknown as Session, makeParams(), { strokes: [] })).rejects.toThrow('without a snapshot')
  })

  it('recordRun keeps the facts of the quads, and how they face the model when it is given', async () => {
    const source = prepareSource(cube(4))
    const box = emptySnapshot(new Float32Array(BOX_POINTS.map(x => x * 2 - 1)))
    box.quads = new Uint32Array(BOX_QUADS)
    async function* events(): AsyncGenerator<RunEvent> {
      yield { kind: 'snapshot', pass: 0, final: false, mesh: emptySnapshot(box.points.slice()), stats: ZERO_STATS }
      yield { kind: 'snapshot', pass: 1, final: true, mesh: box, stats: { ...ZERO_STATS, passes: 1 } }
    }
    const bare = await recordRun(makeParams(), events()), judged = await recordRun(makeParams(), events(), source)
    expect(bare).toMatchObject({ moved: 0, mesh: { corners: 24, surface: surfaceFacts(BOX_QUADS, 4, 8), facing: null } })
    expect(bare.mesh!.volume).toBeCloseTo(8, 6)
    expect(judged.mesh!.facing).toEqual({ against: 0, least: 1 })
    expect(surfaceFaults(judged, modelFacts(source))).toEqual([])
    expect(quadsOnlyFaults(judged)).toEqual([])
  })
})
