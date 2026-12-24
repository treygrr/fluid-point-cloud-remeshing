// The hash grid over points: what it finds is checked against a search through all the points.
import { describe, expect, it } from 'vitest'
import { PointGrid } from '../../../src/engine/remesh/grid'
import { seeded } from '../source/helpers'

function cloud(count: number, seed: number, size = 1, origin = [0, 0, 0]): Float64Array {
  const random = seeded(seed), points = new Float64Array(count * 3)
  for (let i = 0; i < points.length; i++) points[i] = origin[i % 3] + random() * size
  return points
}
function visited(grid: PointGrid, x: number, y: number, z: number, reach: number): number[] {
  const rows: number[] = []
  grid.around(x, y, z, reach, row => { rows.push(row) })
  return rows
}
const sorted = (rows: number[]): number[] => [...rows].sort((a, b) => a - b)

/** The rows no further than `reach` from the point, by looking at every row. */
function within(points: ArrayLike<number>, count: number, x: number, y: number, z: number, reach: number): number[] {
  const rows: number[] = []
  for (let i = 0; i < count; i++) {
    if (Math.hypot(points[i * 3] - x, points[i * 3 + 1] - y, points[i * 3 + 2] - z) <= reach) rows.push(i)
  }
  return rows
}

describe('PointGrid', () => {
  it('finds exactly the rows that a search through all of them finds', () => {
    const count = 3000, points = cloud(count, 1), grid = new PointGrid(), random = seeded(2)
    for (const cell of [0.03, 0.1, 0.45]) {
      grid.build(points, count, cell)
      for (let q = 0; q < 150; q++) {
        // Also from outside the cloud.
        const x = random() * 1.4 - 0.2, y = random() * 1.4 - 0.2, z = random() * 1.4 - 0.2
        const reach = cell * [0.3, 1, 1.6, 2.7][q % 4]
        const rows = visited(grid, x, y, z, reach)
        expect(new Set(rows).size, 'no row twice').toBe(rows.length)
        const near = rows.filter(i => Math.hypot(points[i * 3] - x, points[i * 3 + 1] - y, points[i * 3 + 2] - z) <= reach)
        expect(sorted(near)).toEqual(within(points, count, x, y, z, reach))
      }
    }
  })

  it('visits the cells that the box overlaps, and no other', () => {
    const count = 2000, points = cloud(count, 3), grid = new PointGrid(), cell = 0.08, random = seeded(4)
    grid.build(points, count, cell)
    // Cells are counted from the lowest corner of the rows.
    const low = [Infinity, Infinity, Infinity]
    for (let i = 0; i < points.length; i++) low[i % 3] = Math.min(low[i % 3], points[i])
    const cellOf = (value: number, k: number): number => Math.floor((value - low[k]) / cell)
    for (let q = 0; q < 100; q++) {
      const at = [random(), random(), random()], reach = cell * (0.2 + 2 * random())
      const expected: number[] = []
      for (let i = 0; i < count; i++) {
        if ([0, 1, 2].every(k => cellOf(points[i * 3 + k], k) >= cellOf(at[k] - reach, k)
          && cellOf(points[i * 3 + k], k) <= cellOf(at[k] + reach, k))) expected.push(i)
      }
      expect(sorted(visited(grid, at[0], at[1], at[2], reach))).toEqual(expected)
    }
  })

  it('goes through the cells in rising x, then y, then z, and through a cell in the order of its rows', () => {
    // Two rows in the middle of every cell of a 3 by 3 by 3 block, numbered against the order of the cells.
    const points: number[] = [], cells: number[][] = []
    for (let z = 0; z < 3; z++) {
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 3; x++) {
          for (let twice = 0; twice < 2; twice++) {
            points.push(x + 0.25 + 0.5 * twice, y + 0.5, z + 0.5)
            cells.push([x, y, z])
          }
        }
      }
    }
    // The block starts at the lowest corner of the rows, so a first row is given at the corner itself.
    points.push(0, 0, 0)
    cells.push([0, 0, 0])
    const grid = new PointGrid()
    grid.build(points, points.length / 3, 1)
    const rows = visited(grid, 1.5, 1.5, 1.5, 5)
    expect(rows).toHaveLength(55)
    const order = [...rows.keys()].sort((a, b) => {
      const p = cells[rows[a]], q = cells[rows[b]]
      return p[0] - q[0] || p[1] - q[1] || p[2] - q[2] || rows[a] - rows[b]
    })
    expect(order).toEqual([...rows.keys()])
  })

  it('stops when the visitor says so', () => {
    const points = cloud(500, 5), grid = new PointGrid()
    grid.build(points, 500, 0.2)
    let calls = 0
    grid.around(0.5, 0.5, 0.5, 1, () => ++calls === 7)
    expect(calls).toBe(7)
    grid.around(0.5, 0.5, 0.5, 1, () => { calls++ })
    expect(calls).toBe(7 + 500)
  })

  it('takes rows one by one after it was built, and finds them like the others', () => {
    const count = 6000, points = cloud(count, 6), grid = new PointGrid(), cell = 0.05, random = seeded(7)
    const built = 40
    grid.build(points, built, cell)
    for (let i = built; i < count; i++) {
      grid.add(i, points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
      // Often at first, when little is in it, then now and then: before and after the grid sorts itself again.
      if (i > 400 && i % 397 !== 0) continue
      const x = random(), y = random(), z = random(), reach = cell * (0.5 + 2 * random())
      const rows = visited(grid, x, y, z, reach)
      expect(new Set(rows).size).toBe(rows.length)
      const near = rows.filter(r => Math.hypot(points[r * 3] - x, points[r * 3 + 1] - y, points[r * 3 + 2] - z) <= reach)
      expect(sorted(near)).toEqual(within(points, i + 1, x, y, z, reach))
    }
    expect(sorted(visited(grid, 0.5, 0.5, 0.5, 9))).toEqual([...Array(count).keys()])
  })

  it('keeps the rows of a cell in the order they were added, whatever their numbers', () => {
    // Cells are counted from the lowest corner of the rows it is built over: all that follows lies in the first one.
    const grid = new PointGrid(), given: number[] = []
    grid.build([0, 0, 0, 0.1, 0, 0.9], 2, 1)
    for (let i = 0; i < 300; i++) {
      const row = 100000 - 7 * i                               // falling, and not the rows 0, 1, 2, ...
      grid.add(row, 0.5 + 0.3 * Math.sin(i), 0.5, 0.5 + 0.3 * Math.cos(i))
      given.push(row)
      if (i % 50 === 0) expect(visited(grid, 0.5, 0.5, 0.5, 0.1)).toEqual([0, 1, ...given])
    }
    expect(visited(grid, 0.5, 0.5, 0.5, 0.1)).toEqual([0, 1, ...given])
  })

  it('can start empty, and forgets everything when it is built again', () => {
    const grid = new PointGrid()
    grid.build([], 0, 0.5)
    expect(visited(grid, 0, 0, 0, 10)).toEqual([])
    grid.add(7, 100, 200, 300)
    grid.add(3, 100.1, 200, 300)
    grid.add(5, 103, 200, 300)
    expect(visited(grid, 100, 200, 300, 0.2)).toEqual([7, 3])
    expect(visited(grid, 100, 200, 300, Infinity)).toEqual([7, 3, 5])
    grid.build([1, 1, 1], 1, 0.5)
    expect(visited(grid, 100, 200, 300, 0.2)).toEqual([])
    expect(visited(grid, 1, 1, 1, 0.2)).toEqual([0])
    expect(() => grid.build([1, 1, 1], 1, 0)).toThrow('cells with a size')
  })

  it('finds rows that lie exactly on the faces of cells, also at negative coordinates', () => {
    // Every point of a lattice from -3 to 3: with cells of 1 each lies on a corner of eight cells.
    const points: number[] = []
    for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) for (let z = -3; z <= 3; z++) points.push(x, y, z)
    const count = points.length / 3, grid = new PointGrid()
    grid.build(points, count, 1)
    const rowAt = (x: number, y: number, z: number): number => ((x + 3) * 7 + (y + 3)) * 7 + (z + 3)
    expect(visited(grid, -2, 1, -3, 0)).toEqual([rowAt(-2, 1, -3)])
    expect(visited(grid, -2.5, 1.5, -2.5, 0)).toEqual([rowAt(-3, 1, -3)])    // the cell it lies in holds one row
    for (const [x, y, z, reach] of [[-2, 1, -3, 1], [0, 0, 0, 2], [3, 3, 3, 1], [-3, -3, -3, 3], [1, -2, 2, 9]]) {
      // A whole number away along every axis: the rows on the faces of the box belong to it.
      const box: number[] = []
      for (let i = 0; i < count; i++) {
        if ([x, y, z].every((at, k) => Math.abs(points[i * 3 + k] - at) <= reach)) box.push(i)
      }
      expect(visited(grid, x, y, z, reach), `around ${x}, ${y}, ${z} by ${reach}`).toEqual(box)
    }
    // Between the lattice points, and with cells that are no whole number: at least all that lie in reach.
    const random = seeded(11)
    for (const cell of [0.5, 0.3, 2.5]) {
      grid.build(points, count, cell)
      for (let q = 0; q < 60; q++) {
        const x = Math.round(random() * 14 - 7) / 2, y = Math.round(random() * 14 - 7) / 2, z = random() * 7 - 3.5
        const reach = [0, 0.5, 1, 1.5, 3][q % 5]
        const rows = visited(grid, x, y, z, reach)
        expect(new Set(rows).size).toBe(rows.length)
        const near = rows.filter(i => Math.hypot(points[i * 3] - x, points[i * 3 + 1] - y, points[i * 3 + 2] - z) <= reach)
        expect(sorted(near)).toEqual(within(points, count, x, y, z, reach))
      }
    }
  })

  it('takes rows below its lowest corner, and goes through their cells first', () => {
    const grid = new PointGrid()
    grid.build([0.5, 0.5, 0.5, 1.5, 0.5, 0.5], 2, 1)
    grid.add(2, -0.5, 0.5, 0.5)
    grid.add(3, -2.5, -3.5, 0.5)
    grid.add(4, 0.5, -0.5, -7.5)
    grid.add(5, -0.25, 0.75, 0.25)
    // Cells in rising x, then y, then z: row 5 lies one cell below row 2 in z.
    expect(visited(grid, 0, 0, 0, 20)).toEqual([3, 5, 2, 4, 0, 1])
    expect(visited(grid, -0.5, 0.5, 0.5, 0.4)).toEqual([5, 2])
    expect(visited(grid, -0.5, 0.5, 0.5, 1)).toEqual([5, 2, 0])
    expect(visited(grid, 0.5, -0.5, -7.5, 0.1)).toEqual([4])
    expect(visited(grid, -9, -9, -9, 1)).toEqual([])
  })

  it('a reach far beyond the grid costs its rows, not the empty cells between them', () => {
    // Two rows a million cells apart along every axis.
    const far = new PointGrid()
    far.build([0, 0, 0, 1000, 1000, 1000], 2, 0.001)
    far.add(2, 500, 500, 500)
    const began = performance.now()
    for (let q = 0; q < 1000; q++) {
      expect(visited(far, 400, 400, 400, 1e9)).toEqual([0, 2, 1])
      expect(visited(far, 400, 400, 400, Infinity)).toEqual([0, 2, 1])
      expect(visited(far, 400, 400, 400, 150)).toEqual([2])
    }
    expect(performance.now() - began).toBeLessThan(1000)

    // The order is the one that going through the cells gives: with few rows in many cells, and with many in few.
    const count = 4000, points = cloud(count, 12, 1, [-0.3, 0.2, -5]), random = seeded(13)
    for (const cell of [0.004, 0.2]) {
      const grid = new PointGrid(), half = count / 2
      grid.build(points, half, cell)
      for (let i = count - 1; i >= half; i--) grid.add(i, points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
      const low = [Infinity, Infinity, Infinity]
      for (let i = 0; i < half * 3; i++) low[i % 3] = Math.min(low[i % 3], points[i])
      const cellOf = (value: number, k: number): number => Math.floor((value - low[k]) / cell)
      // Rows 0 .. half-1 were built over, then the rest came in falling order.
      const added = (row: number): number => (row < half ? row : half + count - 1 - row)
      for (let q = 0; q < 12; q++) {
        const at = [random() - 0.3, random() + 0.2, random() - 5], reach = [0.05, 0.3, 4][q % 3]
        const expected: number[] = []
        for (let i = 0; i < count; i++) {
          if ([0, 1, 2].every(k => cellOf(points[i * 3 + k], k) >= cellOf(at[k] - reach, k)
            && cellOf(points[i * 3 + k], k) <= cellOf(at[k] + reach, k))) expected.push(i)
        }
        expected.sort((a, b) => cellOf(points[a * 3], 0) - cellOf(points[b * 3], 0)
          || cellOf(points[a * 3 + 1], 1) - cellOf(points[b * 3 + 1], 1)
          || cellOf(points[a * 3 + 2], 2) - cellOf(points[b * 3 + 2], 2) || added(a) - added(b))
        expect(visited(grid, at[0], at[1], at[2], reach), `cells of ${cell}, reach ${reach}`).toEqual(expected)
      }
      // Stopping, and asking again from inside a visit, work the same either way.
      let calls = 0
      grid.around(0.2, 0.7, -4.5, 4, () => ++calls === 5)
      expect(calls).toBe(5)
      const inner: number[] = [], outer: number[] = []
      grid.around(0.2, 0.7, -4.5, 0.3, row => {
        outer.push(row)
        if (outer.length === 3) grid.around(0.2, 0.7, -4.5, 0.3, again => { inner.push(again) })
      })
      expect(inner).toEqual(outer)
    }
  })

  it('gives the same rows in the same order for a cloud 1,024 times as large, and the same rows for one that is moved', () => {
    const count = 2000, points = cloud(count, 8), cell = 0.07, random = seeded(9)
    const large = points.map(x => x * 1024), moved = points.map((x, i) => x + [3000, -2000, 5000][i % 3])
    const grid = new PointGrid(), gridLarge = new PointGrid(), gridMoved = new PointGrid()
    grid.build(points, count, cell)
    gridLarge.build(large, count, cell * 1024)
    gridMoved.build(moved, count, cell)
    for (let q = 0; q < 100; q++) {
      const x = random(), y = random(), z = random(), reach = cell * (0.5 + random())
      const rows = visited(grid, x, y, z, reach)
      expect(visited(gridLarge, x * 1024, y * 1024, z * 1024, reach * 1024)).toEqual(rows)
      const mx = x + 3000, my = y - 2000, mz = z + 5000
      const near = visited(gridMoved, mx, my, mz, reach)
        .filter(i => Math.hypot(moved[i * 3] - mx, moved[i * 3 + 1] - my, moved[i * 3 + 2] - mz) <= reach)
      expect(sorted(near)).toEqual(within(moved, count, mx, my, mz, reach))
    }
  })

  it('builds over 50,000 rows and answers 50,000 questions in good time', () => {
    const count = 50000, points = cloud(count, 10), grid = new PointGrid(), cell = 1.6 / Math.cbrt(count)
    const began = performance.now()
    grid.build(points, count, cell)
    const built = performance.now() - began
    let pairs = 0
    for (let i = 0; i < count; i++) {
      const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2]
      grid.around(x, y, z, cell, row => { if (row < i) pairs++ })
    }
    const asked = performance.now() - began - built
    expect(pairs).toBeGreaterThan(count)
    expect(built).toBeLessThan(300)
    expect(asked).toBeLessThan(1500)
  })
})
