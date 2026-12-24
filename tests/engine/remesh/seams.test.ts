// Seams and flows (docs/DESIGN.md, section 2.15): a row of cubes lies on a seam and no quad across it; a flow turns the
// rows around it; both change what is around them alone.
import { describe, expect, it } from 'vitest'
import { modelFacts, quadsOnlyFaults, recordRun, surfaceFaults } from '../../../src/engine/invariants'
import { createSession } from '../../../src/engine/pipeline'
import { contextOf } from '../../../src/engine/remesh/context'
import { prepareSource } from '../../../src/engine/source'
import { torus } from '../../../src/engine/testmeshes'
import type { Mirror, Params, Snapshot, Stroke } from '../../../src/engine/types'

const AT: Params = { density: 10, fillGaps: true, gapLength: 4 }
const input = torus(), source = prepareSource(input), facts = modelFacts(source)
// The torus around its middle: how far its tube is from there, and how thick it is.
const box = [0, 1, 2].map(k => {
  let low = Infinity, high = -Infinity
  for (let i = k; i < source.positions.length; i += 3) { low = Math.min(low, source.positions[i]); high = Math.max(high, source.positions[i]) }
  return { middle: (low + high) / 2, half: (high - low) / 2 }
})
const flat = box.reduce((least, side, k) => (side.half < box[least].half ? k : least), 0), [u, v] = [0, 1, 2].filter(k => k !== flat)
const thick = box[flat].half, ring = box[u].half - thick

/** A place of the torus: `turn` around the hole and `up` around the tube, radians. */
function on(turn: number, up: number): number[] {
  const at = [0, 0, 0], out = ring + thick * Math.cos(up)
  at[u] = box[u].middle + out * Math.cos(turn)
  at[v] = box[v].middle + out * Math.sin(turn)
  at[flat] = box[flat].middle + thick * Math.sin(up)
  return at
}
const line = (kind: 'seam' | 'flow', places: number[][], more: Partial<Stroke> = {}): Stroke =>
  ({ id: kind, kind, points: places.flat(), radius: 10, amount: 1, ...more })
const around = (turn: number, n = 96): number[][] => Array.from({ length: n }, (_, k) => on(turn + 0.25 * Math.sin((2 * Math.PI * k) / n), (2 * Math.PI * k) / n))

/** The vertices on a line in their order, and how many of the steps between them have no edge of the mesh. */
function chain(mesh: Snapshot, places: number[][], closed: boolean): { on: number; gaps: number } {
  const edges = new Set<string>(), found: { v: number; at: number }[] = [], name = (a: number, b: number): string => `${Math.min(a, b)},${Math.max(a, b)}`
  for (let q = 0; q < mesh.quads.length; q++) edges.add(name(mesh.quads[q], mesh.quads[q % 4 === 3 ? q - 3 : q + 1]))
  for (let i = 0; i < mesh.points.length / 3; i++) {
    let best = 0.002 * source.diagonal, at = -1
    for (let k = 0; k < places.length - (closed ? 0 : 1); k++) {
      const a = places[k], b = places[(k + 1) % places.length], d = b.map((x, c) => x - a[c]), l = d.reduce((s, x) => s + x * x, 0)
      const t = Math.min(1, Math.max(0, d.reduce((s, x, c) => s + x * (mesh.points[i * 3 + c] - a[c]), 0) / l))
      const far = Math.hypot(...a.map((x, c) => x + t * d[c] - mesh.points[i * 3 + c]))
      if (far < best) { best = far; at = k + t }
    }
    if (at >= 0 && mesh.kinds[i] !== 0) found.push({ v: i, at })
  }
  found.sort((a, b) => a.at - b.at)
  let gaps = 0
  for (let k = 0; k < found.length - (closed ? 0 : 1); k++) if (!edges.has(name(found[k].v, found[(k + 1) % found.length].v))) gaps++
  return { on: found.length, gaps }
}

