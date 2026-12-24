// Values set on single vertices (docs/DESIGN.md, section 2.5): `single` strokes, from the list to a whole run.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { createSession } from '../../../src/engine/pipeline'
import { atCandidate } from '../../../src/engine/remesh/candidates'
import { contextOf } from '../../../src/engine/remesh/context'
import { K, KIND } from '../../../src/engine/remesh/contract'
import { paintStrokes, showPaint } from '../../../src/engine/remesh/paint'
import { buildPins, nearestVertex, vertexGrid } from '../../../src/engine/remesh/pins'
import { prepareSource } from '../../../src/engine/source'
import { cube, tube } from '../../../src/engine/testmeshes'
import type { Guides, PaintKind, Params, Session, Snapshot, Stats, Stroke, Vec3, VertexSet } from '../../../src/engine/types'

let made = 0
const single = (kind: PaintKind, points: number[], amount: number): Stroke =>
  ({ id: `set-${made++}`, kind, points, radius: 0, amount, single: true })
const brush = (kind: PaintKind, points: number[], amount = 1, radius = 4): Stroke =>
  ({ id: `stroke-${made++}`, kind, points, radius, amount })

interface Run { start: Snapshot; mesh: Snapshot; stats: Stats }
async function run(session: Session, params: Params, strokes: Stroke[]): Promise<Run> {
  let start: Snapshot | null = null, last: { mesh: Snapshot; stats: Stats } | null = null
  for await (const event of session.run(params, { strokes })) {
    if (event.kind !== 'snapshot') continue
    if (!start) start = { ...event.mesh, points: event.mesh.points.slice(), kinds: event.mesh.kinds.slice() }
    last = event
  }
  if (!start || !last) throw new Error('The run gave no snapshot.')
  return { start, mesh: last.mesh, stats: last.stats }
}

const place = (set: VertexSet, v: number): Vec3 => [set.positions[v * 3], set.positions[v * 3 + 1], set.positions[v * 3 + 2]]

/** The row of the cubes of a snapshot that lies exactly on a place; -1 for none. */
function rowAt(mesh: Snapshot, cubes: number, p: Vec3): number {
  for (let i = 0; i < cubes; i++) {
    if (mesh.points[i * 3] === p[0] && mesh.points[i * 3 + 1] === p[1] && mesh.points[i * 3 + 2] === p[2]) return i
  }
  return -1
}

/** The places the cloud starts on, as texts. */
const starts = ({ start, stats }: Run): Set<string> => {
  const set = new Set<string>()
  for (let i = 0; i < stats.points; i++) set.add(`${start.points[i * 3]},${start.points[i * 3 + 1]},${start.points[i * 3 + 2]}`)
  return set
}

