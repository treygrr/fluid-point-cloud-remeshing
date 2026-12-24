// The hard lines of a model at the size of the squares of a run.
//
// The lines are chains from corner to corner, judged on the model's own triangles (lines.ts). On a sculpted model a
// hard line is ragged at that size: it turns at every other vertex, so it is thousands of chains of an edge or two.
// What a run can keep of a line depends on how large its squares are, so the chains are sorted here, per run.
import type { PreparedSource } from '../source'
import { Groups } from '../source/edges'
import type { Lines } from './contract'

export const LINE = {
  SPECK: 2,              // of h: lines that hang together and span less than this are not kept
  SHORT: 0.5,            // of h: a chain shorter than this is a piece of a ragged line
} as const

/** Lines that are too small for the squares: not kept. */
export const SPECK = 0
/** A chain that is a line of its own: it has a direction, and holds on its ends. */
export const CLEAN = 1
/** A piece of a ragged line. */
export const RAGGED = 2

export interface LineScale {
  readonly kind: Uint8Array             // per chain: SPECK, CLEAN or RAGGED
  readonly clean: Uint8Array            // per model vertex: 1 = on a clean chain
}

/** `spacing` is the side of a square at each vertex of the model, model units. */
export function lineScale(source: PreparedSource, lines: Lines, spacing: ArrayLike<number>, scale = 1): LineScale {
  const P = source.positions, { chainStart, chainVertices } = lines, chains = lines.chainClosed.length
  const kind = new Uint8Array(chains), clean = new Uint8Array(source.vertexCount)
  const sizeAt = (v: number): number => (spacing[v] > 0 ? spacing[v] * scale : 0)

  // Every chain: how long it is in sides of a square, and which lines it hangs together with.
  const sides = new Float64Array(chains), groups = new Groups(source.vertexCount)
  for (let c = 0; c < chains; c++) {
    const from = chainStart[c], entries = chainStart[c + 1] - from
    for (let s = 0, parts = lines.chainClosed[c] ? entries : entries - 1; s < parts; s++) {
      const a = chainVertices[from + s], b = chainVertices[from + ((s + 1) % entries)]
      const h = (sizeAt(a) + sizeAt(b)) / 2
      if (h > 0) sides[c] += Math.hypot(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]) / h
      groups.join(a, b)
    }
  }
  // The box of each group of lines, and the mean side of a square on it.
  const boxes = new Map<number, Float64Array>()
  for (let j = 0; j < chainVertices.length; j++) {
    const v = chainVertices[j], g = groups.find(v)
    let box = boxes.get(g)
    if (!box) boxes.set(g, box = Float64Array.of(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0, 0))
    for (let x = 0; x < 3; x++) {
      if (P[v * 3 + x] < box[x]) box[x] = P[v * 3 + x]
      if (P[v * 3 + x] > box[3 + x]) box[3 + x] = P[v * 3 + x]
    }
    box[6] += sizeAt(v); box[7]++
  }
  for (let c = 0; c < chains; c++) {
    if (chainStart[c + 1] === chainStart[c]) continue
    const box = boxes.get(groups.find(chainVertices[chainStart[c]]))
    if (!box || !(box[6] > 0)) continue
    if (Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) < (LINE.SPECK * box[6]) / box[7]) continue
    kind[c] = sides[c] < LINE.SHORT ? RAGGED : CLEAN
    if (kind[c] === CLEAN) for (let j = chainStart[c]; j < chainStart[c + 1]; j++) clean[chainVertices[j]] = 1
  }
  return { kind, clean }
}
