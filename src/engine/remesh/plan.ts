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
import { LO, tracksOf } from './loops'
import { flawsOf, pinchedOf, placesOf, tidy, type Places } from './places'
import { next3, planField, planMesh, prev3 } from './planfield'
import { netPlaces } from './netplan'
import { planGrid, planSizes } from './plangrid'
import { triangulate } from './triangulate'
import { cutEdge } from '../symmetry'

export const PLAN = {
  FINE: 3,               // vertices of the plan mesh per square,
  LEAST: 3000,           // but no fewer than this
  MOST: 90000,           // and no more
  STEP: 0.5,             // of a side: how far apart the vertices along a hard line are
  CLEAR: 0.3,            // of a side: no other vertex this near to one of those
  CROWDED: 2,            // vertices along hard lines per square, at most: two are half of all the sides
  FIRM: 100,             // how firmly a triangle at a hard line is turned along it
  SIZES: [1, 1.02, 0.98, 1.04, 0.96, 1.07, 0.93, 1.1, 0.9],   // squares to a side of the asked size: what is tried
  /** The same with loops, where fewer of them close: all are looked at, and the best that closes is taken. */
  LOOPED: [1, 1.02, 0.98, 1.04, 0.96, 1.06, 0.94, 1.08, 0.92, 1.1, 0.9, 1.12, 1.15, 1.18, 1.21, 1.25],
  NEAR: 0.2,             // so near to the asked number of squares, as a share of it, no other way is looked at,
  MISSED: 200,           // what a share of the model that no square is near to counts, beside how far off the squares are
  SPIKE: 0.1,            // and what a spike does
  SURE: 2,               // or after so many ways, if there are spikes
  /** Ways to lay the directions, tried one after another while the lattice does not close: how many sides apart opposite
   *  turns are taken away, and how far around a loop and how firmly the squares are turned along it. */
  WAYS: [{ pair: 8, band: 3.5, firm: 2 }, { pair: 12, band: 2.5, firm: 1 }, { pair: 6, band: 5, firm: 4 }, { pair: 16, band: 1.5, firm: 0.5 }],
  BROKEN: 4,             // with more flaws than this the mesh is worse than one without the loops
  FIRST: 4,              // so many of the sizes are tried in every way, and the others in the best of them
  TO_CUT: 12,            // sides: how far from a border of the model the squares that end on it may end
  CORNER: 0.6,           // of a side: a knot on a hard line this near to a corner of the model is on it
} as const

export interface Plan extends Places {
  /** xyz per knot: where it is held, on a hard line of the model or at its end; NaN for a knot that is free. */
  held: Float64Array
  /** Vertices that the directions turn around, triangles that the lattice turns over, and squares that do not close. */
  counts: { turned: number; over: number; flaws: number }
  /** The names of the loops that the squares go along. */
  loops: string[]
}