describe('which vertex a set value belongs to', () => {
  const source = prepareSource(tube(16))
  const filled = contextOf(source, makeParams()), bare = contextOf(source, makeParams({ fillGaps: false }))
  const { candidates } = filled, grid = vertexGrid(candidates)
  const at = (v: number): number[] => Array.from(candidates.positions.subarray(v * 3, v * 3 + 3))
  const aFilled = candidates.modelVertices + Math.floor(candidates.filled / 2)

  it('is the vertex at its place, of the model or filled', () => {
    for (const v of [0, 17, candidates.modelVertices - 1, candidates.modelVertices, aFilled, candidates.count - 1]) {
      const [x, y, z] = at(v)
      expect(nearestVertex(candidates, grid, x, y, z)).toBe(v)
      expect(nearestVertex(candidates, grid, x, y, z, K.PIN_REACH)).toBe(v)
    }
  })

  it('is the nearest vertex within half a spacing, and none beyond that', () => {
    const v = aFilled, [x, y, z] = at(v), n = candidates.normals.subarray(v * 3, v * 3 + 3), l = candidates.spacing[v]
    const off = (by: number): number => nearestVertex(candidates, grid, x + n[0] * by, y + n[1] * by, z + n[2] * by, K.PIN_REACH)
    expect(off(0.3 * l)).toBe(v)
    expect(off(0.7 * l)).toBe(-1)
    // Without a limit it is the nearest however far, and a place that is none has no vertex.
    expect(nearestVertex(candidates, grid, x + n[0] * 50, y + n[1] * 50, z + n[2] * 50)).toBeGreaterThanOrEqual(0)
    expect(nearestVertex(candidates, grid, NaN, 0, 0)).toBe(-1)
  })

  it('agrees with a search through all vertices', () => {
    const P = candidates.positions
    for (let k = 0; k < 40; k++) {
      const p = [Math.sin(k * 1.7) * 0.6, Math.cos(k * 2.3) * 0.6, Math.sin(k * 0.9) * 3.2]
      let best = -1, least = Infinity
      for (let v = 0; v < candidates.count; v++) {
        const d = (P[v * 3] - p[0]) ** 2 + (P[v * 3 + 1] - p[1]) ** 2 + (P[v * 3 + 2] - p[2]) ** 2
        if (d < least) { least = d; best = v }
      }
      expect(nearestVertex(candidates, grid, p[0], p[1], p[2])).toBe(best)
    }
  })

  it('takes the last value set for a vertex, and a list without set values has none', () => {
    expect(buildPins(candidates, [brush('density', at(5))], grid)).toBeNull()
    const pins = buildPins(candidates, [
      single('density', at(5), 0.25), single('magnetism', at(5), -0.5), single('density', at(aFilled), 1),
      single('density', at(5), 0.75), single('direction', at(9), 1), single('density', at(11), NaN),
      single('magnetism', at(12), 9), single('density', [NaN, 0, 0], 1),
    ], grid)!
    expect(pins.density[5]).toBe(0.75)
    expect(pins.magnetism[5]).toBe(-0.5)
    expect(pins.density[aFilled]).toBe(1)
    expect(pins.magnetism[12]).toBe(1)
    expect(pins.direction[9]).toBe(1)
    expect(Number.isNaN(pins.density[11])).toBe(true)
    expect(pins.density.filter(x => x === x).length).toBe(2)
    expect(pins.magnetism.filter(x => x === x).length).toBe(2)
    expect(pins.direction.reduce((n, x) => n + x, 0)).toBe(1)
  })

  it('lets go of a value on a filled vertex when the gaps are not filled', () => {
    const edit = [single('density', at(aFilled), 1)]
    expect(buildPins(bare.candidates, edit, vertexGrid(bare.candidates))!.density.every(x => x !== x)).toBe(true)
    expect(contextOf(source, makeParams({ fillGaps: false }), { strokes: edit }).pins!.density.every(x => x !== x)).toBe(true)
    expect(contextOf(source, makeParams(), { strokes: edit }).pins!.density[aFilled]).toBe(1)
  })

  it('changes the share of that one vertex and of no other', () => {
    const edited = contextOf(source, makeParams(), { strokes: [single('density', at(aFilled), 1)] })
    let differ = 0
    for (let v = 0; v < candidates.count; v++) if (edited.sizing.share[v] !== filled.sizing.share[v]) differ++
    expect(differ).toBe(1)
    expect(edited.sizing.share[aFilled]).toBe(1)
    expect(edited.sizing.base[aFilled]).toBeLessThan(filled.sizing.base[aFilled])
    expect(filled.pins ?? null).toBeNull()
  })
})

