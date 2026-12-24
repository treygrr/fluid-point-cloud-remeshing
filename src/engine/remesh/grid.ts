// A hash grid over points: which rows lie near a place. The rows it was built over are sorted into two Uint32Arrays by
// counting sort; a row added afterwards hangs on a chain of its cell until there are enough of them to sort again.
//
// Cells are counted from the lowest corner of the rows it was built over (from the first row added, if it was built
// over none), so a model that is moved gives the same cells. A question costs the cells its box overlaps or the rows
// of the grid, whichever are fewer: a reach far beyond the grid is no trap.

const LEAST_BUCKETS = 16

export class PointGrid {
  private cell = 1
  private ox = 0; private oy = 0; private oz = 0
  private placed = false                        // the origin is set

  private count = 0                             // entries: the rows built over, then the rows added
  private rows = new Uint32Array(0)             // per entry: its row
  private cells = new Int32Array(0)             // per entry: the cell it lies in, three numbers
  private readonly low = new Int32Array(3)      // the lowest and the highest cell that holds an entry
  private readonly high = new Int32Array(3)

  private mask = 0
  private sorted = 0                            // entries 0 .. sorted-1 are in the two arrays below
  private cellStart = new Uint32Array(2)        // bucket b is cellItems[cellStart[b] .. cellStart[b + 1] - 1]
  private cellItems = new Uint32Array(0)        // entries, bucket after bucket, each in the order they were added
  private head = new Int32Array(1).fill(-1)     // per bucket: the chain of the entries added since the last sort
  private tail = new Int32Array(1).fill(-1)
  private next = new Int32Array(0)              // per entry: the one after it on its chain, -1 at the end

  /** Rebuilds over rows 0 .. count-1 of positions (xyz), with cubic cells of side `cell`. */
  build(positions: ArrayLike<number>, count: number, cell: number): void {
    if (!(cell > 0) || !Number.isFinite(cell)) throw new Error(`A grid needs cells with a size, not ${cell}.`)
    this.cell = cell
    this.count = 0
    this.placed = count > 0
    this.low.fill(0x7fffffff)
    this.high.fill(-0x80000000)
    if (count > 0) {
      let ox = Infinity, oy = Infinity, oz = Infinity
      for (let i = 0; i < count * 3; i += 3) {
        if (positions[i] < ox) ox = positions[i]
        if (positions[i + 1] < oy) oy = positions[i + 1]
        if (positions[i + 2] < oz) oz = positions[i + 2]
      }
      this.ox = ox; this.oy = oy; this.oz = oz
      this.reserve(count)
      for (let row = 0, o = 0; row < count; row++, o += 3) this.enter(row, positions[o], positions[o + 1], positions[o + 2])
    }
    this.sort()
  }

  /** Appends one more row (for greedy acceptance); amortised O(1). */
  add(row: number, x: number, y: number, z: number): void {
    if (!this.placed) { this.ox = x; this.oy = y; this.oz = z; this.placed = true }
    if (this.count === this.rows.length) this.reserve(Math.max(64, this.count * 2))
    const e = this.enter(row, x, y, z)
    if (this.count - this.sorted > Math.max(64, this.sorted)) { this.sort(); return }
    const b = this.bucket(this.cells[e * 3], this.cells[e * 3 + 1], this.cells[e * 3 + 2])
    if (this.tail[b] < 0) this.head[b] = e
    else this.next[this.tail[b]] = e
    this.tail[b] = e
    this.next[e] = -1
  }