async function open() {
  const session = createSession()
  await session.loadSource(input)
  return async (strokes: Stroke[], options: { incremental?: boolean; mirror?: Mirror } = {}) => {
    const { mirror, ...how } = options
    const swept = await recordRun(AT, session.run(AT, { strokes, mirror }, undefined, how), source), { mesh, stats } = session.current()!
    return { mesh, stats, faults: [...quadsOnlyFaults(swept), ...surfaceFaults(swept, facts)] }
  }
}

describe('seams', () => {
  it('a ring around the tube is a closed row of edges, in a whole run and in an incremental one', async () => {
    const places = around(1), seam = line('seam', places, { closed: true })
    const whole = await (await open())([seam])
    expect(whole.faults).toEqual([])
    expect(chain(whole.mesh, places, true).on).toBeGreaterThan(10)
    expect(chain(whole.mesh, places, true).gaps).toBe(0)

    const run = await open()
    await run([])
    const after = await run([seam], { incremental: true })
    expect(after.faults).toEqual([])
    expect(after.stats.simulated).toBeLessThan(0.4 * after.stats.points)
    expect(chain(after.mesh, places, true).gaps).toBe(0)
    const undone = await run([], { incremental: true })
    expect(undone.faults).toEqual([])
  })

  it('an open seam and its image in a mirror are both rows of edges', async () => {
    const places = around(0.8).slice(8, 40), planes: Mirror = [box[0].middle, null, null], image = places.map(([x, y, z]) => [2 * box[0].middle - x, y, z])
    const { mesh, faults } = await (await open())([line('seam', places, { mirror: planes })])
    expect(faults).toEqual([])
    for (const side of [places, image]) {
      const { on: count, gaps } = chain(mesh, side, false)
      expect(count).toBeGreaterThan(4)
      expect(gaps).toBe(0)
    }
  })

  it('merging over a seam takes points from it, not the seam', async () => {
    const places = around(1), seam = line('seam', places, { closed: true }), run = await open()
    const before = await run([seam])
    const after = await run([seam, { id: 'm', kind: 'merge', points: on(1, 0.3), radius: 6, amount: 1 }])
    expect(after.faults).toEqual([])
    expect(after.stats.points).toBeLessThan(before.stats.points)
    expect(chain(after.mesh, places, true).on).toBeGreaterThan(6)
  })

  it('with a line on the model the directions are as they were wherever it does not reach', () => {
    const places = around(1).slice(0, 30), plain = contextOf(source, AT, { strokes: [] })
    for (const [stroke, percent] of [[line('seam', places), 8], [line('flow', places, { radius: 12 }), 12]] as const) {
      const ctx = contextOf(source, AT, { strokes: [stroke] }), reach = (percent / 100) * source.diagonal
      const { positions } = ctx.field
      let beyond = 0, other = 0, turned = 0
      for (let i = 0; i < ctx.cross.length; i += 3) {
        const far = Math.min(...places.map(p => Math.hypot(p[0] - positions[i], p[1] - positions[i + 1], p[2] - positions[i + 2])))
        const same = [0, 1, 2].every(k => ctx.cross[i + k] === plain.cross[i + k])
        if (far > reach * 1.05) { beyond++; if (!same) other++ } else if (!same) turned++
      }
      expect(beyond).toBeGreaterThan(1000)
      expect(turned).toBeGreaterThan(20)
      // Bit for bit, or the same cross to rounding: a direction that is told goes through the solver once more.
      expect(other / beyond).toBeLessThan(1)
      let worst = 0
      for (let i = 0; i < ctx.cross.length; i += 3) {
        const far = Math.min(...places.map(p => Math.hypot(p[0] - positions[i], p[1] - positions[i + 1], p[2] - positions[i + 2])))
        if (far <= reach * 1.05) continue
        const d = Math.abs([0, 1, 2].reduce((s, k) => s + ctx.cross[i + k] * plain.cross[i + k], 0))
        worst = Math.max(worst, Math.min(1 - d, d))
      }
      expect(worst).toBeLessThan(1e-4)
    }
  })
})
