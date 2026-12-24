// How good the mesh is, and that the cloud comes to rest: docs/DESIGN.md, section 5, items 12 and 13, on whole runs of
// the nine samples at their default sizes. The limits are written out here as the design has them; the judges of
// invariants.ts, which the bench prints, must say the same.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../src/engine/defaults'
import {
  checkSweep, LATTICE, latticeLimit, latticeShare, QUALITY, QUALITY_BARE, qualityFaults, qualityLimits, REST_PASSES,
  type SweepRun,
} from '../../src/engine/invariants'
import { MAX_PASSES } from '../../src/engine/pipeline'
import { K, KIND } from '../../src/engine/remesh/contract'
import { blobSmall, SAMPLE_NAMES, TEST_MESHES } from '../../src/engine/testmeshes'
import type { Params, SourceInfo } from '../../src/engine/types'
import { open, recorded, type SnapshotEvent } from './runs'

// At 30%: the least share of inner vertices with four edges, the least mean of the smallest sine of a quad's corners,
// the most quads with a smallest sine under a half, the most vertices that are no cubes. Beside each what is measured.
const LIMITS: Record<string, [regular: number, sineMean: number, weak: number, added: number]> = {
  blob: [0.88, 0.92, 0.04, 0.015],              // 0.914, 0.936, 3.0%, 0.05%
  cube: [0.97, 0.99, 0.01, 0.025],              // 0.996, 1.000, 0, 0.89%
  cubeTurned: [0.93, 0.97, 0.02, 0.025],        // 0.996, 1.000, 0, 0.89%
  capsule: [0.91, 0.95, 0.03, 0.015],           // 0.943, 0.957, 1.9%, 0
  // 2.96% of its vertices are added ones: its rows must fit between the two rims, a whole row more or less. The
  // design reasoned 2.5%.
  cylinder: [0.88, 0.93, 0.04, 0.035],          // 0.933, 0.954, 2.6%, 2.96%
  torus: [0.84, 0.89, 0.06, 0.025],             // 0.940, 0.948, 1.6%, 1.92%
  plate: [0.88, 0.93, 0.04, 0.025],             // 0.979, 0.989, 0.2%, 0
  spikes: [0.60, 0.75, 0.20, 0.05],             // 0.811, 0.867, 6.8%, 0.86%
  tube: [0.85, 0.90, 0.05, 0.025],              // 0.992, 0.994, 0.2%, 2.40%
  blobSmall: [0.75, 0.86, 0.09, 0.015],         // 0.835, 0.877, 6.9%, 0
}
/** The tube with nothing filled: 4.30% of its vertices are added ones, where the design reasoned 2.5%. The rows must
 *  fit between the borders of the stretch that has no vertices. */
const BARE_TUBE_ADDED = 0.05
/** Item 13: the least share of the free cubes at 30% that stand in a square lattice, within 35% of a side. */
const IN_LATTICE: Record<string, number> = { blob: 0.85, cube: 0.98, torus: 0.78 }   // measured: 0.896, 1.000, 0.954

interface Judged { info: SourceInfo; run: SweepRun; last: SnapshotEvent }
const made = new Map<string, Promise<Judged[]>>()
/** The runs of a sample, each once: at 30%, and where the items ask for more, those after it on the same session. */
function runsOf(name: string): Promise<Judged[]> {
  if (!made.has(name)) {
    made.set(name, (async () => {
      const opened = await open(name === 'blobSmall' ? blobSmall() : TEST_MESHES[name as keyof typeof TEST_MESHES]())
      const more: Partial<Params>[] = name === 'blob' ? [{ density: 10 }, { density: 60 }] : name === 'tube' ? [{ fillGaps: false }] : []
      const all: Judged[] = []
      for (const partial of [{}, ...more]) {
        const { run, seen } = await recorded(opened, partial)
        all.push({ info: opened.info, run, last: seen.at(-1)! })
      }
      opened.session.dispose()
      return all
    })())
  }
  return made.get(name)!
}
const NAMES = [...SAMPLE_NAMES, 'blobSmall']
const added = ({ stats }: SweepRun): number => stats.added / stats.vertices