  /** visit(row) for every row in the cells that the box of half side `reach` around the point overlaps: cells in
   *  rising x, then y, then z; rows in a cell in the order they were added. Returning true stops it.
   *  The visitor may ask the grid again, but must not add rows to it. */
  around(x: number, y: number, z: number, reach: number, visit: (row: number) => boolean | void): void {
    if (this.count === 0) return
    const { cell, low, high, cells, rows, cellStart, cellItems, head, next } = this
    const x0 = Math.max(low[0], Math.floor((x - reach - this.ox) / cell))
    const x1 = Math.min(high[0], Math.floor((x + reach - this.ox) / cell))
    const y0 = Math.max(low[1], Math.floor((y - reach - this.oy) / cell))
    const y1 = Math.min(high[1], Math.floor((y + reach - this.oy) / cell))
    const z0 = Math.max(low[2], Math.floor((z - reach - this.oz) / cell))
    const z1 = Math.min(high[2], Math.floor((z + reach - this.oz) / cell))
    if (!(x0 <= x1 && y0 <= y1 && z0 <= z1)) return
    // A box of more cells than there are rows, most of them empty: the rows are asked instead of the cells.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > this.count) {
      this.among(x0, x1, y0, y1, z0, z1, visit)
      return
    }
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        for (let iz = z0; iz <= z1; iz++) {
          // A bucket may hold entries of other cells that have the same hash: each entry is asked for its cell.
          const b = this.bucket(ix, iy, iz)
          for (let i = cellStart[b], end = cellStart[b + 1]; i < end; i++) {
            const e = cellItems[i], c = e * 3
            if (cells[c] === ix && cells[c + 1] === iy && cells[c + 2] === iz && visit(rows[e]) === true) return
          }
          for (let e = head[b]; e >= 0; e = next[e]) {
            const c = e * 3
            if (cells[c] === ix && cells[c + 1] === iy && cells[c + 2] === iz && visit(rows[e]) === true) return
          }
        }
      }
    }
  }

  /** The rows of a block of cells, found by going through all rows: in the order that going through the cells
   *  gives. */
  private among(
    x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, visit: (row: number) => boolean | void,
  ): void {
    const { cells, rows, count } = this
    const inside = (c: number): boolean => cells[c] >= x0 && cells[c] <= x1 && cells[c + 1] >= y0 && cells[c + 1] <= y1
      && cells[c + 2] >= z0 && cells[c + 2] <= z1
    let n = 0
    for (let e = 0; e < count; e++) if (inside(e * 3)) n++
    const found = new Uint32Array(n)
    n = 0
    for (let e = 0; e < count; e++) if (inside(e * 3)) found[n++] = e
    // Entries are numbered in the order they were added, so that order settles what lies in one cell.
    found.sort((a, b) =>
      cells[a * 3] - cells[b * 3] || cells[a * 3 + 1] - cells[b * 3 + 1] || cells[a * 3 + 2] - cells[b * 3 + 2] || a - b)
    for (let i = 0; i < n; i++) if (visit(rows[found[i]]) === true) return
  }

  private bucket(ix: number, iy: number, iz: number): number {
    let h = Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
    return (h ^ (h >>> 13)) & this.mask
  }

  /** Writes the entry of a row and returns it. The entry is not in a bucket yet. */
  private enter(row: number, x: number, y: number, z: number): number {
    const e = this.count++, c = e * 3, { cells, low, high } = this
    this.rows[e] = row
    cells[c] = Math.floor((x - this.ox) / this.cell)
    cells[c + 1] = Math.floor((y - this.oy) / this.cell)
    cells[c + 2] = Math.floor((z - this.oz) / this.cell)
    for (let k = 0; k < 3; k++) {
      if (cells[c + k] < low[k]) low[k] = cells[c + k]
      if (cells[c + k] > high[k]) high[k] = cells[c + k]
    }
    return e
  }

  private reserve(entries: number): void {
    if (entries <= this.rows.length) return
    const rows = new Uint32Array(entries), cells = new Int32Array(entries * 3), next = new Int32Array(entries)
    rows.set(this.rows.subarray(0, this.count))
    cells.set(this.cells.subarray(0, this.count * 3))
    next.set(this.next.subarray(0, this.count))
    this.rows = rows; this.cells = cells; this.next = next
  }

  /** Sorts every entry into its bucket, with about a bucket per entry, and empties the chains. Entries are taken in
   *  the order they were added, so a bucket holds them in that order. */
  private sort(): void {
    const { count, cells } = this
    let buckets = LEAST_BUCKETS
    while (buckets < count) buckets *= 2
    if (buckets - 1 !== this.mask || this.head.length !== buckets) {
      this.mask = buckets - 1
      this.cellStart = new Uint32Array(buckets + 2)
      this.head = new Int32Array(buckets)
      this.tail = new Int32Array(buckets)
    } else this.cellStart.fill(0)
    this.head.fill(-1)
    this.tail.fill(-1)
    if (this.cellItems.length < count) this.cellItems = new Uint32Array(this.rows.length)
    // The numbers of bucket b are counted two places up, so that after the running sum cellStart[b + 1] is where
    // bucket b begins; filling moves it to where the bucket ends, which is where it begins as read from cellStart[b].
    const { cellStart, cellItems } = this
    for (let e = 0; e < count; e++) cellStart[this.bucket(cells[e * 3], cells[e * 3 + 1], cells[e * 3 + 2]) + 2]++
    for (let b = 2; b < buckets + 2; b++) cellStart[b] += cellStart[b - 1]
    for (let e = 0; e < count; e++) {
      cellItems[cellStart[this.bucket(cells[e * 3], cells[e * 3 + 1], cells[e * 3 + 2]) + 1]++] = e
    }
    this.sorted = count
  }
}