describe('a set value and the paint on the surface', () => {
  const source = prepareSource(cube(12)), ctx = contextOf(source, makeParams())
  const { field, candidates } = ctx
  // A vertex in the middle of a face.
  let v = 0
  for (let c = 0; c < candidates.count; c++) {
    const p = candidates.positions.subarray(c * 3, c * 3 + 3)
    if (Math.abs(p[1] - 1) < 1e-9 && Math.abs(p[0]) < 0.3 && Math.abs(p[2]) < 0.3) { v = c; break }
  }
  const at = Array.from(candidates.positions.subarray(v * 3, v * 3 + 3))
  const own = candidates.fieldCorner[v * 3]

  it('leaves density and magnetism of the surface as they are', () => {
    const fields = paintStrokes(source, field, [single('density', at, 1), single('magnetism', at, -1)], null)
    expect(fields.density.every(x => x === 0) && fields.magnetism.every(x => x === 0)).toBe(true)
    expect(fields.strokes.length).toBe(2)
    expect(fields.strokes.every(stroke => stroke.single === true)).toBe(true)
    const over = [brush('density', at, 0.5), single('density', at, -1)]
    expect(paintStrokes(source, field, over, null).density[own]).toBe(0.5)
  })

  it('sets a direction on the vertex, as firmly as it says', () => {
    const toward = [at[0] + 0.1 * Math.cos(0.4), at[1], at[2] + 0.1 * Math.sin(0.4)]
    for (const firm of [1, 0.5]) {
      const shown = showPaint(field, paintStrokes(source, field, [single('direction', [...at, ...toward], firm)], null), 'direction')
      expect(shown.values[own]).toBeCloseTo(firm, 6)
      expect(shown.values.filter(x => x > 0).length).toBe(1)
      const d = shown.directions.subarray(own * 3, own * 3 + 3)
      const cos = Math.abs(d[0] * Math.cos(0.4) + d[2] * Math.sin(0.4)), degrees = (Math.acos(Math.min(1, cos)) * 180) / Math.PI
      expect(Math.min(degrees, 90 - degrees)).toBeLessThan(0.05)
    }
  })

  it('keeps the direction that is set whatever is painted over it, before or after', () => {
    const toward = [at[0] + 0.1, at[1], at[2]], across = [at[0] - 0.3, at[1], at[2] - 0.3, at[0] + 0.3, at[1], at[2] + 0.3]
    const set = single('direction', [...at, ...toward], 1)
    const alone = paintStrokes(source, field, [set], null).direction
    for (const list of [
      [brush('direction', across, 1, 8), set], [set, brush('direction', across, 1, 8)],
      [set, brush('direction', across, -1, 8)],
    ]) {
      const direction = paintStrokes(source, field, list, null).direction
      expect(direction[own * 2]).toBe(alone[own * 2])
      expect(direction[own * 2 + 1]).toBe(alone[own * 2 + 1])
    }
    // The stroke is still painted around it.
    const around = paintStrokes(source, field, [set, brush('direction', across, 1, 8)], null).direction
    expect(around.filter(x => x !== 0).length).toBeGreaterThan(20)
  })

  it('has no direction when it is set to none, also where one is painted', () => {
    const across = [at[0] - 0.3, at[1], at[2] - 0.3, at[0] + 0.3, at[1], at[2] + 0.3]
    for (const none of [single('direction', at, 0), single('direction', [...at, at[0] + 0.1, at[1], at[2]], 0), single('direction', at, 1)]) {
      const direction = paintStrokes(source, field, [brush('direction', across, 1, 8), none], null).direction
      expect(direction[own * 2]).toBe(0)
      expect(direction[own * 2 + 1]).toBe(0)
    }
  })

  it('gives the same fields when a list is replayed from an earlier one as from nothing', () => {
    const toward = [at[0] + 0.07, at[1], at[2] + 0.05], across = [at[0] - 0.3, at[1], at[2] - 0.2, at[0] + 0.3, at[1], at[2] + 0.2]
    const list = [
      brush('direction', across, 0.6, 6), single('direction', [...at, ...toward], 0.8), brush('density', at, 0.4),
      brush('direction', across.map((x, i) => (i % 3 === 0 ? -x : x)), 0.9, 7), single('density', at, 1),
      single('direction', [...at, at[0], at[1], at[2] + 0.1], 1), brush('direction', across, -0.5, 9),
    ]
    const whole = paintStrokes(source, field, list, null)
    for (let cut = 0; cut <= list.length; cut++) {
      const from = paintStrokes(source, field, list.slice(0, cut), null), kept = from.direction.slice()
      const replayed = paintStrokes(source, field, list, from)
      for (const key of ['density', 'magnetism', 'direction'] as const) {
        expect(replayed[key].every((x, i) => Object.is(x, whole[key][i]))).toBe(true)
      }
      expect(from.direction.every((x, i) => Object.is(x, kept[i]))).toBe(true)
    }
  })
})

