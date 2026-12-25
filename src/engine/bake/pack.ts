// Packs flat charts into a square, as large as they fit. The square is a grid of cells. A chart is the cells that it
// touches, with a margin around them; the largest goes first, each to the lowest place that is free, turned the way
// that keeps it lowest. The scale is searched for: the largest at which all of them find a place.

export const PK = {
  /** Cells along a side of the square. */
  GRID: 512,
  /** The same for more than FINE charts. */
  GRID_FINE: 1024, FINE: 220,
  /** With more than FINE charts, one looks for its place only from this many cells under the last one on; every
   *  EVERY-th looks everywhere. */
  BACK: 60, EVERY: 3,
  /** How much of the square the charts are expected to fill, with their margins. */
  FILL: 0.82,
}

export interface Piece {
  /** Two per vertex, in model units. Changed to the place in the square, 0 to 1. */
  uv: Float64Array
  corners: Int32Array
}

/** `row` has the longest stretch of cells: `run` of them, from column `from` on. */
interface Mask { width: number; height: number; words: number; bits: Uint32Array; row: number; from: number; run: number }

/** Turns the chart so that the box around it is smallest, and moves it to 0. Returns its box. */
function align({ uv }: Piece): void {
  let best = 0, least = Infinity
  const n = uv.length / 2
  for (let step = 0; step < 45; step++) {
    const a = (step * Math.PI) / 90, c = Math.cos(a), s = Math.sin(a)
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (let v = 0; v < n; v++) {
      const x = c * uv[v * 2] - s * uv[v * 2 + 1], y = s * uv[v * 2] + c * uv[v * 2 + 1]
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
    }
    const area = (x1 - x0) * (y1 - y0)
    if (area < least * 0.999) { least = area; best = a }
  }
  turn(uv, Math.cos(best), Math.sin(best))
}

/** Turns, and moves the lowest corner of the box to 0. */
function turn(uv: Float64Array, c: number, s: number): void {
  let x0 = Infinity, y0 = Infinity
  for (let k = 0; k < uv.length; k += 2) {
    const x = c * uv[k] - s * uv[k + 1], y = s * uv[k] + c * uv[k + 1]
    uv[k] = x; uv[k + 1] = y
    x0 = Math.min(x0, x); y0 = Math.min(y0, y)
  }
  for (let k = 0; k < uv.length; k += 2) { uv[k] -= x0; uv[k + 1] -= y0 }
}

/** The cells that a chart touches at a scale, and `margin` more on every side. */
function maskOf(uv: Float64Array, corners: Int32Array, scale: number, margin: number): Mask {
  let w = 0, h = 0
  for (let k = 0; k < uv.length; k += 2) { w = Math.max(w, uv[k]); h = Math.max(h, uv[k + 1]) }
  const width = Math.floor(w * scale) + 1 + 2 * margin, height = Math.floor(h * scale) + 1 + 2 * margin, words = (width + 31) >> 5
  const first = new Int32Array(height), bits = new Uint32Array(words * height)
  first.fill(0)
  const fill = (y: number, from: number, to: number): void => {
    for (let word = from >> 5; word <= to >> 5; word++) {
      const a = Math.max(from - word * 32, 0), b = Math.min(to - word * 32, 31)
      bits[y * words + word] |= (0xffffffff >>> (31 - b + a)) << a
    }
  }
  for (let i = 0; i < corners.length; i += 3) {
    const p = [0, 1, 2].map(k => [uv[corners[i + k] * 2] * scale, uv[corners[i + k] * 2 + 1] * scale])
    const low = Math.floor(Math.min(p[0][1], p[1][1], p[2][1])), high = Math.floor(Math.max(p[0][1], p[1][1], p[2][1]))
    for (let y = low; y <= high; y++) {
      // From where to where the triangle goes within this row of cells.
      let a = Infinity, b = -Infinity
      for (let k = 0; k < 3; k++) {
        const [px, py] = p[k], [qx, qy] = p[(k + 1) % 3]
        if (py >= y && py <= y + 1) { a = Math.min(a, px); b = Math.max(b, px) }
        for (const line of [y, y + 1]) if ((py < line) !== (qy < line)) { const x = px + ((line - py) / (qy - py)) * (qx - px); a = Math.min(a, x); b = Math.max(b, x) }
      }
      if (a > b) continue
      const from = Math.max(0, Math.floor(a)), to = Math.floor(b) + 2 * margin
      for (let m = 0; m <= 2 * margin; m++) if (y + m < height) fill(y + m, from, Math.min(to, width - 1))
    }
  }
  // The longest stretch of cells in one row: a row of the square with no gap as long is passed over at once.
  let row = 0, run = 0, from = 0
  for (let y = 0; y < height; y++) for (let x = 0, l = 0; x < width; x++) {
    l = bits[y * words + (x >> 5)] >>> (x & 31) & 1 ? l + 1 : 0
    if (l > run) { run = l; row = y; from = x - l + 1 }
  }
  return { width, height, words, bits, row, from, run }
}

/** Keeps the bits of `to` that `from` has too, `by` places further on. */
function slide(from: Uint32Array, by: number, to: Uint32Array): void {
  const skip = by >> 5, s = by & 31, words = to.length
  for (let k = 0; k < words; k++) {
    const a = k + skip < words ? from[k + skip] : 0, b = k + skip + 1 < words ? from[k + skip + 1] : 0
    to[k] &= s ? (a >>> s) | (b << (32 - s)) : a
  }
}

