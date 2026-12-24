// Merging (docs/DESIGN.md, section 2.14): where the merge brush went, what lies closer together than the brush is
// wide becomes one point. The size of a cube there follows in sizing.ts. This module thins the lines: every corner
// and every line gives points of its own whatever the size is, so that fine creases would stay as crowded as they
// are. In a merged area a line goes when it is shorter than the brush is wide, or when it runs beside a longer one
// closer than that. A short one goes whole: cut off where the brush ended it would get a new end there, and with it a
// point. A long one goes as far as the area reaches. Long edges on their own stay, and so do their corners.
import type { PreparedSource } from '../source'
import { buildLines } from './lines'
import type { Candidates, Lines } from './contract'

/** Two lines are one when they run closer together than this, in widths of the brush. */
const BESIDE = 0.6
/** And when at least this part of the shorter one does. */
const BESIDE_PART = 0.6
/** Lines are looked at this often per width of the brush. */
const SAMPLES = 4
/** Lines that go may leave two short ones that are now one line: so it is looked at again, this often at most. */
const ROUNDS = 4

/** The lines as they are with these merged areas: `merge` is the width per vertex of F, 0 where nothing is merged.
 *  The lines themselves when none of them goes. */
export function mergeLines(source: PreparedSource, candidates: Candidates, lines: Lines, merge: Float32Array): Lines {
  const ends = source.edges.vertices, p = source.positions
  let dropped: Uint8Array | null = null, now = lines
  for (let round = 0; round < ROUNDS; round++) {
    // The chains that a merged area touches, the longest first, each with the width of the widest brush on it.
    const touched: { chain: number; width: number }[] = []
    for (let c = 0; c + 1 < now.chainStart.length; c++) {
      let width = 0
      for (let i = now.chainStart[c]; i < now.chainStart[c + 1]; i++) width = Math.max(width, merge[now.chainVertices[i]])
      if (width > 0) touched.push({ chain: c, width })
    }
    if (touched.length === 0) break
    touched.sort((a, b) => now.chainLength[b.chain] - now.chainLength[a.chain] || a.chain - b.chain)

    // The places along the lines that stay, in cells as wide as the widest brush reaches.
    const cell = BESIDE * touched.reduce((most, t) => Math.max(most, t.width), 0), cells = new Map<string, number[]>()
    const key = (x: number, y: number, z: number): string => `${x},${y},${z}`
    const near = (x: number, y: number, z: number, reach: number): boolean => {
      const i = Math.floor(x / cell), j = Math.floor(y / cell), k = Math.floor(z / cell)
      for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (let c = k - 1; c <= k + 1; c++) {
        const held = cells.get(key(a, b, c))
        if (!held) continue
        for (let q = 0; q < held.length; q += 3) {
          if ((held[q] - x) ** 2 + (held[q + 1] - y) ** 2 + (held[q + 2] - z) ** 2 < reach * reach) return true
        }
      }
      return false
    }
    let gone = 0
    for (const { chain, width } of touched) {
      const from = now.chainStart[chain], to = now.chainStart[chain + 1]
      const places: number[] = []
      for (let i = from; i < to; i++) {
        const last = i === to - 1
        if (last && !now.chainClosed[chain]) break
        const a = now.chainVertices[i] * 3, b = now.chainVertices[last ? from : i + 1] * 3
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2]
        const parts = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy + dz * dz) * SAMPLES / width))
        for (let k = 0; k < parts; k++) {
          const t = (k + 0.5) / parts
          places.push(p[a] + t * dx, p[a + 1] + t * dy, p[a + 2] + t * dz)
        }
      }
      const short = now.chainLength[chain] < width
      let goes = short
      if (!goes) {
        let beside = 0
        for (let q = 0; q < places.length; q += 3) if (near(places[q], places[q + 1], places[q + 2], BESIDE * width)) beside++
        goes = beside * 3 >= BESIDE_PART * places.length
      }
      if (goes) {
        for (let i = from; i < to; i++) {
          const e = now.chainEdges[i]
          if (!short && (!(merge[ends[e * 2]] > 0) || !(merge[ends[e * 2 + 1]] > 0))) continue
          dropped ??= new Uint8Array(source.edges.count)
          if (!dropped[e]) { dropped[e] = 1; gone++ }
        }
        continue
      }
      for (let q = 0; q < places.length; q += 3) {
        const at = key(Math.floor(places[q] / cell), Math.floor(places[q + 1] / cell), Math.floor(places[q + 2] / cell))
        const held = cells.get(at)
        if (held) held.push(places[q], places[q + 1], places[q + 2])
        else cells.set(at, [places[q], places[q + 1], places[q + 2]])
      }
    }
    if (gone === 0 || !dropped) break
    now = buildLines(source, candidates, dropped)
  }
  return now
}
