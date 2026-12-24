// The plan (docs/DESIGN.md, section 2.2): where every sphere of the film goes, and what is on each of its sides, for
// the whole model at once and before the first sphere is put. The film cannot run out of room and no row of squares
// has to end, because the squares are laid over the model as one lattice first:
//
//   1. a mesh of the model's surface with a few triangles per square, with edges along the hard lines (here);
//   2. a direction on every triangle, as smooth as it can be at the size of a square (planfield.ts);
//   3. the lattice, turned and moved by whole squares wherever it meets itself again (plangrid.ts);
//   4. a place for every square of the lattice, with what is on its sides (places.ts).
//
// Steps 2 and 3 are after AutoRemesher (github.com/huxingyi/autoremesher, MIT).
import { SurfaceHit } from '../source'
import { Cloud, K, KIND, type RunContext } from './contract'
import { readCross } from './cross'
import { PointGrid } from './grid'
import { CLEAN, lineScale } from './linescale'
import { flawsOf, placesOf, tidy, type Places } from './places'
import { next3, planField, planMesh, prev3 } from './planfield'
import { netPlaces } from './netplan'
import { planGrid, planSizes } from './plangrid'
import { triangulate } from './triangulate'

export const PLAN = {
  FINE: 3,               // vertices of the plan mesh per square,
  LEAST: 3000,           // but no fewer than this
  MOST: 90000,           // and no more
  STEP: 0.5,             // of a side: how far apart the vertices along a hard line are
  CLEAR: 0.3,            // of a side: no other vertex this near to one of those
  CROWDED: 2,            // vertices along hard lines per square, at most: two are half of all the sides
  FIRM: 100,             // how firmly a triangle at a hard line is turned along it
  SIZES: [1, 1.02, 0.98, 1.04, 0.96, 1.07, 0.93, 1.1, 0.9],   // squares to a side of the asked size: what is tried
  CORNER: 0.6,           // of a side: a knot on a hard line this near to a corner of the model is on it
} as const

export interface Plan extends Places {
  /** xyz per knot: where it is held, on a hard line of the model or at its end; NaN for a knot that is free. */
  held: Float64Array
  /** Vertices that the directions turn around, triangles that the lattice turns over, and squares that do not close. */
  counts: { turned: number; over: number; flaws: number }
}

