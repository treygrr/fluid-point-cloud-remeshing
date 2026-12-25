// Quads that are folded over in the new mesh are smoothed out: their vertices, and those around them, go to the middle of
// their neighbours, on the surface, until none faces against the model. What is held stays, and so does all else.
import { SurfaceHit } from '../source'
import type { Snapshot } from '../types'
import type { RunContext } from './contract'
import { foldedQuads } from './measure'

const ROUNDS = 30, RINGS = 2

/** Changes the mesh where that leaves fewer quads folded. `held`: the vertices that stay where they are. */
export function unfold({ field }: RunContext, mesh: Snapshot, held: (vertex: number) => boolean): void {
  const { points: p, normals: n, quads: q } = mesh, bad = foldedQuads(mesh)
  if (bad.length === 0) return
  // The vertices around, ring by ring, with the quads that change with them.
  const near = new Set<number>()
  for (const f of bad) for (let k = 0; k < 4; k++) near.add(q[f * 4 + k])
  let own: number[] = []
  for (let ring = 0; ring <= RINGS; ring++) {
    own = []
    for (let c = 0; c < q.length; c += 4) if (near.has(q[c]) || near.has(q[c + 1]) || near.has(q[c + 2]) || near.has(q[c + 3])) own.push(q[c], q[c + 1], q[c + 2], q[c + 3])
    if (ring < RINGS) for (const v of own) near.add(v)
  }
  const next = new Map<number, Set<number>>(), sides = new Map<string, number>()
  for (let c = 0; c < own.length; c++) {
    const a = own[c], b = own[(c & ~3) + ((c + 1) & 3)], key = a < b ? `${a},${b}` : `${b},${a}`
    sides.set(key, (sides.get(key) ?? 0) + 1)
    for (const [v, w] of [[a, b], [b, a]]) if (near.has(v)) next.set(v, (next.get(v) ?? new Set()).add(w))
  }
  const free = [...near].filter(v => !held(v) && [...next.get(v)!].every(w => sides.get(v < w ? `${v},${w}` : `${w},${v}`) === 2))
  const part = { points: p, normals: n, quads: Uint32Array.from(own) }, hit = new SurfaceHit()
  const copy = (): Float64Array => Float64Array.from(free.flatMap(v => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2], n[v * 3], n[v * 3 + 1], n[v * 3 + 2]]))
  let best = copy(), least = foldedQuads(part).length
  for (let round = 0; round < ROUNDS && least > 0; round++) {
    for (const v of free) {
      const around = next.get(v)!, o = v * 3
      let x = 0, y = 0, z = 0
      for (const w of around) { x += p[w * 3]; y += p[w * 3 + 1]; z += p[w * 3 + 2] }
      field.closestFacing(x / around.size, y / around.size, z / around.size, n[o], n[o + 1], n[o + 2], hit)
      p[o] = hit.x; p[o + 1] = hit.y; p[o + 2] = hit.z; n[o] = hit.nx; n[o + 1] = hit.ny; n[o + 2] = hit.nz
    }
    const folded = foldedQuads(part).length
    if (folded < least) { least = folded; best = copy() }
  }
  free.forEach((v, i) => { for (let k = 0; k < 3; k++) { p[v * 3 + k] = best[i * 6 + k]; n[v * 3 + k] = best[i * 6 + 3 + k] } })
}