/** Yields the name of its stage before every step that takes long. `fewer`: a loop has been left out already. */
export function* buildPlan(ctx: RunContext, stage: string, log: ((text: string) => void) | null = null, fewer = false): Generator<string, Plan> {
  const { source, field, candidates, lines, rank, targetCount, mirror } = ctx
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
  // The loops, and the cut of a half model. A hard line that runs beside a loop makes way for it.
  const tracks = tracksOf(ctx, side, log), middle = mirror ? Math.fround(mirror.at) : 0
  const isCut = (e: number): boolean => mirror != null && cutEdge(source, e, mirror.axis, middle)
  const byTrack = new PointGrid(), trackPoints = tracks.flatMap(track => [...track.points])
  if (trackPoints.length > 0) byTrack.build(trackPoints, trackPoints.length / 3, side)
  const besideLoop = (c: number): boolean => {
    let near = 0, around = 0, long = 0
    const from = lines.chainStart[c], all = lines.chainStart[c + 1] - from
    for (let j = from; j < from + all; j++) {
      const v = lines.chainVertices[j] * 3
      let close = LO.AROUND * side
      byTrack.around(P[v], P[v + 1], P[v + 2], close, k => {
        close = Math.min(close, Math.hypot(trackPoints[k * 3] - P[v], trackPoints[k * 3 + 1] - P[v + 1], trackPoints[k * 3 + 2] - P[v + 2]))
        return close < LO.CLOSE * side
      })
      if (close < LO.CLOSE * side) near++
      if (close < LO.AROUND * side) around++
      if (j > from) { const w = lines.chainVertices[j - 1] * 3; long += Math.hypot(P[v] - P[w], P[v + 1] - P[w + 1], P[v + 2] - P[w + 2]) }
    }
    return near > 0.3 * all || (around > 0 && long < LO.SHORT * side)
  }
  for (let c = 0; c < lines.chainClosed.length; c++) {
    const cut = lines.chainEdges.length > lines.chainStart[c] && isCut(lines.chainEdges[lines.chainStart[c]])
    if (!cut && (scaled.kind[c] !== CLEAN || (tracks.length > 0 && besideLoop(c)))) continue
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
  // The loops: rows at the same steps, on the surface. Where one ends on the cut, it ends on a row of the cut.
  const loopRow: number[] = [], between: number[] = [], lineRows = kind.length
  for (const track of tracks) {
    const steps = Math.max(track.closed ? 8 : 2, Math.round((track.count * LO.DENSE) / PLAN.STEP)), last = track.closed ? track.count : track.count - 1
    let first = -1, before = -1
    for (let k = 0; k < (track.closed ? steps : steps + 1); k++) {
      const i = Math.round((k * last) / steps) * 3
      let row = -1
      if (!track.closed && mirror && (k === 0 || k === steps)) {
        let close = 0.6 * side
        for (let r = 0; r < lineRows; r++) {
          if (pos[r * 3 + mirror.axis] !== middle) continue
          const d = Math.hypot(pos[r * 3] - track.points[i], pos[r * 3 + 1] - track.points[i + 1], pos[r * 3 + 2] - track.points[i + 2])
          if (d < close) { close = d; row = r }
        }
      }
      if (row < 0) {
        row = kind.length
        pos.push(track.points[i], track.points[i + 1], track.points[i + 2]); nor.push(track.normals[i], track.normals[i + 1], track.normals[i + 2])
        kind.push(KIND.FREE); edge.push(-1); along.push(0); vertex.push(-1)
      }
      loopRow.push(row)
      if (before >= 0) { pair(before, row); for (let q = 0; q < 3; q++) between.push((pos[before * 3 + q] + pos[row * 3 + q]) / 2) }
      if (first < 0) first = row
      before = row
    }
    if (track.closed) { pair(before, first); for (let q = 0; q < 3; q++) between.push((pos[before * 3 + q] + pos[first * 3 + q]) / 2) }
  }
  const H = kind.length, near = new PointGrid(), clear = PLAN.CLEAR * side
  // Nothing between two rows of a loop either: then an edge of the plan mesh runs from one to the next.
  const clearOf = [...pos, ...between], clearing = clearOf.length / 3
  near.build(clearOf, clearing, Math.max(clear, 1e-12))
  const want = Math.min(candidates.count, Math.max(PLAN.LEAST, Math.min(PLAN.MOST, PLAN.FINE * targetCount))), taken: number[] = []
  for (let v = 0; v < candidates.count; v++) {
    if (rank[v] >= want || (v < source.vertexCount && onLine[v])) continue
    const x = candidates.positions[v * 3], y = candidates.positions[v * 3 + 1], z = candidates.positions[v * 3 + 2]
    let free = true
    if (clearing > 0) near.around(x, y, z, clear, r => {
      if (Math.hypot(clearOf[r * 3] - x, clearOf[r * 3 + 1] - y, clearOf[r * 3 + 2] - z) < clear) { free = false; return true }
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
  const guide = new Float64Array(m.T * 3), firm = new Float32Array(m.T), toLoop = new Float32Array(m.T).fill(-1)     // sides
  const beside = new Float64Array(m.T * 3)                     // the way of the loop that is near
  const wall = new Uint8Array(m.V), looped = new Uint8Array(H)
  for (const r of loopRow) looped[r] = 1
  for (let v = 0; v < m.V; v++) if (row[v] >= 0 && row[v] < H && looped[row[v]]) wall[v] = 1
  if (tracks.length > 0) {
    let wanted = 0, there = 0
    const has = new Set<string>()
    for (let c = 0; c < m.T * 3; c++) { const a = row[m.tv[next3(c)]], b = row[m.tv[prev3(c)]]; if (a >= 0 && b >= 0 && a < H && b < H) has.add(a < b ? `${a},${b}` : `${b},${a}`) }
    for (const key of pairs) { const [a, b] = key.split(',').map(Number); if (looped[a] && looped[b]) { wanted++; if (has.has(key)) there++ } }
    log?.(`loops ${tracks.map(track => track.name).join(', ')}: ${there} of ${wanted} edges in the plan mesh`)
  }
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
    if (tracks.length === 0) continue
    // Near a loop: along it, the nearer the firmer.
    const x = (m.pos[a] + m.pos[b] + m.pos[c]) / 3, y = (m.pos[a + 1] + m.pos[b + 1] + m.pos[c + 1]) / 3, z = (m.pos[a + 2] + m.pos[b + 2] + m.pos[c + 2]) / 3
    let close = Math.max(...PLAN.WAYS.map(way => way.band)) * side, at = -1
    byTrack.around(x, y, z, close, k => {
      const d = Math.hypot(trackPoints[k * 3] - x, trackPoints[k * 3 + 1] - y, trackPoints[k * 3 + 2] - z)
      if (d < close) { close = d; at = k }
      return false
    })
    if (at < 0) continue
    let from = 0, track = tracks[0]
    for (const each of tracks) { if (at < from + each.count) { track = each; break } from += each.count }
    const i = at - from, n = track.count, p = track.closed ? (i + n - 2) % n : Math.max(0, i - 2), q = track.closed ? (i + 2) % n : Math.min(n - 1, i + 2)
    if (m.normal[o] * track.normals[i * 3] + m.normal[o + 1] * track.normals[i * 3 + 1] + m.normal[o + 2] * track.normals[i * 3 + 2] < 0) continue
    const l = Math.hypot(track.points[q * 3] - track.points[p * 3], track.points[q * 3 + 1] - track.points[p * 3 + 1], track.points[q * 3 + 2] - track.points[p * 3 + 2])
    if (!(l > 0)) continue
    for (let k = 0; k < 3; k++) beside[o + k] = (track.points[q * 3 + k] - track.points[p * 3 + k]) / l
    toLoop[t] = close / side
  }
  // The density is a target. The lattice is laid with squares of the size that it asks for, and if they do not close
  // everywhere, a little larger and smaller ones are tried: around a thin part there may be room for three squares and
  // not for two and a half. Then the same with the directions laid in other ways. The first that closes is taken,
  // or the one with the fewest flaws. With loops not the first: on a face, where it is seen most, it is the one whose
  // squares lie best on the surface and leave nothing of it out, with few spikes and about as many squares as asked for.
  let places: Places | null = null, over = 0, fewest = Infinity, spikes = Infinity, turned = 0, cost = Infinity
  const looping = tracks.length > 0, asIs = (next: Places): number => Math.abs(Math.log(next.count / targetCount))
  const lays: ({ lay: NonNullable<ReturnType<typeof planGrid>>; left: number } | null)[] = []
  let best = 0
  search: for (const round of [0, 1]) for (const w of round === 0 ? PLAN.WAYS.keys() : new Set([best, 0])) {
    if (round === 1 && (looping || fewest === 0)) break
    const sizesTried = looping ? PLAN.LOOPED : round === 0 ? PLAN.SIZES.slice(0, PLAN.FIRST) : PLAN.SIZES.slice(PLAN.FIRST)
    if (lays[w] === undefined) {
      yield stage
      const way = PLAN.WAYS[w], turnedTo = guide.slice(), held = firm.slice()
      for (let t = 0; t < m.T; t++) {
        if (toLoop[t] < 0 || toLoop[t] >= way.band) continue
        for (let k = 0; k < 3; k++) turnedTo[t * 3 + k] = beside[t * 3 + k]
        held[t] = way.firm * (1 - toLoop[t] / way.band)
      }
      const directions = planField(m, turnedTo, side, held, wall, way.pair)
      log?.(`way ${w}: directions turned around ${JSON.stringify(directions.counts)}, ${clock()}`)
      const sizes = planSizes(m, directions, side)
      yield stage
      const lay = planGrid(m, directions, sizes, lined > 0 ? hard : null, log)
      lays[w] = lay && { lay, left: directions.counts.left }
      log?.(`grid ${clock()}`)
    }
    const found = lays[w]
    if (!found) continue
    for (const times of sizesTried) {
      yield stage
      const grid = found.lay(times), next = tidy(placesOf(m, grid, hard)), flaws = flawsOf(next.count, next.link, next.knot, next.knots), pinched = pinchedOf(next)
      log?.(`way ${w} size 1/${times}: ${next.count} places, ${flaws} flaws, ${pinched} pinched, ${clock()}`)
      // How far off it is, for the size of its squares, and what of the model it leaves out: the rim of an ear.
      const costs = looping && flaws === 0
        ? offSurface(next, field, side) * Math.sqrt(next.count / targetCount) * (1 + PLAN.MISSED * missedShare(next, source, side)) * (1 + 2 * asIs(next)) * (1 + PLAN.SPIKE * pinched)
        : Infinity
      if (flaws < fewest || (flaws === fewest && (flaws === 0 && looping ? costs < cost : pinched < spikes))) {
        places = next; over = grid.over; fewest = flaws; spikes = pinched; turned = found.left; best = w; cost = costs
      }
      if (flaws === 0 && !looping) break search
    }
    if (looping && places && fewest === 0 && (spikes === 0 || w + 1 >= PLAN.SURE) && asIs(places) < PLAN.NEAR) break search
  }
  if (!places) {
    places = yield* netPlaces(ctx, stage, log)
    fewest = flawsOf(places.count, places.link, places.knot, places.knots)
    log?.(`no lattice: ${places.count} places from the surface, ${fewest} flaws, ${clock()}`)
  }

  // Loops that cannot all be kept: once more without the one that matters least, if that closes better. And without the
  // next one too while it is far from closing.
  if (fewest > 0 && looping && (!fewer || fewest > PLAN.BROKEN)) {
    // Of a pair both go.
    const kindOf = (name: string): string => name.split(' ').pop()!, last = kindOf(tracks[tracks.length - 1].name)
    log?.(`without the loop ${last}`)
    const plan = yield* buildPlan({ ...ctx, loops: ctx.loops?.filter(loop => kindOf(loop.name) !== last) }, stage, log, true)
    if (plan.counts.flaws < fewest) return plan
  }

  // ---- The knots on the hard lines, on the loops and on the cut: each on that line itself, or on a corner of the model.
  // A knot on the cut keeps to the cut and no other does, so that the two halves fit.
  const holdAt = new Float64Array(places.knots * 3).fill(NaN), onCut = new Uint8Array(places.knots)
  for (let e = 0; e < edges.count; e++) if (edges.triangles[e * 2 + 1] < 0) held.push(e)
  const ends: number[] = [], ofCut: number[] = []               // xyz of both ends per piece of a line, and whether it is of the cut
  for (const e of held) { for (let k = 0; k < 2; k++) for (let q = 0; q < 3; q++) ends.push(P[edges.vertices[e * 2 + k] * 3 + q]); ofCut.push(isCut(e) ? 1 : 0) }
  for (const track of tracks) for (let i = 0; i < (track.closed ? track.count : track.count - 1); i++) {
    for (const j of [i, (i + 1) % track.count]) ends.push(track.points[j * 3], track.points[j * 3 + 1], track.points[j * 3 + 2])
    ofCut.push(0)
  }
  if (ofCut.length > 0) {
    // Points along the lines, close enough together that the piece nearest to a knot has one near it.
    const points: number[] = [], pieceAt: number[] = []
    for (let e = 0; e < ofCut.length; e++) {
      const o = e * 6, n = Math.max(1, Math.ceil(Math.hypot(ends[o + 3] - ends[o], ends[o + 4] - ends[o + 1], ends[o + 5] - ends[o + 2]) / (0.5 * side)))
      for (let k = 0; k <= n; k++) { for (let q = 0; q < 3; q++) points.push(ends[o + q] + (k / n) * (ends[o + 3 + q] - ends[o + q])); pieceAt.push(e) }
    }
    const net = new PointGrid(), corners = [...rowOf.keys()]
    net.build(points, pieceAt.length, side)
    // Where the squares end, they end on the cut, or on a border that the model has itself: on the nearer of the two.
    if (mirror) for (let a = 0; a < places.count * 4; a++) {
      if (places.link[a] !== -2) continue
      for (const k of [places.knot[(a & ~3) + ((a + 3) & 3)], places.knot[a]]) {
        const x = places.knotAt[k * 3], y = places.knotAt[k * 3 + 1], z = places.knotAt[k * 3 + 2]
        let best = PLAN.TO_CUT * side
        net.around(x, y, z, best, r => {
          if (pieceAt[r] >= held.length || edges.uses[held[pieceAt[r]]] !== 1) return
          const d = Math.hypot(points[r * 3] - x, points[r * 3 + 1] - y, points[r * 3 + 2] - z)
          if (d < best) { best = d; onCut[k] = ofCut[pieceAt[r]] }
        })
      }
    }
    for (let k = 0; k < places.knots; k++) {
      if (!places.onLine[k]) continue
      const x = places.knotAt[k * 3], y = places.knotAt[k * 3 + 1], z = places.knotAt[k * 3 + 2]
      let best = 1.5 * side
      const seen = new Set<number>()
      net.around(x, y, z, 1.5 * side, r => {
        const e = pieceAt[r], o = e * 6
        if (seen.has(e) || ofCut[e] !== onCut[k]) return
        seen.add(e)
        const ex = ends[o + 3] - ends[o], ey = ends[o + 4] - ends[o + 1], ez = ends[o + 5] - ends[o + 2]
        const t = Math.min(1, Math.max(0, ((x - ends[o]) * ex + (y - ends[o + 1]) * ey + (z - ends[o + 2]) * ez) / Math.max(ex * ex + ey * ey + ez * ez, 1e-300)))
        const d = Math.hypot(ends[o] + t * ex - x, ends[o + 1] + t * ey - y, ends[o + 2] + t * ez - z)
        if (d < best) { best = d; holdAt[k * 3] = ends[o] + t * ex; holdAt[k * 3 + 1] = ends[o + 1] + t * ey; holdAt[k * 3 + 2] = ends[o + 2] + t * ez }
      })
      if (onCut[k] && Number.isNaN(holdAt[k * 3])) holdAt.set([x, y, z], k * 3)
      if (onCut[k]) holdAt[k * 3 + mirror!.axis] = middle
    }
    // A corner of the model takes the knot nearest to it.
    for (const v of corners) {
      const cut = mirror && P[v * 3 + mirror.axis] === middle ? 1 : 0
      let best = PLAN.CORNER * side, which = -1
      for (let k = 0; k < places.knots; k++) {
        if (!places.onLine[k] || onCut[k] !== cut) continue
        const d = Math.hypot(places.knotAt[k * 3] - P[v * 3], places.knotAt[k * 3 + 1] - P[v * 3 + 1], places.knotAt[k * 3 + 2] - P[v * 3 + 2])
        if (d < best) { best = d; which = k }
      }
      if (which >= 0) for (let q = 0; q < 3; q++) holdAt[which * 3 + q] = P[v * 3 + q]
    }
  }
  return { ...places, held: holdAt, counts: { turned, over, flaws: fewest }, loops: [...new Set(tracks.map(track => track.name))] }
}

/** How far the middles of the squares are from the surface, in sides: the root of the mean of the squares. */
function offSurface({ count, knot, knotAt }: Places, field: RunContext['field'], side: number): number {
  const hit = new SurfaceHit()
  let sum = 0
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [0, 1, 2].map(q => (knotAt[knot[i * 4] * 3 + q] + knotAt[knot[i * 4 + 1] * 3 + q] + knotAt[knot[i * 4 + 2] * 3 + q] + knotAt[knot[i * 4 + 3] * 3 + q]) / 4)
    field.closest(x, y, z, hit)
    sum += (hit.x - x) ** 2 + (hit.y - y) ** 2 + (hit.z - z) ** 2
  }
  return Math.sqrt(sum / Math.max(1, count)) / side
}

/** The share of the model that no square is near to: what the mesh would cut off. */
function missedShare({ count, knot, knotAt }: Places, source: RunContext['source'], side: number): number {
  // Points on every square, a sixth of a side apart, in cells of one side.
  const N = 6, W = (N + 1) ** 2, points = new Float32Array(count * W * 3), cells = new Map<number, number[]>()
  const cell = (x: number, y: number, z: number): number => (x + 4096) * 67108864 + (y + 4096) * 8192 + z + 4096
  for (let i = 0, o = 0; i < count; i++) for (let a = 0; a <= N; a++) for (let b = 0; b <= N; b++, o += 3) {
    const u = a / N, v = b / N, w = [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v]
    for (let k = 0; k < 4; k++) for (let q = 0; q < 3; q++) points[o + q] += w[k] * knotAt[knot[i * 4 + k] * 3 + q]
    const key = cell(Math.floor(points[o] / side), Math.floor(points[o + 1] / side), Math.floor(points[o + 2] / side)), own = cells.get(key)
    if (own) own.push(o); else cells.set(key, [o])
  }
  const { positions: p, count: all } = source.samples(10000), least = (0.4 * side) ** 2
  let missed = 0
  sample: for (let i = 0; i < all; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2], cx = Math.floor(x / side), cy = Math.floor(y / side), cz = Math.floor(z / side)
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const o of cells.get(cell(cx + a, cy + b, cz + c)) ?? []) if ((points[o] - x) ** 2 + (points[o + 1] - y) ** 2 + (points[o + 2] - z) ** 2 < least) continue sample
    }
    missed++
  }
  return missed / Math.max(1, all)
}