/** Yields the name of its stage before every step that takes long. */
export function* buildPlan(ctx: RunContext, stage: string, log: ((text: string) => void) | null = null): Generator<string, Plan> {
  const { source, field, candidates, lines, rank, targetCount } = ctx
  const side = Math.min(Math.sqrt(source.area / targetCount), K.SIZE_CAP * source.diagonal)
  const clock = (): string => { const t = performance.now(), ms = Math.round(t - last); last = t; return `${ms} ms` }
  let last = performance.now()

  // ---- The vertices of the plan mesh: along the clean hard lines at even steps, and elsewhere vertices of the model.
  yield stage
  const P = source.positions, { edges } = source
  const spacing = new Float32Array(source.vertexCount).fill(side), scaled = lineScale(source, lines, spacing)
  const pos: number[] = [], nor: number[] = [], kind: number[] = [], edge: number[] = [], along: number[] = [], vertex: number[] = []
  const rowOf = new Map<number, number>(), pairs = new Set<string>(), held: number[] = []      // held: model edges, on a clean line
  const corner = (v: number): number => {
    const known = rowOf.get(v)
    if (known !== undefined) return known
    rowOf.set(v, kind.length)
    pos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); nor.push(source.vertexNormals[v * 3], source.vertexNormals[v * 3 + 1], source.vertexNormals[v * 3 + 2])
    kind.push(KIND.CORNER); edge.push(-1); along.push(0); vertex.push(v)
    return kind.length - 1
  }
  const pair = (a: number, b: number): void => { if (a !== b) pairs.add(a < b ? `${a},${b}` : `${b},${a}`) }
  const onLine = new Uint8Array(source.vertexCount)
  for (let c = 0; c < lines.chainClosed.length; c++) {
    if (scaled.kind[c] !== CLEAN) continue
    const from = lines.chainStart[c], entries = lines.chainStart[c + 1] - from, closed = lines.chainClosed[c] === 1, parts = closed ? entries : entries - 1
    if (parts < 1) continue
    const sum = new Float64Array(parts + 1), V = lines.chainVertices
    for (let s = 0; s < parts; s++) {
      const a = V[from + s] * 3, b = V[from + ((s + 1) % entries)] * 3
      sum[s + 1] = sum[s] + Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2])
      held.push(lines.chainEdges[from + s])
    }
    for (let s = 0; s < entries; s++) onLine[V[from + s]] = 1
    const total = sum[parts], steps = Math.max(closed ? 6 : 1, Math.round(total / (PLAN.STEP * side)))
    if (!(total > 0)) continue
    let first = -1, before = -1
    if (!closed) first = before = corner(V[from])
    for (let k = closed ? 0 : 1, s = 0; k < steps; k++) {
      const want = (k * total) / steps
      while (s < parts - 1 && sum[s + 1] < want) s++
      const t = sum[s + 1] > sum[s] ? Math.min(1, Math.max(0, (want - sum[s]) / (sum[s + 1] - sum[s]))) : 0
      const a = V[from + s], b = V[from + ((s + 1) % entries)], e = lines.chainEdges[from + s]
      let nx = 0, ny = 0, nz = 0
      for (let q = 0; q < 2; q++) { const f = edges.triangles[e * 2 + q]; if (f >= 0) { nx += source.faceNormals[f * 3]; ny += source.faceNormals[f * 3 + 1]; nz += source.faceNormals[f * 3 + 2] } }
      const l = Math.hypot(nx, ny, nz) || 1
      pos.push(P[a * 3] + t * (P[b * 3] - P[a * 3]), P[a * 3 + 1] + t * (P[b * 3 + 1] - P[a * 3 + 1]), P[a * 3 + 2] + t * (P[b * 3 + 2] - P[a * 3 + 2]))
      nor.push(nx / l, ny / l, nz / l); kind.push(KIND.LINE); edge.push(e); along.push(a === edges.vertices[e * 2] ? t : 1 - t); vertex.push(-1)
      const row = kind.length - 1
      if (first < 0) first = row
      if (before >= 0) pair(before, row)
      before = row
    }
    pair(before, closed ? first : corner(V[from + entries - 1]))
  }
  // Lines that take up more than the squares have sides are not the hard edges of a shape: the model is rough all over,
  // or made of flat facets as large as the squares. Squares cannot keep to them, so there are none.
  if (kind.length > PLAN.CROWDED * targetCount) {
    log?.(`${kind.length} vertices on hard lines for ${targetCount} squares: left out`)
    for (const list of [pos, nor, kind, edge, along, vertex, held]) list.length = 0
    rowOf.clear(); pairs.clear(); onLine.fill(0)
  }
  const H = kind.length, near = new PointGrid(), clear = PLAN.CLEAR * side
  near.build(pos, H, Math.max(clear, 1e-12))
  const want = Math.min(candidates.count, Math.max(PLAN.LEAST, Math.min(PLAN.MOST, PLAN.FINE * targetCount))), taken: number[] = []
  for (let v = 0; v < candidates.count; v++) {
    if (rank[v] >= want || (v < source.vertexCount && onLine[v])) continue
    const x = candidates.positions[v * 3], y = candidates.positions[v * 3 + 1], z = candidates.positions[v * 3 + 2]
    let free = true
    if (H > 0) near.around(x, y, z, clear, r => {
      if (Math.hypot(pos[r * 3] - x, pos[r * 3 + 1] - y, pos[r * 3 + 2] - z) < clear) { free = false; return true }
      return false
    })
    if (free) taken.push(v)
  }
  const cloud = new Cloud(), hit = new SurfaceHit()
  cloud.resize(H + taken.length)
  for (let i = 0; i < cloud.count; i++) {
    const o = i * 3, v = i < H ? -1 : taken[i - H]
    for (let k = 0; k < 3; k++) {
      cloud.positions[o + k] = v < 0 ? pos[o + k] : candidates.positions[v * 3 + k]
      cloud.normals[o + k] = v < 0 ? nor[o + k] : candidates.normals[v * 3 + k]
    }
    cloud.origins[i] = v < 0 ? 0xffffffff : v
    cloud.sizes[i] = side
    cloud.kinds[i] = v < 0 ? kind[i] : KIND.FREE
    cloud.lineEdge[i] = v < 0 ? edge[i] : -1; cloud.lineAt[i] = v < 0 ? along[i] : 0; cloud.lineVertex[i] = v < 0 ? vertex[i] : -1
    field.closest(cloud.positions[o], cloud.positions[o + 1], cloud.positions[o + 2], hit)
    cloud.triangles[i] = hit.triangle
  }
  const steps = triangulate(ctx, cloud)
  let made = steps.next()
  while (!made.done) made = steps.next()
  const work = made.value

  // ---- Without what the steps left empty.
  const number = new Int32Array(work.vertices).fill(-1), tv: number[] = [], xyz: number[] = [], row: number[] = []
  for (let t = 0; t < work.triangles; t++) {
    if (work.tv[t * 3] < 0) continue
    for (let k = 0; k < 3; k++) {
      const v = work.tv[t * 3 + k]
      if (number[v] < 0) { number[v] = row.length; row.push(work.row[v]); xyz.push(work.pos[v * 3], work.pos[v * 3 + 1], work.pos[v * 3 + 2]) }
      tv.push(number[v])
    }
  }
  const m = planMesh(Int32Array.from(tv), Float64Array.from(xyz)), hard = new Uint8Array(m.T * 3)
  let lined = 0
  for (let c = 0; c < m.T * 3; c++) {
    const a = row[m.tv[next3(c)]], b = row[m.tv[prev3(c)]]
    if (m.op[c] < 0 || (a >= 0 && b >= 0 && a < H && b < H && pairs.has(a < b ? `${a},${b}` : `${b},${a}`))) { hard[c] = 1; lined++ }
  }
  log?.(`plan mesh ${m.V} vertices ${m.T} triangles, ${H} on hard lines, ${lined} corners at them, ${clock()}`)

  // ---- The directions: read from the model, and along the hard lines on the triangles at them.
  yield stage
  const guide = new Float64Array(m.T * 3), firm = new Float32Array(m.T)
  for (let t = 0; t < m.T; t++) {
    const o = t * 3, a = m.tv[o] * 3, b = m.tv[o + 1] * 3, c = m.tv[o + 2] * 3
    let line = -1
    for (let k = 0; k < 3; k++) if (hard[o + k]) line = o + k
    if (line >= 0) {
      const p = m.tv[next3(line)] * 3, q = m.tv[prev3(line)] * 3, l = Math.hypot(m.pos[q] - m.pos[p], m.pos[q + 1] - m.pos[p + 1], m.pos[q + 2] - m.pos[p + 2]) || 1
      for (let k = 0; k < 3; k++) guide[o + k] = (m.pos[q + k] - m.pos[p + k]) / l
      firm[t] = PLAN.FIRM
      continue
    }
    field.closest((m.pos[a] + m.pos[b] + m.pos[c]) / 3, (m.pos[a + 1] + m.pos[b + 1] + m.pos[c + 1]) / 3, (m.pos[a + 2] + m.pos[b + 2] + m.pos[c + 2]) / 3, hit)
    readCross(field, ctx.cross, hit, m.normal[o], m.normal[o + 1], m.normal[o + 2], guide, o)
  }
  const directions = planField(m, guide, side, firm)
  log?.(`directions turned around ${JSON.stringify(directions.counts)}, ${clock()}`)
  const sizes = planSizes(m, directions, side)
  log?.(`sizes ${clock()}`)
  yield stage
  const lay = planGrid(m, directions, sizes, lined > 0 ? hard : null, log)
  log?.(`grid ${clock()}`)
  // The density is a target. The lattice is laid with squares of the size that it asks for, and if they do not close
  // everywhere, a little larger and smaller ones are tried: around a thin part there may be room for three squares and
  // not for two and a half. The first that closes is taken, or the one with the fewest flaws.
  let places: Places | null = null, over = 0, fewest = Infinity
  if (lay) for (const times of PLAN.SIZES) {
    yield stage
    const grid = lay(times), found = tidy(placesOf(m, grid, hard)), flaws = flawsOf(found.count, found.link, found.knot, found.knots)
    log?.(`size 1/${times}: ${found.count} places, ${flaws} flaws, ${clock()}`)
    if (flaws < fewest) { places = found; over = grid.over; fewest = flaws }
    if (flaws === 0) break
  }
  if (!places) {
    places = yield* netPlaces(ctx, stage, log)
    fewest = flawsOf(places.count, places.link, places.knot, places.knots)
    log?.(`no lattice: ${places.count} places from the surface, ${fewest} flaws, ${clock()}`)
  }

  // ---- The knots on the hard lines: each on the line of the model itself, or on its corner.
  const holdAt = new Float64Array(places.knots * 3).fill(NaN)
  for (let e = 0; e < edges.count; e++) if (edges.triangles[e * 2 + 1] < 0) held.push(e)
  if (held.length > 0) {
    // Points along the lines, close enough together that the edge nearest to a knot has one near it.
    const points: number[] = [], edgeAt: number[] = []
    for (const e of held) {
      const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3, n = Math.max(1, Math.ceil(Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]) / (0.5 * side)))
      for (let k = 0; k <= n; k++) { for (let q = 0; q < 3; q++) points.push(P[a + q] + (k / n) * (P[b + q] - P[a + q])); edgeAt.push(e) }
    }
    const net = new PointGrid(), corners = [...rowOf.keys()]
    net.build(points, edgeAt.length, side)
    for (let k = 0; k < places.knots; k++) {
      if (!places.onLine[k]) continue
      const x = places.knotAt[k * 3], y = places.knotAt[k * 3 + 1], z = places.knotAt[k * 3 + 2]
      let best = 1.5 * side
      const seen = new Set<number>()
      net.around(x, y, z, 1.5 * side, r => {
        const e = edgeAt[r]
        if (seen.has(e)) return
        seen.add(e)
        const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3, ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2]
        const t = Math.min(1, Math.max(0, ((x - P[a]) * ex + (y - P[a + 1]) * ey + (z - P[a + 2]) * ez) / Math.max(ex * ex + ey * ey + ez * ez, 1e-300)))
        const d = Math.hypot(P[a] + t * ex - x, P[a + 1] + t * ey - y, P[a + 2] + t * ez - z)
        if (d < best) { best = d; holdAt[k * 3] = P[a] + t * ex; holdAt[k * 3 + 1] = P[a + 1] + t * ey; holdAt[k * 3 + 2] = P[a + 2] + t * ez }
      })
    }
    // A corner of the model takes the knot nearest to it.
    for (const v of corners) {
      let best = PLAN.CORNER * side, which = -1
      for (let k = 0; k < places.knots; k++) {
        if (!places.onLine[k]) continue
        const d = Math.hypot(places.knotAt[k * 3] - P[v * 3], places.knotAt[k * 3 + 1] - P[v * 3 + 1], places.knotAt[k * 3 + 2] - P[v * 3 + 2])
        if (d < best) { best = d; which = k }
      }
      if (which >= 0) for (let q = 0; q < 3; q++) holdAt[which * 3 + q] = P[v * 3 + q]
    }
  }
  return { ...places, held: holdAt, counts: { turned: directions.counts.left, over, flaws: fewest } }
}