describe('12: quality at 30%', () => {
  it.each(NAMES)('%s: vertices with four edges, corners near a right angle, few weak quads, few added vertices', async name => {
    const [{ info, run }] = await runsOf(name), [regular, sineMean, weak, addedMost] = LIMITS[name]
    expect(run.params).toEqual(makeParams())
    expect(run.stats.regular).toBeGreaterThanOrEqual(regular)
    expect(run.stats.sineMean).toBeGreaterThanOrEqual(sineMean)
    expect(run.stats.weak).toBeLessThanOrEqual(weak)
    expect(added(run)).toBeLessThanOrEqual(addedMost)
    // The bench judges by the same limits.
    expect(qualityLimits(info, run.params)).toEqual({ triangles: info.triangles, regular, sineMean, weak, added: addedMost })
    expect(qualityFaults(info, run)).toEqual([])
  })

  // Measured: 0.880 at 10%, 0.932 at 60%.
  it('the blob at 10% and at 60%: 82% and 90% of the inner vertices have four edges', async () => {
    const [, sparse, dense] = await runsOf('blob')
    expect([sparse.run.params.density, dense.run.params.density]).toEqual([10, 60])
    expect(sparse.run.stats.regular).toBeGreaterThanOrEqual(0.82)
    expect(dense.run.stats.regular).toBeGreaterThanOrEqual(0.90)
    for (const { info, run } of [sparse, dense]) expect(qualityFaults(info, run)).toEqual([])
  })

  // Measured: 131 of 3,049 vertices.
  it('the tube with nothing filled: 5% of the vertices at most are added ones', async () => {
    const [, { info, run }] = await runsOf('tube')
    expect(run.params.fillGaps).toBe(false)
    expect(run.stats.added).toBeGreaterThan(0)
    expect(added(run)).toBeLessThanOrEqual(BARE_TUBE_ADDED)
    expect(qualityLimits(info, run.params)).toBe(QUALITY_BARE)
    expect(QUALITY_BARE.added).toBe(BARE_TUBE_ADDED)
    expect(qualityFaults(info, run)).toEqual([])
  })

  it('the judge of the bench passes every one of these runs, and fails one that is worse than its limits', async () => {
    for (const name of NAMES) {
      const all = await runsOf(name), { info } = all[0], runs = all.map(({ run }) => run)
      expect(checkSweep({ source: info, runs }).find(r => r.id === '12')).toMatchObject({ status: 'pass' })
      const worse = { ...runs[0], stats: { ...runs[0].stats, regular: LIMITS[name][0] - 0.001 } }
      expect(checkSweep({ source: info, runs: [worse] }).find(r => r.id === '12')).toMatchObject({ status: 'fail' })
    }
    expect(Object.keys(QUALITY).sort()).toEqual([...NAMES].sort())
  })
})

describe('13: the cloud comes to rest', () => {
  // Measured: 19 rounds (the cube) to 51 (the blob at 10% and at 60%). The run would be cut off after 72.
  it.each(NAMES)('%s: every run ends at rest, within 8 + 56 rounds', async name => {
    for (const { info, run, last } of await runsOf(name)) {
      expect(run.stats.stopped).toBe('settled')
      expect(run.stats.passes).toBeLessThanOrEqual(8 + 56)
      expect(run.stats.passes).toBeGreaterThan(8)
      // At rest: in the last round no cube moved further than half a hundredth of its side (measured: 0.41 to 0.50).
      expect(run.stats.restMove).toBeLessThanOrEqual(100 * K.REST)
      expect(K.REST).toBe(0.005)
      expect(run.events.at(-1)!.pass).toBe(run.stats.passes)
      expect(last.stats.passes).toBe(run.stats.passes)
      expect(checkSweep({ source: info, runs: [run] }).find(r => r.id === '13')).toMatchObject({ status: 'pass' })
    }
    expect([REST_PASSES, MAX_PASSES]).toEqual([64, 72])
  })

  it.each(Object.keys(IN_LATTICE))('%s at 30%: the free cubes stand in a square lattice, within 35% of a side', async name => {
    const [{ info, run, last }] = await runsOf(name), share = latticeShare(last.mesh, 0.35)
    expect(share).toBeGreaterThanOrEqual(IN_LATTICE[name])
    // Most of the cubes are free ones, so the share speaks of the cloud.
    const free = last.mesh.kinds.subarray(0, last.stats.points).filter(kind => kind === KIND.FREE).length
    expect(free).toBeGreaterThan(0.8 * last.stats.points)
    // The bench judges the same share by the same limit.
    expect(run.lattice).toBe(share)
    expect(LATTICE.within).toBe(0.35)
    expect(latticeLimit(info, run.params)).toBe(IN_LATTICE[name])
    const loose = { ...run, lattice: IN_LATTICE[name] - 0.001 }
    expect(checkSweep({ source: info, runs: [loose] }).find(r => r.id === '13')).toMatchObject({ status: 'fail' })
  })
})
