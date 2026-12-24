// One round of settling (docs/DESIGN.md, section 2.10), on clouds that are made here by hand: a square lattice of rows
// over a box, with cubes on its faces, its edges and its corners, knocked off their places or set a short way from
// their goals. The context is made by hand too: F of the model, and fields that are the same everywhere or follow a
// formula. So what is asserted does not hang on the steps that come before this one in a run.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import {
  Cloud, K, KIND, NO_ORIGIN, type Candidates, type FieldSurface, type Lines, type RunContext,
} from '../../../src/engine/remesh/contract'
import { contextOf } from '../../../src/engine/remesh/context'
import { plan } from '../../../src/engine/remesh/plan'
import { scramble, seed } from '../../../src/engine/remesh/seed'
import { latticeVotes, settle } from '../../../src/engine/remesh/settle'
import { prepareSource, type PreparedSource } from '../../../src/engine/source'
import { buildField } from '../../../src/engine/source/field'
import { blob, blobSmall, cube, cylinder, plate } from '../../../src/engine/testmeshes'

/** A number from 0 up to 1 that is the same every time, one per whole number. */
const draw = (k: number): number => scramble(k) / 4294967296

/** A part of the context that a round has no business with: reading it fails the test. */
const untouched = <T>(name: string): T =>
  new Proxy({}, { get() { throw new Error(`A round of settling read ctx.${name}.`) } }) as T

/** The context of a run on F in which a cube has the side `spacing` everywhere, the rows run along the world axes on
 *  a box, and the magnetism paint at a place is what `sticky` says (nothing is painted where it gives 0). */
function contextFor(
  source: PreparedSource, field: FieldSurface, spacing: number,
  sticky: (x: number, y: number, z: number) => number = () => 0,
): RunContext {
  const vertices = field.vertexCount, at = field.positions, basis = new Float64Array(6)
  const cross = new Float32Array(vertices * 3), magnetism = new Float32Array(vertices)
  for (let v = 0; v < vertices; v++) {
    field.basis(v, basis)
    cross.set(basis.subarray(0, 3), v * 3)
    magnetism[v] = sticky(at[v * 3], at[v * 3 + 1], at[v * 3 + 2])
  }
  return {
    source, params: makeParams(), guides: { strokes: [] },
    percentOfD: source.diagonal / 100, percentOfS: source.area / 100, targetCount: 0,
    field, cross,
    candidates: untouched<Candidates>('candidates'), rank: untouched<Uint32Array>('rank'),
    lines: untouched<Lines>('lines'),
    paint: {
      strokes: [], density: new Float32Array(vertices), magnetism, direction: new Float32Array(vertices * 2),
      merge: new Float32Array(vertices),
    },
    sizing: {
      share: new Float32Array(0), base: new Float32Array(0), spacing: new Float32Array(vertices).fill(spacing), fit: 0,
    },
  }
}

/** A row of a cloud that is made by hand. `sides` are the normals of its place; its own normal is their unit mean
 *  unless `normal` gives another. An added place is a row of the kind ADDED, or one that says so: the plan gives a
 *  place on a line or a corner that no cube took the kind of its place. */
interface Row {
  at: number[]
  sides: number[][]
  kind: number
  added?: boolean
  normal?: number[]
  axis?: number[]
  size?: number
  magnet?: number
  goal?: number[]
}

const unit = (v: number[]): number[] => {
  const l = Math.hypot(v[0], v[1], v[2])
  return v.map(x => x / l)
}
const mean = (normals: number[][]): number[] => unit([0, 1, 2].map(k => normals.reduce((sum, n) => sum + n[k], 0)))
/** A unit tangent to a normal: the world axis that it leans on least, put into its plane. */
function tangent(n: number[]): number[] {
  const lean = n.map(Math.abs), least = lean.indexOf(Math.min(...lean))
  return unit([0, 1, 2].map(k => (k === least ? 1 : 0) - n[least] * n[k]))
}

/** The cloud of the rows: the cubes in the order given, the added places behind them. */
function cloudOf(rows: Row[], size: number): Cloud {
  const isAdded = (row: Row): boolean => row.added ?? row.kind === KIND.ADDED
  const cubes = rows.filter(row => !isAdded(row)), added = rows.filter(isAdded)
  const cloud = new Cloud()
  cloud.resize(cubes.length)
  cloud.resizeAdded(added.length)
  ;[...cubes, ...added].forEach((row, i) => {
    const normal = row.normal ?? mean(row.sides)
    cloud.positions.set(row.at, i * 3)
    cloud.starts.set(row.at, i * 3)
    cloud.normals.set(normal, i * 3)
    cloud.axes.set(row.axis ?? tangent(normal), i * 3)
    cloud.goals.set(row.goal ?? [NaN, NaN, NaN], i * 3)
    cloud.origins[i] = i < cubes.length ? i : NO_ORIGIN
    cloud.sizes[i] = row.size ?? size
    cloud.kinds[i] = row.kind
    cloud.magnets[i] = row.magnet ?? 1
    row.sides.forEach((n, f) => cloud.sides.set(n, i * 9 + f * 3))
    cloud.sideCount[i] = row.sides.length
    cloud.lineEdge[i] = -1
    cloud.lineVertex[i] = -1
    cloud.triangles[i] = -1
  })
  return cloud
}

/** A square lattice over the box from -half to half, with `cells` rows of cells along each axis: a row of the cloud
 *  on every crossing that lies on the surface. Inside a face it is a free cube, on an edge a cube on a line with the
 *  normals of its two faces, on a corner a corner cube with three. `jitter` knocks the free cubes off their places, by
 *  up to that many sides along each axis of their face. */
function boxLattice(half: number[], cells: number[], side: number, jitter = 0): Row[] {
  const rows: Row[] = []
  let drawn = 0
  for (let i = 0; i <= cells[0]; i++) {
    for (let j = 0; j <= cells[1]; j++) {
      for (let k = 0; k <= cells[2]; k++) {
        const index = [i, j, k], sides: number[][] = []
        for (let a = 0; a < 3; a++) {
          if (index[a] === 0) sides.push([0, 1, 2].map(b => (b === a ? -1 : 0)))
          else if (index[a] === cells[a]) sides.push([0, 1, 2].map(b => (b === a ? 1 : 0)))
        }
        if (sides.length === 0) continue
        const at = index.map((x, a) => -half[a] + (x * 2 * half[a]) / cells[a])
        const kind = sides.length === 1 ? KIND.FREE : sides.length === 2 ? KIND.LINE : KIND.CORNER
        if (kind === KIND.FREE && jitter > 0) {
          for (let a = 0; a < 3; a++) if (sides[0][a] === 0) at[a] += jitter * side * (2 * draw(drawn++) - 1)
        }
        rows.push({ at: at.map(Math.fround), sides, kind })
      }
    }
  }
  return rows
}