describe('a session and single vertices', () => {
  it('gives the vertices that the cloud may start on, for the settings of the gaps', async () => {
    const session = createSession()
    expect(session.vertices(makeParams())).toBeNull()
    expect(session.paintAt(makeParams(), { strokes: [] }, [0, 0, 0])).toBeNull()
    const info = await session.loadSource(tube(16))
    const filled = session.vertices(makeParams())!, bare = session.vertices(makeParams({ fillGaps: false }))!
    for (const set of [filled, bare]) {
      const count = set.positions.length / 3
      expect(set.normals.length).toBe(count * 3)
      expect(set.spacing.length).toBe(count)
      expect(set.spacing.every(l => l > 0)).toBe(true)
      for (let v = 0; v < count; v++) {
        expect(Math.hypot(set.normals[v * 3], set.normals[v * 3 + 1], set.normals[v * 3 + 2])).toBeCloseTo(1, 4)
      }
    }
    expect(bare.positions.length / 3).toBe(bare.modelVertices)
    expect(bare.modelVertices).toBe(info.vertices)
    expect(filled.modelVertices).toBe(bare.modelVertices)
    expect(filled.positions.length / 3).toBeGreaterThan(filled.modelVertices * 1.5)
    // Density does not change them, and the same settings give the same arrays again.
    expect(session.vertices(makeParams({ density: 7 }))!.positions).toBe(session.vertices(makeParams())!.positions)
    // Every cube of a run starts on one of them, and the run counts as many.
    const result = await run(session, makeParams(), [])
    expect(result.stats.candidates).toBe(filled.positions.length / 3)
    const places = new Set<string>()
    for (let v = 0; v < filled.positions.length / 3; v++) places.add(place(filled, v).join(','))
    for (const start of starts(result)) expect(places.has(start)).toBe(true)
  })

  it('reads the values of a vertex as a run does', async () => {
    const session = createSession()
    await session.loadSource(cube(12))
    const params = makeParams(), set = session.vertices(params)!
    const ctx = contextOf(prepareSource(cube(12)), params)
    const v = 300, p = place(set, v), dab = brush('density', p, 0.6, 5), sticky = brush('magnetism', p, -0.4, 5)
    const guides: Guides = { strokes: [dab, sticky] }
    // The nearest vertex to a place beside it is this one.
    const beside: Vec3 = [p[0] + set.normals[v * 3] * 0.01, p[1] + set.normals[v * 3 + 1] * 0.01, p[2] + set.normals[v * 3 + 2] * 0.01]
    const read = session.paintAt(params, guides, beside)!
    expect(read.vertex).toBe(v)
    expect(read.density).toBeCloseTo(0.6, 6)
    expect(read.magnetism).toBeCloseTo(-0.4, 6)
    expect(read.firmness).toBe(0)
    expect(read.direction).toEqual([0, 0, 0])
    expect(read.set).toEqual({ density: false, magnetism: false, direction: false })
    // Further out it is what the surface has there.
    const painted = contextOf(prepareSource(cube(12)), params, guides)
    for (const other of [v + 1, v + 7, v + 40]) {
      const there = session.paintAt(params, guides, place(set, other))!
      expect(there.vertex).toBe(other)
      expect(there.density).toBe(atCandidate(painted.candidates, painted.paint.density, other))
    }
    expect(ctx.candidates.count).toBe(set.positions.length / 3)
    // A value that is set is read in place of the paint, and said to be set.
    const edited = session.paintAt(params, { strokes: [dab, single('density', p, -0.25), sticky] }, p)!
    expect(edited.density).toBe(-0.25)
    expect(edited.magnetism).toBeCloseTo(-0.4, 6)
    expect(edited.set).toEqual({ density: true, magnetism: false, direction: false })
    // A brush over it afterwards does not change it; its neighbour takes the brush.
    const over = { strokes: [single('density', p, 1), brush('density', p, -1, 15)] }
    expect(session.paintAt(params, over, p)!.density).toBe(1)
    let neighbour = -1, least = Infinity
    for (let c = 0; c < set.positions.length / 3; c++) {
      const d = Math.hypot(...place(set, c).map((x, i) => x - p[i]))
      if (c !== v && d < least) { least = d; neighbour = c }
    }
    expect(session.paintAt(params, over, place(set, neighbour))!.density).toBeLessThan(-0.5)
    // A direction that is set is read back as it was given.
    const n = set.normals.subarray(v * 3, v * 3 + 3), axis = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const along = axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2]
    const t = axis.map((x, i) => x - along * n[i]), toward = p.map((x, i) => x + 0.1 * t[i])
    const turned = session.paintAt(params, { strokes: [single('direction', [...p, ...toward], 0.7)] }, p)!
    expect(turned.firmness).toBeCloseTo(0.7, 6)
    expect(turned.set.direction).toBe(true)
    const length = Math.hypot(t[0], t[1], t[2])
    const cos = Math.abs(turned.direction[0] * t[0] + turned.direction[1] * t[1] + turned.direction[2] * t[2]) / length
    expect(Math.max(cos, Math.sqrt(Math.max(0, 1 - cos * cos)))).toBeGreaterThan(0.99999)
  })

  it('runs with them: a vertex set to full density has a point that stays, one set to none has no point', async () => {
    const session = createSession()
    await session.loadSource(cube(16))
    const params = makeParams(), set = session.vertices(params)!, count = set.positions.length / 3
    const plain = await run(session, params, [])
    // A vertex without a cube and one with a free cube, both away from the edges of the cube.
    let without = -1, withCube = -1
    for (let v = 0; v < count && (without < 0 || withCube < 0); v++) {
      const p = place(set, v)
      if (p.filter(x => Math.abs(Math.abs(x) - 1) < 1e-9).length !== 1 || p.some(x => Math.abs(x) > 0.7 && Math.abs(x) < 0.999)) continue
      const row = rowAt(plain.start, plain.stats.points, p)
      if (row < 0 && without < 0) without = v
      if (row >= 0 && withCube < 0 && plain.start.kinds[row] === KIND.FREE) withCube = v
    }
    expect(without).toBeGreaterThanOrEqual(0)
    expect(withCube).toBeGreaterThanOrEqual(0)
    const free = place(set, without), taken = place(set, withCube), before = starts(plain)

    // Full density: one cube more, on that vertex, held there to the end; every other cube starts where it did.
    const full = await run(session, params, [single('density', free, 1)])
    expect(full.stats.points).toBe(plain.stats.points + 1)
    const row = rowAt(full.start, full.stats.points, free)
    expect(row).toBeGreaterThanOrEqual(0)
    expect(full.start.kinds[row]).toBe(KIND.HELD)
    expect(rowAt(full.mesh, full.stats.points, free)).toBe(row)
    expect(full.stats.held).toBe(1)
    const after = starts(full)
    for (const start of before) expect(after.has(start)).toBe(true)
    expect(full.stats.quads).toBeGreaterThan(0)
    expect(full.mesh.quads.length).toBe(full.stats.quads * 4)

    // No density: one cube fewer, none on that vertex.
    const none = await run(session, params, [single('density', taken, -1)])
    expect(none.stats.points).toBe(plain.stats.points - 1)
    expect(rowAt(none.start, none.stats.points, taken)).toBe(-1)

    // Magnetism on a vertex with a cube: it is held and rests where it started. On one without a cube: nothing.
    const sticky = await run(session, params, [single('magnetism', taken, 1)])
    expect(sticky.stats.points).toBe(plain.stats.points)
    const held = rowAt(sticky.start, sticky.stats.points, taken)
    expect(sticky.start.kinds[held]).toBe(KIND.HELD)
    expect(rowAt(sticky.mesh, sticky.stats.points, taken)).toBe(held)
    expect(sticky.stats.held).toBe(1)
    const idle = await run(session, params, [single('magnetism', free, 1)])
    expect(idle.stats.held).toBe(0)
    expect(idle.mesh.points.every((x, i) => Object.is(x, plain.mesh.points[i]))).toBe(true)
    // Under half it does not hold.
    expect((await run(session, params, [single('magnetism', taken, 0.4)])).stats.held).toBe(0)

    // A value that is set is not changed by a brush laid over it later: the cube is still held on its vertex.
    const brushed = await run(session, params, [single('density', free, 1), brush('density', free, -1, 10)])
    const kept = rowAt(brushed.start, brushed.stats.points, free)
    expect(kept).toBeGreaterThanOrEqual(0)
    expect(brushed.start.kinds[kept]).toBe(KIND.HELD)
    expect(brushed.stats.points).toBeLessThan(plain.stats.points)

    // Taking the set values out of the list gives the run without them, bit for bit.
    const again = await run(session, params, [])
    expect(again.mesh.points.every((x, i) => Object.is(x, plain.mesh.points[i]))).toBe(true)
    expect(again.mesh.quads.every((x, i) => x === plain.mesh.quads[i])).toBe(true)
  }, 120_000)

  it('runs with a direction set on a held vertex: its cube has that direction', async () => {
    const session = createSession()
    await session.loadSource(cube(16))
    const params = makeParams(), set = session.vertices(params)!, count = set.positions.length / 3
    const plain = await run(session, params, [])
    let v = -1
    for (let c = 0; c < count && v < 0; c++) {
      const p = place(set, c)
      if (Math.abs(p[1] - 1) > 1e-9 || Math.abs(p[0]) > 0.4 || Math.abs(p[2]) > 0.4) continue
      if (rowAt(plain.start, plain.stats.points, p) >= 0) v = c
    }
    expect(v).toBeGreaterThanOrEqual(0)
    const p = place(set, v), angle = 0.5, toward = [p[0] + 0.1 * Math.cos(angle), p[1], p[2] + 0.1 * Math.sin(angle)]
    const off = (mesh: Snapshot, row: number): number => {
      const cos = Math.abs(mesh.axes[row * 3] * Math.cos(angle) + mesh.axes[row * 3 + 2] * Math.sin(angle))
      const degrees = (Math.acos(Math.min(1, cos)) * 180) / Math.PI
      return Math.min(degrees, 90 - degrees)
    }
    const plainRow = rowAt(plain.start, plain.stats.points, p)
    expect(off(plain.start, plainRow)).toBeGreaterThan(20)        // along the cube's edges: 28.6 degrees off
    const turned = await run(session, params, [single('direction', [...p, ...toward], 1), single('magnetism', p, 1)])
    const row = rowAt(turned.mesh, turned.stats.points, p)
    expect(row).toBeGreaterThanOrEqual(0)
    expect(off(turned.mesh, row)).toBeLessThan(1)
  }, 120_000)
})

describe('the cache of a session and set values', () => {
  it('tells a set value from a stroke with the same name', async () => {
    const session = createSession()
    await session.loadSource(cube(12))
    const params = makeParams(), set = session.vertices(params)!, p = place(set, 200)
    const painted: Stroke = { id: 'same', kind: 'density', points: p, radius: 4, amount: 1 }
    expect(session.paint('density', { strokes: [painted] })!.values.some(x => x > 0)).toBe(true)
    expect(session.paint('density', { strokes: [{ ...painted, single: true }] })!.values.every(x => x === 0)).toBe(true)
    expect(session.paint('density', { strokes: [painted] })!.values.some(x => x > 0)).toBe(true)
  })
})