/** Tries to place all at this scale. Null when one finds no place. */
function place(pieces: Piece[][], scale: number, grid: number, margin: number): { turn: number; x: number; y: number }[] | null {
  const words = (grid >> 5) + 1, taken = new Uint32Array(words * grid), free = new Int32Array(grid).fill(grid)
  const out: { turn: number; x: number; y: number }[] = [], open = new Uint32Array(words), ways = new Uint32Array(words), many = pieces.length > PK.FINE
  let last = 0
  for (const turns of pieces) {
    let best: { mask: Mask; turn: number; x: number; y: number } | null = null
    const everywhere = !many || out.length % PK.EVERY === 0, from = everywhere ? 0 : Math.max(0, last - PK.BACK)
    for (let t = 0; t < (many ? 2 : 4); t++) {
      const mask = maskOf(turns[t].uv, turns[t].corners, scale, margin), { width, height, bits, words: w } = mask
      if (width > grid || height > grid) continue
      const limit = best ? Math.min(grid - height, best.y + best.mask.height - height - 1) : grid - height
      search: for (let y = from; y <= limit; y++) {
        if (free[y + mask.row] < mask.run) continue
        // Where the longest stretch of the chart fits into its row, for all places at once: a bit stays when the
        // `run` cells from it on are free.
        const line = (y + mask.row) * words
        for (let k = 0; k < words; k++) open[k] = ~taken[line + k]
        for (let length = 1; length < mask.run;) {
          const s = Math.min(length, mask.run - length)
          slide(open, s, open)
          length += s
        }
        ways.fill(0xffffffff)
        slide(open, mask.from, ways)
        next: for (let x = 0; x <= grid - width; x++) {
          const ahead = ways[x >> 5] >>> (x & 31)
          if (ahead === 0) { x += 31 - (x & 31); continue }
          if ((ahead & 1) === 0) { x += Math.clz32(ahead & -ahead) ^ 31; if (x > grid - width) break }
          const shift = x & 31, at = x >> 5
          for (let r = 0; r < height; r++) {
            const o = (y + r) * words + at
            for (let k = 0; k < w; k++) {
              const m = bits[r * w + k]
              if (m === 0) continue
              if (taken[o + k] & (m << shift) || (shift && taken[o + k + 1] & (m >>> (32 - shift)))) continue next
            }
          }
          best = { mask, turn: t, x, y }
          break search
        }
      }
    }
    if (!best) return null
    const { mask, x, y } = best, shift = x & 31, at = x >> 5
    if (!everywhere || out.length === 0) last = y
    for (let r = 0; r < mask.height; r++) {
      const o = (y + r) * words + at
      for (let k = 0; k < mask.words; k++) {
        const m = mask.bits[r * mask.words + k]
        taken[o + k] |= m << shift
        if (shift) taken[o + k + 1] |= m >>> (32 - shift)
      }
      let run = 0, longest = 0
      for (let c = 0; c < grid; c++) {
        run = taken[(y + r) * words + (c >> 5)] >>> (c & 31) & 1 ? 0 : run + 1
        if (run > longest) longest = run
      }
      free[y + r] = longest
    }
    out.push({ turn: best.turn, x, y })
  }
  return out
}

/** Packs the charts into the square from 0 to 1, with at least `margin` (a share of its side) between two of them.
 *  Returns the scale: how much of the side one model unit is. */
export function pack(pieces: Piece[], margin: number): number {
  const grid = pieces.length > PK.FINE ? PK.GRID_FINE : PK.GRID, cells = Math.max(1, Math.ceil((margin * grid) / 2))
  let area = 0
  const sizes = pieces.map(piece => {
    align(piece)
    let a = 0, w = 0, h = 0
    const { uv, corners } = piece
    for (let i = 0; i < corners.length; i += 3) {
      const p = corners[i] * 2, q = corners[i + 1] * 2, r = corners[i + 2] * 2
      a += ((uv[q] - uv[p]) * (uv[r + 1] - uv[p + 1]) - (uv[q + 1] - uv[p + 1]) * (uv[r] - uv[p])) / 2
    }
    for (let k = 0; k < uv.length; k += 2) { w = Math.max(w, uv[k]); h = Math.max(h, uv[k + 1]) }
    area += a
    return Math.max(w, h)
  })
  const order = pieces.map((_, i) => i).sort((a, b) => sizes[b] - sizes[a])
  const turned = order.map(i => [0, 1, 2, 3].map(t => {
    const uv = pieces[i].uv.slice()
    turn(uv, [1, 0, -1, 0][t], [0, 1, 0, -1][t])
    return { uv, corners: pieces[i].corners }
  }))
  let low = 0, high = Infinity, found: ReturnType<typeof place> = null
  // The first guess: the scale at which the charts with their margins take up FILL of the cells.
  let scale = (0.7 * grid) / Math.sqrt(area)
  for (let round = 0; round < 5; round++) {
    let taken = 0
    for (const [{ uv, corners }] of turned) for (let word of maskOf(uv, corners, scale, cells).bits) for (; word !== 0; word &= word - 1) taken++
    scale *= Math.sqrt((PK.FILL * grid * grid) / taken)
  }
  for (let step = 0; step < 40; step++) {
    const at = place(turned, scale, grid, cells)
    if (at) { found = at; low = scale } else high = scale
    if (low > 0 && high / low < (grid === PK.GRID ? 1.012 : 1.04)) break
    scale = high === Infinity ? low * 1.05 : low === 0 ? high * 0.95 : Math.sqrt(low * high)
  }
  if (!found) throw new Error('The mesh could not be unwrapped: it has too many separate pieces for one texture.')
  order.forEach((i, k) => {
    const { turn: t, x, y } = found[k], { uv } = turned[k][t], out = pieces[i].uv
    for (let v = 0; v < uv.length; v += 2) { out[v] = (uv[v] * low + x + cells) / grid; out[v + 1] = (uv[v + 1] * low + y + cells) / grid }
  })
  return low / grid
}