/** Whether row j is on the side of the model that the free cube i is on, as 2.10 says it: one of its normals has a dot
 *  product above 0.3 with the normal of the cube. A free cube has one normal, any other row those of its place. */
function sameSide(cloud: Cloud, i: number, j: number): boolean {
  const { normals: n, sides, sideCount, kinds } = cloud, nx = n[i * 3], ny = n[i * 3 + 1], nz = n[i * 3 + 2]
  if (j < cloud.count && kinds[j] === KIND.FREE) return nx * n[j * 3] + ny * n[j * 3 + 1] + nz * n[j * 3 + 2] > 0.3
  for (let f = 0; f < sideCount[j]; f++) {
    const s = j * 9 + f * 3
    if (nx * sides[s] + ny * sides[s + 1] + nz * sides[s + 2] > 0.3) return true
  }
  return false
}

/** The share of the free cubes that have, on their side of the model, a row within `tolerance` sides of each of the
 *  four places next to them in a square lattice. */
function latticeShare(cloud: Cloud, tolerance: number, counts: (i: number) => boolean = () => true): number {
  const { positions: p, normals: n, axes, sizes, kinds } = cloud
  let free = 0, full = 0
  for (let i = 0; i < cloud.count; i++) {
    if (kinds[i] !== KIND.FREE || !counts(i)) continue
    free++
    const o = i * 3, nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    const found = [false, false, false, false]
    for (let j = 0; j < cloud.rows; j++) {
      if (j === i) continue
      const hh = (sizes[i] + sizes[j]) / 2
      const dx = p[j * 3] - p[o], dy = p[j * 3 + 1] - p[o + 1], dz = p[j * 3 + 2] - p[o + 2]
      if (Math.abs(dx) > 1.5 * hh || Math.abs(dy) > 1.5 * hh || Math.abs(dz) > 1.5 * hh) continue
      if (!sameSide(cloud, i, j)) continue
      for (let d = 0; d < 4; d++) {
        const s = d & 1 ? -hh : hh, ex = d < 2 ? ux : vx, ey = d < 2 ? uy : vy, ez = d < 2 ? uz : vz
        if (Math.hypot(dx - s * ex, dy - s * ey, dz - s * ez) < tolerance * hh) found[d] = true
      }
    }
    if (found.every(Boolean)) full++
  }
  return full / Math.max(1, free)
}

/** The votes of a lattice round as 2.10 writes them, by going through every pair of rows. */
function votesByHand(cloud: Cloud, sided = true): Float64Array {
  const { positions: p, normals: n, axes, sizes, kinds, magnets } = cloud, sums = new Float64Array(cloud.rows * 3)
  for (let i = 0; i < cloud.count; i++) {
    if (kinds[i] !== KIND.FREE) continue
    const o = i * 3, nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    for (let j = 0; j < cloud.rows; j++) {
      if (j === i || (sided && !sameSide(cloud, i, j))) continue
      const dx = p[j * 3] - p[o], dy = p[j * 3 + 1] - p[o + 1], dz = p[j * 3 + 2] - p[o + 2]
      const hh = (sizes[i] + sizes[j]) / 2, reach = K.REACH * hh, far = reach * reach
      const r2 = dx * dx + dy * dy + dz * dz
      if (r2 >= far) continue
      const a = (dx * ux + dy * uy + dz * uz) / hh, b = (dx * vx + dy * vy + dz * vz) / hh
      let ta = Math.round(a), tb = Math.round(b)
      if (ta === 0 && tb === 0) {
        if (Math.abs(a) >= Math.abs(b)) ta = a >= 0 ? 1 : -1
        else tb = b >= 0 ? 1 : -1
      }
      // An added place is as sticky as a cube where nothing is painted.
      const theirs = j < cloud.count ? magnets[j] : 1, w = (1 - r2 / far) ** 2, sigma = (2 * theirs) / (magnets[i] + theirs)
      sums[o] += w * sigma * (a - ta) * hh
      sums[o + 1] += w * sigma * (b - tb) * hh
      sums[o + 2] += w
    }
  }
  return sums
}

const COLUMNS: [keyof Cloud, number][] = [
  ['positions', 3], ['normals', 3], ['origins', 1], ['starts', 3], ['goals', 3], ['sizes', 1], ['axes', 3], ['kinds', 1],
  ['magnets', 1], ['sides', 9], ['sideCount', 1], ['lineEdge', 1], ['lineAt', 1], ['lineVertex', 1], ['triangles', 1],
]
/** Every number that the cloud holds of a row, column after column. */
function bitsOf(cloud: Cloud, row: number): number[] {
  const bits: number[] = []
  for (const [name, width] of COLUMNS) {
    bits.push(...(cloud[name] as Float32Array).subarray(row * width, (row + 1) * width))
  }
  return bits
}
/** The whole table, and what stands beside it. */
function bitsOfAll(cloud: Cloud): number[][] {
  const all = [[cloud.count, cloud.added, cloud.scale, cloud.round]]
  for (let i = 0; i < cloud.rows; i++) all.push(bitsOf(cloud, i))
  return all
}

/** The furthest that a cube moved from `before`, in model units and in sides of the cube as it is now. */
function furthestMove(cloud: Cloud, before: Float32Array): { length: number; sides: number } {
  const p = cloud.positions
  let length = 0, sides = 0
  for (let i = 0; i < cloud.count; i++) {
    const o = i * 3, dx = p[o] - before[o], dy = p[o + 1] - before[o + 1], dz = p[o + 2] - before[o + 2]
    const moved = Math.sqrt(dx * dx + dy * dy + dz * dz)
    length = Math.max(length, moved)
    sides = Math.max(sides, moved / cloud.sizes[i])
  }
  return { length, sides }
}

/** Runs lattice rounds until the cloud is at rest, `most` at the most, and says after how many it was: -1 if never.
 *  `each` is called after every round with the number of the round and what it returned. */
function rounds(ctx: RunContext, cloud: Cloud, most: number, each?: (round: number, moved: number) => void): number {
  for (let round = 1; round <= most; round++) {
    const moved = settle(ctx, cloud)
    each?.(round, moved)
    if (moved === 0) return round
  }
  return -1
}

// The two boxes. A cube's side on the plate is 0.0625, so the plate is 0.64 sides thick and has 32 cells across.
const PLATE = { half: [1, 1, 0.02], cells: [32, 32, 1], side: 0.0625 }
const CUBE = { half: [1, 1, 1], cells: [16, 16, 16], side: 0.125 }
const plateSource = prepareSource(plate()), plateField = buildField(plateSource)
const cubeSource = prepareSource(cube(32)), cubeField = buildField(cubeSource)

describe('the flow to the goals', () => {
  const h = CUBE.side, quarter = h / 4, HAIR = 1e-6
  /** Every place of the lattice on the cube with a cube a quarter of a side away from it: on a face in any direction,
   *  for a line along its edge or on one of its faces, for a corner on one of its edges. Some places hold a held
   *  cube, some are added places (on the faces and on the lines), and some have a free cube on them that was given
   *  no goal. */
  function away(): Row[] {
    const cross = (a: number[], b: number[]): number[] =>
      [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    return boxLattice(CUBE.half, CUBE.cells, h).map((place, i): Row => {
      const [n1, n2, n3] = place.sides, goal = place.at
      // A cube that goes starts with the side and the magnetism of the vertex it started on, not of where it goes.
      const from = (step: number[], normal?: number[]): Row => ({
        ...place, at: goal.map((x, k) => Math.fround(x + quarter * step[k])), normal, goal, size: 0.9 * h, magnet: 2,
      })
      // Some places inside the faces lie a hair off the surface, as a place can whose numbers were rounded.
      const lifted = goal.map((x, k) => Math.fround(x + HAIR * n1[k]))
      if (place.kind === KIND.CORNER) return from(n3.map(x => -x), n1)
      if (place.kind === KIND.LINE) {
        if (i % 5 === 0) return { ...place, added: true }
        return i % 2 ? from(cross(n1, n2)) : from(n2.map(x => -x), n1)
      }
      if (i % 37 === 0) return { ...place, kind: KIND.HELD, goal }
      if (i % 41 === 0) return { ...place, kind: KIND.ADDED }
      if (i % 43 === 0) return place
      const turn = 2 * Math.PI * draw(i), u = tangent(n1), v = cross(n1, u)
      const cube = from(u.map((x, k) => Math.cos(turn) * x + Math.sin(turn) * v[k]))
      return i % 3 ? cube : { ...cube, goal: lifted }
    })
  }

  it('puts every cube bit for bit on its goal in eight rounds, an equal part of the way in each', () => {
    // A cube has the side that the spacing gives times the scale of the plan: half a side, twice.
    const ctx = contextFor(cubeSource, cubeField, h / 2), cloud = cloudOf(away(), h)
    cloud.scale = 2
    const { count, added } = cloud, start = bitsOfAll(cloud)
    const goes = (i: number): boolean => i < count && cloud.kinds[i] !== KIND.HELD && !Number.isNaN(cloud.goals[i * 3])
    for (const kind of [KIND.FREE, KIND.LINE, KIND.CORNER, KIND.HELD, KIND.ADDED]) {
      expect(cloud.kinds.subarray(0, cloud.rows).includes(kind), `kind ${kind}`).toBe(true)
    }
    expect(cloud.kinds.subarray(count, cloud.rows).filter(k => k === KIND.LINE).length).toBeGreaterThan(20)
    let going = 0, resting = 0, lifted = 0

    for (let round = 1; round <= K.FLOW_ROUNDS; round++) {
      const moved = settle(ctx, cloud)
      expect(cloud.round).toBe(round)
      expect(moved).toBeCloseTo(quarter / K.FLOW_ROUNDS, 6)
      let off = 0
      for (let i = 0; i < count; i++) {
        if (!goes(i)) continue
        const [x, y, z] = cloud.positions.subarray(i * 3, i * 3 + 3), [gx, gy, gz] = cloud.goals.subarray(i * 3, i * 3 + 3)
        const left = (quarter * (K.FLOW_ROUNDS - round)) / K.FLOW_ROUNDS
        off = Math.max(off, Math.abs(Math.hypot(gx - x, gy - y, gz - z) - left))
      }
      expect(off, `round ${round}`).toBeLessThan(1e-6)
    }

    expect([cloud.count, cloud.added]).toEqual([count, added])
    for (let i = 0; i < cloud.rows; i++) {
      if (!goes(i)) {
        // A held cube, an added place and a cube without a goal are as they were.
        expect(bitsOf(cloud, i), `row ${i}`).toEqual(start[i + 1])
        resting++
        continue
      }
      going++
      const o = i * 3, place = [...cloud.sides.subarray(i * 9, i * 9 + cloud.sideCount[i] * 3)]
      const normal = [...cloud.normals.subarray(o, o + 3)], axis = cloud.axes.subarray(o, o + 3)
      expect([...cloud.positions.subarray(o, o + 3)], `row ${i}`).toEqual([...cloud.goals.subarray(o, o + 3)])
      if (cloud.positions.subarray(o, o + 3).some(x => Math.abs(x) > 1)) lifted++
      // The normal of the place: of a place with several, their unit mean.
      const faces = [0, 1, 2].slice(0, cloud.sideCount[i]).map(f => place.slice(f * 3, f * 3 + 3))
      if (cloud.kinds[i] === KIND.FREE) expect(normal).toEqual(faces[0])
      else mean(faces).forEach((x, k) => expect(normal[k]).toBeCloseTo(x, 6))
      expect(Math.hypot(axis[0], axis[1], axis[2])).toBeCloseTo(1, 5)
      expect(Math.abs(axis[0] * normal[0] + axis[1] * normal[1] + axis[2] * normal[2])).toBeLessThan(1e-5)
      // The triangle of F under it is one that it lies on.
      const t = cloud.triangles[i], face = cubeField.faceNormals.subarray(t * 3, t * 3 + 3)
      expect(t).toBeGreaterThanOrEqual(0)
      expect(faces.some(n => n[0] * face[0] + n[1] * face[1] + n[2] * face[2] > 0.99)).toBe(true)
      // Its side and its magnetism are those of where it is: nothing is painted there.
      expect(cloud.sizes[i]).toBe(h)
      expect(cloud.magnets[i]).toBe(1)
      // What the seed and the plan gave it stays.
      for (const name of ['origins', 'starts', 'goals', 'kinds', 'sides', 'sideCount', 'lineEdge', 'lineAt', 'lineVertex']) {
        const at = COLUMNS.slice(0, COLUMNS.findIndex(c => c[0] === name)).reduce((sum, c) => sum + c[1], 0)
        const width = COLUMNS.find(c => c[0] === name)![1]
        expect(bitsOf(cloud, i).slice(at, at + width), name).toEqual(start[i + 1].slice(at, at + width))
      }
    }
    expect(going).toBeGreaterThan(1000)
    expect(resting).toBeGreaterThan(50)
    expect(lifted).toBeGreaterThan(300)

    // Every place of the lattice now has its row exactly on it: nothing is left to do, and nothing changes any more.
    const arrived = bitsOfAll(cloud)
    for (let round = K.FLOW_ROUNDS + 1; round <= K.FLOW_ROUNDS + 3; round++) {
      expect(settle(ctx, cloud)).toBe(0)
      expect(bitsOfAll(cloud)).toEqual([[count, added, 2, round], ...arrived.slice(1)])
    }
  })

  it('keeps a free cube on the side of a thin wall that its normal is on', () => {
    const { side } = PLATE, ctx = contextFor(plateSource, plateField, side)
    // A cube that lies on the top of the plate but looks down, with its goal on the bottom: the top is nearer to
    // every point on its way, and it goes to the bottom at its first step.
    const cloud = cloudOf([{
      at: [0, 0, 0.02].map(Math.fround), sides: [[0, 0, -1]], axis: [1, 0, 0], kind: KIND.FREE,
      goal: [2 * side, 0, -0.02].map(Math.fround),
    }], side)
    for (let round = 1; round <= K.FLOW_ROUNDS; round++) {
      expect(settle(ctx, cloud)).toBeGreaterThan(0)
      expect(cloud.positions[2]).toBe(Math.fround(-0.02))
      expect([...cloud.normals.subarray(0, 3)]).toEqual([0, 0, -1])
      expect(cloud.positions[0] / side).toBeCloseTo((2 * round) / K.FLOW_ROUNDS, 5)
    }
    expect([...cloud.positions.subarray(0, 3)]).toEqual([...cloud.goals.subarray(0, 3)])
  })

  it('never ends a run while a cube could still move, and ends it at once when none can', () => {
    const ctx = contextFor(cubeSource, cubeField, h)
    // Free cubes and cubes on lines that were given no goal rest, but the run goes on to the lattice rounds.
    const idle = cloudOf(boxLattice(CUBE.half, CUBE.cells, h, 0.2), h), before = bitsOfAll(idle)
    for (let round = 1; round <= K.FLOW_ROUNDS; round++) {
      expect(settle(ctx, idle)).toBe(Number.MIN_VALUE)
      expect(bitsOfAll(idle).slice(1)).toEqual(before.slice(1))
    }
    expect(settle(ctx, idle)).toBeGreaterThan(0.01 * h)                  // the first lattice round

    // One cube on a line among held ones: the flow goes on, and the lattice rounds have nothing to move.
    const rows = boxLattice(CUBE.half, CUBE.cells, h)
      .map(row => ({ ...row, kind: row.kind === KIND.FREE ? KIND.HELD : row.kind }))
    const lines = cloudOf(rows, h)
    for (let round = 1; round <= K.FLOW_ROUNDS; round++) expect(settle(ctx, lines)).toBe(Number.MIN_VALUE)
    expect(settle(ctx, lines)).toBe(0)

    // Held cubes and added places only: at rest in the first round, which still counts.
    const held = cloudOf(rows.map(row => ({ ...row, kind: row.kind === KIND.HELD ? KIND.HELD : KIND.ADDED })), h)
    const still = bitsOfAll(held)
    expect(settle(ctx, held)).toBe(0)
    expect(held.round).toBe(1)
    expect(bitsOfAll(held).slice(1)).toEqual(still.slice(1))
  })
})

describe('the lattice rounds', () => {
  const boxes = [
    { name: 'plate', ...PLATE, source: plateSource, field: plateField },
    { name: 'cube', ...CUBE, source: cubeSource, field: cubeField },
  ]

  // Off by up to 0.25 sides every cube finds its place again. Off by up to 0.3 sides two cubes can start within 0.4
  // sides of each other, and a few places stay wrong for good: 1 to 2 in a hundred here, more or fewer by how the
  // cubes happen to lie.
  it.each(boxes.flatMap(box => [{ ...box, jitter: 0.25, least: 0.99 }, { ...box, jitter: 0.3, least: 0.97 }]))(
    '$name: a square lattice knocked off its places by up to $jitter sides is back after 20 rounds and comes to rest',
    ({ half, cells, side, source, field, jitter, least }) => {
      const ctx = contextFor(source, field, side), cloud = cloudOf(boxLattice(half, cells, side, jitter), side)
      cloud.round = K.FLOW_ROUNDS
      expect(latticeShare(cloud, 0.15)).toBeLessThan(0.05)
      const face = (i: number): number[] => [...cloud.sides.subarray(i * 9, i * 9 + 3)]
      let before = cloud.positions.slice(), after20 = 0
      const rest = rounds(ctx, cloud, 50, (round, moved) => {
        // What a round returns is the furthest that a cube really moved, and 0 when that is under K.REST of its side.
        const real = furthestMove(cloud, before)
        expect(moved, `round ${round}`).toBe(real.sides < K.REST ? 0 : real.length)
        expect(real.sides).toBeLessThanOrEqual(K.MOVE_CAP + 1e-6)
        before = cloud.positions.slice()
        if (round === 20) after20 = latticeShare(cloud, 0.15)
      })
      expect(rest).toBeGreaterThan(1)
      expect(rest).toBeLessThanOrEqual(50)
      expect(after20 || latticeShare(cloud, 0.15)).toBeGreaterThanOrEqual(least)
      expect(latticeShare(cloud, 0.15)).toBeGreaterThanOrEqual(least)
      expect(cloud.round).toBe(K.FLOW_ROUNDS + rest)
      // Every free cube is still on its own face, with the normal of the face and an axis in it.
      for (let i = 0; i < cloud.count; i++) {
        if (cloud.kinds[i] !== KIND.FREE) continue
        const n = face(i), a = n.findIndex(x => x !== 0), axis = cloud.axes.subarray(i * 3, i * 3 + 3)
        expect(cloud.positions[i * 3 + a]).toBe(Math.fround(n[a] * half[a]))
        expect([...cloud.normals.subarray(i * 3, i * 3 + 3)]).toEqual(n)
        expect(Math.hypot(axis[0], axis[1], axis[2])).toBeCloseTo(1, 5)
        expect(Math.abs(axis[a])).toBeLessThan(1e-5)
        expect(cloud.triangles[i]).toBeGreaterThanOrEqual(0)
        expect(cloud.sizes[i]).toBe(side)
      }
    },
  )

  it('leaves held cubes, cubes on lines and corners and added places as they are, and they hold the lattice', () => {
    const { half, cells, side } = CUBE, ctx = contextFor(cubeSource, cubeField, side)
    // The rows on the edges and corners are cubes in one cloud and added places in the other; in both, some places
    // inside the faces are held cubes and some are added places, each on its place.
    for (const edges of ['cubes', 'added']) {
      const exact = boxLattice(half, cells, side), rows = boxLattice(half, cells, side, 0.2).map((row, i): Row => {
        if (row.kind !== KIND.FREE) return { ...row, added: edges === 'added' }
        return i % 11 === 0 ? { ...exact[i], kind: KIND.HELD } : i % 13 === 0 ? { ...exact[i], kind: KIND.ADDED } : row
      })
      const cloud = cloudOf(rows, side), { count, added } = cloud
      cloud.round = K.FLOW_ROUNDS
      const start = bitsOfAll(cloud), fixed = (i: number): boolean => i >= count || cloud.kinds[i] !== KIND.FREE
      expect(rounds(ctx, cloud, 50)).toBeGreaterThan(1)
      expect([cloud.count, cloud.added]).toEqual([count, added])
      let kept = 0, moved = 0
      for (let i = 0; i < cloud.rows; i++) {
        if (fixed(i)) { expect(bitsOf(cloud, i), `${edges}: row ${i}`).toEqual(start[i + 1]); kept++ } else if (
          bitsOf(cloud, i).slice(0, 3).some((x, k) => x !== start[i + 1][k])) moved++
      }
      expect(kept).toBeGreaterThan(300)
      expect(moved).toBeGreaterThan(1000)
      // A free cube beside an edge has its four neighbours only if the row on the edge counts as one.
      expect(latticeShare(cloud, 0.15), edges).toBeGreaterThanOrEqual(0.99)
    }
  })

  it('a cube whose neighbours ask nothing of it keeps its bits', () => {
    const { half, cells, side } = PLATE, ctx = contextFor(plateSource, plateField, side)
    const cloud = cloudOf(boxLattice(half, cells, side), side)
    cloud.round = K.FLOW_ROUNDS
    // One cube off its place: it and the cubes around it move, the rest of the lattice is left alone.
    const one = cloud.kinds.indexOf(KIND.FREE, 700)
    cloud.positions[one * 3] += 0.2 * side
    const start = bitsOfAll(cloud)
    expect(settle(ctx, cloud)).toBeGreaterThan(0.05 * side)
    let changed = 0
    for (let i = 0; i < cloud.rows; i++) {
      const s = cloud.starts, o = i * 3, c = one * 3
      const far = Math.hypot(s[o] - s[c], s[o + 1] - s[c + 1], s[o + 2] - s[c + 2]) > 2 * side
      if (far) expect(bitsOf(cloud, i), `row ${i}`).toEqual(start[i + 1])
      else if (bitsOf(cloud, i).some((x, k) => !Object.is(x, start[i + 1][k]))) changed++
    }
    expect(changed).toBeGreaterThanOrEqual(5)
  })

  it('a cube never gets a vote from the other side of a thin wall, and stays on its own side', () => {
    const { half, cells, side } = PLATE, ctx = contextFor(plateSource, plateField, side)
    const rows = boxLattice(half, cells, side, 0.2), top = rows.filter(row => row.at[2] > 0)
    const both = cloudOf(rows, side), alone = cloudOf(top, side)
    const upper = rows.flatMap((row, i) => (row.at[2] > 0 ? [i] : []))
    expect(2 * half[2]).toBeLessThan(0.65 * side)                       // the other side is well within reach
    expect(upper.length * 2).toBe(rows.length)

    // The votes are those of the rows on the cube's own side, and not what they would be with the rows across.
    const votes = latticeVotes(both).slice(), sided = votesByHand(both), through = votesByHand(both, false)
    let off = 0, across = 0
    for (let k = 0; k < votes.length; k++) {
      off = Math.max(off, Math.abs(votes[k] - sided[k]))
      if (Math.abs(through[k] - sided[k]) > 1e-3 * side) across++
    }
    expect(off).toBeLessThan(1e-12)
    expect(across).toBeGreaterThan(rows.length)

    // So the upper side settles bit for bit as it does with nothing below it.
    both.round = alone.round = K.FLOW_ROUNDS
    for (let round = 0; round < 12; round++) {
      settle(ctx, both)
      settle(ctx, alone)
    }
    // (All but the row's number, which is what it has as its origin here.)
    upper.forEach((i, k) => expect(bitsOf(both, i), `row ${i}`).toEqual(bitsOf(alone, k).map((x, c) => (c === 6 ? i : x))))
    for (let i = 0; i < both.count; i++) {
      if (both.kinds[i] !== KIND.FREE) continue
      const up = rows[i].at[2] > 0 ? 1 : -1
      expect(both.positions[i * 3 + 2]).toBe(Math.fround(up * half[2]))
      expect(both.normals[i * 3 + 2]).toBe(up)
    }
  })

  it('finds every pair of rows in reach exactly once, whatever their sizes', () => {
    // Rows of every kind on both sides of the plate, anywhere, with sides from 1 to 4 times the smallest, turned any
    // way, some stickier than others.
    const smallest = 0.03, rows: Row[] = []
    for (let i = 0; i < 1500; i++) {
      const up = draw(i * 7) < 0.5 ? 1 : -1, turn = 2 * Math.PI * draw(i * 7 + 1), pick = draw(i * 7 + 2)
      const kind = pick < 0.7 ? KIND.FREE : pick < 0.8 ? KIND.HELD : pick < 0.9 ? KIND.LINE : KIND.ADDED
      rows.push({
        added: kind === KIND.ADDED || pick > 0.85,
        at: [1.9 * draw(i * 7 + 3) - 0.95, 1.9 * draw(i * 7 + 4) - 0.95, up * 0.02].map(Math.fround),
        sides: kind === KIND.LINE || kind === KIND.ADDED ? [[0, 0, up], [1, 0, 0]] : [[0, 0, up]],
        normal: [0, 0, up], axis: [Math.cos(turn), Math.sin(turn), 0], kind,
        size: smallest * (1 + 3 * draw(i * 7 + 5)), magnet: Math.pow(K.MAGNET_BASE, 2 * draw(i * 7 + 6) - 1),
      })
    }
    const cloud = cloudOf(rows, smallest), sizes = cloud.sizes.subarray(0, cloud.rows)
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeGreaterThan(3.9)
    const votes = latticeVotes(cloud), byHand = votesByHand(cloud)
    expect(votes).toHaveLength(cloud.rows * 3)
    let off = 0, voted = 0, weight = 0
    for (let i = 0; i < cloud.rows; i++) {
      // A and B are lengths, W is a number.
      for (let k = 0; k < 3; k++) {
        off = Math.max(off, Math.abs(votes[i * 3 + k] - byHand[i * 3 + k]) / (k < 2 ? smallest : 1))
      }
      if (byHand[i * 3 + 2] > 0) voted++
      weight += byHand[i * 3 + 2]
      // Only free cubes are voted for.
      const free = i < cloud.count && cloud.kinds[i] === KIND.FREE
      if (!free) expect([...votes.subarray(i * 3, i * 3 + 3)]).toEqual([0, 0, 0])
    }
    expect(off).toBeLessThan(1e-9)
    expect(voted).toBeGreaterThan(1000)
    expect(weight / voted).toBeGreaterThan(2)                           // several neighbours each

    // A pair of one size is found once too: every row with the same side.
    cloud.sizes.fill(2 * smallest)
    const even = latticeVotes(cloud), evenByHand = votesByHand(cloud)
    off = 0
    for (let k = 0; k < even.length; k++) off = Math.max(off, Math.abs(even[k] - evenByHand[k]))
    expect(off).toBeLessThan(1e-9 * smallest)
  })

  it('the stickier of two cubes gives way less, and together they close what they disagree by', () => {
    const side = PLATE.side, y = 0.5
    // Two cubes alone on the plate, 0.6 sides apart: each wants the other a whole side away. The one on the left is
    // painted sticky, the one on the right loose.
    const sticky = (x: number): number => (x < 0 ? 1 : -1)
    const pair = (left: number, right: number): Cloud => {
      const cloud = cloudOf([-0.3, 0.3].map((x, k) => ({
        at: [x * side, y, 0.02].map(Math.fround), sides: [[0, 0, 1]], axis: [1, 0, 0], kind: KIND.FREE,
        magnet: k ? right : left,
      })), side)
      cloud.round = K.FLOW_ROUNDS
      return cloud
    }
    // Two equal cubes go half of the 0.4 sides each.
    const even = pair(1, 1)
    expect(settle(contextFor(plateSource, plateField, side), even) / side).toBeCloseTo(0.2, 5)
    expect((even.positions[3] - even.positions[0]) / side).toBeCloseTo(1, 5)

    const cloud = pair(K.MAGNET_BASE, 1 / K.MAGNET_BASE), ctx = contextFor(plateSource, plateField, side, sticky)
    const moved = settle(ctx, cloud) / side
    const left = (-0.3 * side - cloud.positions[0]) / side, right = (cloud.positions[3] - 0.3 * side) / side
    expect(left / right).toBeCloseTo(1 / 16, 4)
    expect(left + right).toBeCloseTo(0.4, 5)                            // no more in all than two equal cubes go
    expect(moved).toBeCloseTo(right, 6)
    expect(right).toBeLessThan(0.4)                                     // the loose cube does not jump past its place
    // Where each one landed it is as sticky as the paint says there.
    expect([...cloud.magnets.subarray(0, 2)]).toEqual([K.MAGNET_BASE, 1 / K.MAGNET_BASE])
  })

  it('with magnets of 1/4, 1 and 4 side by side no cube moves by a tenth of its side in a round', () => {
    const { half, cells, side } = PLATE
    // Three bands across the plate: loose, plain, sticky.
    const band = (x: number): number => (x < -1 / 3 ? -1 : x < 1 / 3 ? 0 : 1)
    const ctx = contextFor(plateSource, plateField, side, band)
    const rows = boxLattice(half, cells, side, 0.05)
      .map(row => ({ ...row, magnet: Math.pow(K.MAGNET_BASE, band(row.at[0])) }))
    const cloud = cloudOf(rows, side)
    cloud.round = K.FLOW_ROUNDS
    let before = cloud.positions.slice(), worst = 0
    const rest = rounds(ctx, cloud, 30, () => {
      worst = Math.max(worst, furthestMove(cloud, before).sides)
      before = cloud.positions.slice()
    })
    expect(worst).toBeGreaterThan(0.02)
    expect(worst).toBeLessThan(0.1)
    expect(rest).toBeGreaterThan(1)
    expect(rest).toBeLessThanOrEqual(20)
    for (const [from, to, magnet] of [[-1, -1 / 3, 1 / K.MAGNET_BASE], [-1 / 3, 1 / 3, 1], [1 / 3, 1, K.MAGNET_BASE]]) {
      const inside = (i: number): boolean => cloud.positions[i * 3] > from + 0.1 && cloud.positions[i * 3] < to - 0.1
      expect(latticeShare(cloud, 0.15, inside), `magnet ${magnet}`).toBe(1)
      let cubes = 0
      for (let i = 0; i < cloud.count; i++) {
        if (cloud.kinds[i] !== KIND.FREE || !inside(i)) continue
        expect(cloud.magnets[i]).toBe(magnet)
        cubes++
      }
      expect(cubes).toBeGreaterThan(200)
    }
  })

  it('judges rest on what a cube really moved, not on what was asked of it', () => {
    const side = CUBE.side, ctx = contextFor(cubeSource, cubeField, side)
    /** A free cube on the edge of the top face, and a held one beside it on that face, `apart` sides inwards. Far
     *  from them, a free cube that a held one asks to come 0.002 sides nearer. */
    const atEdge = (apart: number): Cloud => {
      const top = { sides: [[0, 0, 1]], axis: [1, 0, 0] }
      const cloud = cloudOf([
        { ...top, at: [1, 0, 1], kind: KIND.FREE },
        { ...top, at: [1 - apart * side, 0, 1].map(Math.fround), kind: KIND.HELD },
        { ...top, at: [0, 0.5, 1], kind: KIND.FREE },
        { ...top, at: [1.004 * side, 0.5, 1].map(Math.fround), kind: KIND.HELD },
      ], side)
      cloud.round = K.FLOW_ROUNDS
      return cloud
    }
    // Too near: the cube is asked to go 0.2 sides outwards, over the edge. The surface puts it back where it was. The
    // only cube that moves goes 0.002 sides, so the cloud is at rest.
    const pushed = atEdge(0.6), votes = latticeVotes(pushed)
    expect(votes[0] / votes[2] / side).toBeCloseTo(0.4, 5)
    expect(settle(ctx, pushed)).toBe(0)
    expect([...pushed.positions.subarray(0, 3)]).toEqual([1, 0, 1])
    expect([...pushed.normals.subarray(0, 3)]).toEqual([0, 0, 1])
    expect(pushed.positions[6] / side).toBeCloseTo(0.002, 5)
    // Too far: it is asked to go 0.2 sides inwards, and does.
    const pulled = atEdge(1.4)
    expect(settle(ctx, pulled) / side).toBeCloseTo(0.2, 5)
    expect((1 - pulled.positions[0]) / side).toBeCloseTo(0.2, 5)
  })

  it('a cube that finds no surface on its side stays where it is', () => {
    const side = CUBE.side, ctx = contextFor(cubeSource, cubeField, side)
    // Two cubes on the top of the cube that look down into it, too near each other: the surface that faces their way is
    // the bottom, far out of reach.
    const cloud = cloudOf([-0.3, 0.3].map(x => (
      { at: [x * side, 0, 1].map(Math.fround), sides: [[0, 0, -1]], axis: [1, 0, 0], kind: KIND.FREE }
    )), side)
    cloud.round = K.FLOW_ROUNDS
    const start = bitsOfAll(cloud), votes = latticeVotes(cloud)
    expect(Math.abs(votes[0] / votes[2] / side)).toBeCloseTo(0.4, 5)
    expect(settle(ctx, cloud)).toBe(0)
    expect(bitsOfAll(cloud).slice(1)).toEqual(start.slice(1))
  })

  it('moves no cube by more than half its side in a round', () => {
    const side = PLATE.side, loose = 1 / K.MAGNET_BASE
    // A loose cube a tenth of a side from a sticky one that is held: it is asked to go 0.85 sides away.
    const ctx = contextFor(plateSource, plateField, side, () => -1)
    const cloud = cloudOf([
      { at: [0, 0, 0.02].map(Math.fround), sides: [[0, 0, 1]], axis: [1, 0, 0], kind: KIND.FREE, magnet: loose },
      { at: [0.1 * side, 0, 0.02].map(Math.fround), sides: [[0, 0, 1]], axis: [1, 0, 0], kind: KIND.HELD,
        magnet: K.MAGNET_BASE },
    ], side)
    cloud.round = K.FLOW_ROUNDS
    const votes = latticeVotes(cloud)
    expect((K.STEP * votes[0]) / votes[2] / side).toBeCloseTo(-0.5 * 0.9 * (2 * 4) / 4.25, 5)
    expect(settle(ctx, cloud) / side).toBeCloseTo(K.MOVE_CAP, 5)
    expect(cloud.positions[0] / side).toBeCloseTo(-K.MOVE_CAP, 5)
  })

  it('takes the full step for 24 rounds and a smaller one in every round after', () => {
    const side = PLATE.side, ctx = contextFor(plateSource, plateField, side)
    /** How far a free cube goes in round `round`, in sides, when a held cube 1.4 sides away asks 0.4 of it. */
    const stepIn = (round: number): number => {
      const cloud = cloudOf([
        { at: [0, 0, 0.02].map(Math.fround), sides: [[0, 0, 1]], axis: [1, 0, 0], kind: KIND.FREE },
        { at: [1.4 * side, 0, 0.02].map(Math.fround), sides: [[0, 0, 1]], axis: [1, 0, 0], kind: KIND.HELD },
      ], side)
      cloud.round = round - 1
      settle(ctx, cloud)
      return cloud.positions[0] / side / 0.4
    }
    const full = K.FLOW_ROUNDS + K.FULL_ROUNDS
    expect(stepIn(K.FLOW_ROUNDS + 1)).toBeCloseTo(K.STEP, 5)
    expect(stepIn(full)).toBeCloseTo(K.STEP, 5)
    expect(stepIn(full + 1)).toBeCloseTo(K.STEP * K.DECAY, 5)
    expect(stepIn(full + 10)).toBeCloseTo(K.STEP * K.DECAY ** 10, 5)
    // In the last round allowed a cube that is asked to go 0.4 sides goes less than K.REST: the run ends at rest.
    const last = K.FLOW_ROUNDS + K.LATTICE_ROUNDS
    expect(stepIn(last) * 0.4).toBeLessThan(K.REST)
  })

  it('gives the same bits for the same cloud, also with the rounds of another cloud in between', () => {
    const { half, cells, side } = CUBE, ctx = contextFor(cubeSource, cubeField, side)
    const make = (): Cloud => {
      // Free cubes that flow to their places from 0.3 sides off, and then pull each other from where they are put.
      const rows = boxLattice(half, cells, side, 0.3), places = boxLattice(half, cells, side, 0.25)
      return cloudOf(rows.map((row, i) => (row.kind === KIND.FREE ? { ...row, goal: places[i].at } : row)), side)
    }
    const run = (cloud: Cloud, between?: () => void): number[][] => {
      const seen: number[][] = []
      for (let round = 0; round < K.FLOW_ROUNDS + 12; round++) {
        seen.push([settle(ctx, cloud)])
        between?.()
      }
      return [...seen, ...bitsOfAll(cloud)]
    }
    const first = run(make())
    expect(run(make())).toEqual(first)
    const other = cloudOf(boxLattice(PLATE.half, PLATE.cells, PLATE.side, 0.2), PLATE.side)
    const otherCtx = contextFor(plateSource, plateField, PLATE.side)
    other.round = K.FLOW_ROUNDS
    expect(run(make(), () => settle(otherCtx, other))).toEqual(first)
  })
})

// The rounds on the cloud that a run gives them: seeded and planned by the steps of the tree, on its own fields. What
// is asserted here holds whatever those steps lay; how well the lattice comes out is for the tests of a whole run.
describe('the rounds after the plan of a run, at a density of 30', () => {
  it.each([
    ['cube', cube], ['cylinder', cylinder], ['plate', plate], ['blobSmall', blobSmall],
  ] as const)('%s: on the goals after eight rounds, fixed rows untouched, at rest in time, the same twice', (_name, make) => {
    const source = prepareSource(make()), ctx = contextOf(source, makeParams({ density: 30 }))
    const run = (): { cloud: Cloud; returned: number[] } => {
      const cloud = new Cloud(), returned: number[] = []
      seed(ctx, cloud)
      for (const _stage of plan(ctx, cloud)) { /* the plan says what it is doing; nothing to do with it here */ }
      const planned = bitsOfAll(cloud), { count, rows, kinds, goals: g, positions: p } = cloud
      expect(count).toBeGreaterThan(0)
      let onGoals: number[][] = []
      for (;;) {
        const moved = settle(ctx, cloud)
        returned.push(moved)
        if (cloud.round === K.FLOW_ROUNDS) {
          // A cube that has a goal is on it, bit for bit; one without has not moved.
          for (let i = 0; i < count; i++) {
            const o = i * 3, at = [p[o], p[o + 1], p[o + 2]]
            if (g[o] === g[o]) expect(at, `cube ${i}`).toEqual([g[o], g[o + 1], g[o + 2]])
            else expect(at, `cube ${i}`).toEqual(planned[i + 1].slice(0, 3))
          }
          onGoals = bitsOfAll(cloud)
        }
        if (moved === 0 || returned.length >= K.FLOW_ROUNDS + K.LATTICE_ROUNDS) break
      }
      // At rest, and not before the cubes were on their goals.
      expect(returned[returned.length - 1]).toBe(0)
      expect(returned.length).toBeGreaterThan(K.FLOW_ROUNDS)
      expect(cloud.round).toBe(returned.length)
      expect([cloud.count, cloud.rows]).toEqual([count, rows])
      for (let i = 0; i < rows; i++) {
        const now = bitsOf(cloud, i)
        // Held cubes and added rows are as the plan left them; cubes on lines and corners as the flow left them.
        if (i >= count || kinds[i] === KIND.HELD) expect(now, `row ${i}`).toEqual(planned[i + 1])
        else if (kinds[i] !== KIND.FREE) expect(now, `row ${i}`).toEqual(onGoals[i + 1])
        // A free cube is on the surface with a side to it, and what says where it came from is as it was.
        else {
          expect(source.distanceTo(p[i * 3], p[i * 3 + 1], p[i * 3 + 2])).toBeLessThan(1e-5 * source.diagonal)
          expect(cloud.sizes[i]).toBeGreaterThan(0)
          expect([cloud.origins[i], ...cloud.starts.subarray(i * 3, i * 3 + 3), ...cloud.goals.subarray(i * 3, i * 3 + 3)])
            .toEqual([planned[i + 1][6], ...planned[i + 1].slice(7, 10), ...planned[i + 1].slice(10, 13)])
        }
      }
      return { cloud, returned }
    }
    const first = run(), second = run()
    expect(second.returned).toEqual(first.returned)
    expect(bitsOfAll(second.cloud)).toEqual(bitsOfAll(first.cloud))
  })
})

describe('the time of a round', () => {
  it('one lattice round of 12,289 cubes on the blob takes under 40 ms', () => {
    const source = prepareSource(blob()), field = buildField(source)
    // The cubes: 12,289 vertices of the model, taken evenly from all of them.
    const cubes = 12289, vertices = source.vertexCount, side = Math.sqrt(source.area / cubes)
    const taken = Array.from({ length: vertices }, (_, v) => v).sort((a, b) => scramble(a) - scramble(b)).slice(0, cubes)
    const basis = new Float64Array(6), at = source.positions, normals = source.vertexNormals
    const rows = taken.sort((a, b) => a - b).map((v): Row => {
      field.basis(v, basis)
      return {
        at: [...at.subarray(v * 3, v * 3 + 3)], sides: [[...normals.subarray(v * 3, v * 3 + 3)]],
        axis: [...basis.subarray(0, 3)], kind: KIND.FREE,
      }
    })
    const cloud = cloudOf(rows, side), ctx = contextFor(source, field, side)
    expect(cloud.count).toBe(cubes)
    cloud.round = K.FLOW_ROUNDS
    // The machine is shared, so the limit is three times the 40 ms, for the fastest of a few rounds.
    let fastest = Infinity, moved = 0
    for (let round = 0; round < 8; round++) {
      const began = performance.now()
      moved = settle(ctx, cloud)
      fastest = Math.min(fastest, performance.now() - began)
    }
    expect(fastest).toBeLessThan(120)
    // The rounds did their work: the cubes moved, and every one is still on the surface.
    expect(moved).toBeGreaterThan(0.01 * side)
    let off = 0
    for (let i = 0; i < cubes; i++) {
      const p = cloud.positions
      off = Math.max(off, source.distanceTo(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]))
    }
    expect(off).toBeLessThan(1e-5 * source.diagonal)
    console.log(JSON.stringify({ latticeRoundOfBlobMs: Math.round(fastest * 10) / 10 }))
  })
})
