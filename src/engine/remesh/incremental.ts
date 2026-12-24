// An incremental run (docs/DESIGN.md, section 2.13): the last run that came to its end is kept, and a run that may
// build on it simulates only the cubes where something changed since. What changed is read off the fields that the
// cubes read, not off the strokes: a stroke more, one taken back, a value set on a point or a list cleared are all
// the same to it. The cubes of the changed part start on their vertices again, the places of that part are laid
// anew between the rows that stand around it, and those cubes flow and settle while every other row stays where it
// came to rest, bit for bit. The size scale c of the kept run is held: fitted again it would move every place of
// the model.
//
// Nothing here writes to what is kept: a run that is cancelled leaves it as it was.
import type { PreparedSource } from '../source'
import {
  Cloud, K, KIND, NO_ORIGIN, mirrorPlanes, type Candidates, type Joined, type Lines, type RunContext, type SeamLine, type Seams,
} from './contract'
import { PointGrid } from './grid'
import { matchPlaces } from './matching'
import { furthestOff } from './measure'
import { PLANNING, PlaceLayer, Places } from './places'
import { write } from './plan'
import { seed } from './seed'
import { settle } from './settle'

/** What is kept of a run that came to its end: the cloud at rest, its quads, and the fields that its cubes read. */
export interface Settled {
  readonly source: PreparedSource
  readonly candidates: Candidates
  readonly density: number
  readonly planes: string                 // the mirror planes of the run, as planesKey() names them
  readonly cloud: Cloud                   // at rest, with the places that no cube took. Never written again
  readonly joined: Joined
  readonly rowOf: Int32Array              // per candidate: the row of the cube that started on it, -1 for none
  readonly share: Float32Array            // per candidate: the share
  readonly pinned: Float32Array | null    // per candidate: the magnetism set on it, NaN for none
  readonly spacing: Float32Array          // per vertex of F: h
  readonly magnetism: Float32Array        // per vertex of F: the magnetism paint
  /** Per vertex of F: the direction that the cubes there were last simulated with. Where a direction turned by
   *  less than K.LOCAL_TURN nothing is simulated and this stays, so that many small turns add up to a large one. */
  readonly cross: Float32Array
  /** The lines of the run: they are others where the merge brush took some away (2.14). */
  readonly lines: Lines
  /** The lines drawn by hand (2.15). */
  readonly seams: Seams | null
}

/** The mirror planes of a run as a text that is equal only for equal planes. */
export function planesKey(mirror: readonly (number | null)[] | undefined | null): string {
  const planes = mirrorPlanes(mirror)
  return planes ? Array.from(planes, at => (at === at ? String(at) : '-')).join(' ') : ''
}

/** What to keep of a whole run. */
export function remember(ctx: RunContext, cloud: Cloud, joined: Joined): Settled {
  return {
    source: ctx.source, candidates: ctx.candidates, density: ctx.params.density, planes: planesKey(ctx.guides.mirror),
    cloud, joined, rowOf: rowsByOrigin(ctx.candidates.count, cloud),
    share: ctx.sizing.share, pinned: ctx.pins?.magnetism ?? null,
    spacing: ctx.sizing.spacing, magnetism: ctx.paint.magnetism, cross: ctx.cross, lines: ctx.lines,
    seams: ctx.seams ?? null,
  }
}

/** Whether a run with this context can build on what is kept: the same model, vertices, density and mirror planes. */
export function buildsOn(kept: Settled, ctx: RunContext): boolean {
  return kept.source === ctx.source && kept.candidates === ctx.candidates && kept.density === ctx.params.density
    && kept.planes === planesKey(ctx.guides.mirror) && kept.cloud.count > 0
    && kept.spacing.length === ctx.sizing.spacing.length && kept.cross.length === ctx.cross.length
    && kept.lines.edgeLine.length === ctx.lines.edgeLine.length
}

function rowsByOrigin(candidates: number, cloud: Cloud): Int32Array {
  const rows = new Int32Array(candidates).fill(-1)
  for (let i = 0; i < cloud.count; i++) if (cloud.origins[i] < candidates) rows[cloud.origins[i]] = i
  return rows
}

/** The run of the part that changed. `cloud` is the whole cloud as a run shows it: the rows that are kept at rest,
 *  and the cubes of the part where they are on their way. */
export class LocalRun {
  /** Every cube of the run, in the rows that a whole run gives them: rising by the vertex they start on. */
  readonly cloud = new Cloud()
  /** The cubes that are simulated. */
  readonly simulated: number
  /** Nothing is simulated and no place is laid: the result is the one that is kept. */
  readonly idle: boolean

  private readonly ctx: RunContext
  private readonly base: Settled
  /** The part: its cubes in rows 0 .. simulated-1, then the rows at rest around it, which stand; after the plan, the
   *  places of the part that no cube took. settle() runs on it as on any cloud. */
  private readonly part = new Cloud()
  private readonly rim: Int32Array               // the rows of the kept cloud that stand around the part
  private readonly rowOfPart: Int32Array         // per cube of the part: its row in `cloud`
  private readonly keptAdded: Int32Array         // the added rows of the kept cloud that stay
  private readonly rowNow: Int32Array            // per cube of the kept cloud: its row now, -1 if it is simulated or gone
  private readonly inside: (x: number, y: number, z: number) => boolean
  private readonly keptOff: number               // how far the kept cubes lie off the model at the most
  private before = new Float32Array(0)

  /** The run that builds on `base`, or null when it is no smaller than a whole run: more than K.LOCAL_MOST of the
   *  cubes would be simulated, or no cube is free to move. */
  static begin(ctx: RunContext, base: Settled): LocalRun | null {
    const seeded = new Cloud()
    seed(ctx, seeded)
    let free = false
    for (let i = 0; i < seeded.count && !free; i++) free = seeded.kinds[i] !== KIND.HELD
    if (!free) return null
    const run = new LocalRun(ctx, base, seeded)
    return run.simulated > K.LOCAL_MOST * seeded.count ? null : run
  }

  private constructor(ctx: RunContext, base: Settled, seeded: Cloud) {
    this.ctx = ctx
    this.base = base
    const old = base.cloud, { candidates, field, sizing } = ctx
    const rows = old.rows, p = old.positions

    // ---- What changed: places on the model --------------------------------------------------------------------
    const turned = new Uint8Array(field.vertexCount)             // vertices of F whose fields are not what they were
    const moved = new Uint8Array(candidates.count)               // candidates whose share, cube or hold is not
    const at: number[] = []                                      // xyz of every place where something changed
    const newRow = rowsByOrigin(candidates.count, seeded)
    const middle = rows > 0 ? old.sizes.slice(0, rows).sort()[rows >> 1] : 0
    const cell = middle > 0 && Number.isFinite(middle) ? middle : K.FIELD_EDGE * ctx.source.diagonal
    // A line that is no line any more, or one again (the merge brush takes lines away, 2.14), and a vertex that is
    // a corner now or was one: the rows on them go, and so do the rows beside them.
    let offLine: Uint8Array | null = null, offCorner: Uint8Array | null = null
    if (ctx.lines !== base.lines) {
      const now = ctx.lines, was = base.lines, { edges, positions: m } = ctx.source
      const edgeOff = offLine = new Uint8Array(edges.count), vertexOff = offCorner = new Uint8Array(ctx.source.vertexCount)
      for (let e = 0; e < edges.count; e++) {
        if (now.edgeLine[e] === was.edgeLine[e]) continue
        edgeOff[e] = 1
        const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
        const steps = Math.max(1, Math.ceil(Math.hypot(m[b] - m[a], m[b + 1] - m[a + 1], m[b + 2] - m[a + 2]) / cell))
        for (let k = 0; k <= steps; k++) {
          const t = k / steps
          at.push(m[a] + (m[b] - m[a]) * t, m[a + 1] + (m[b + 1] - m[a + 1]) * t, m[a + 2] + (m[b + 2] - m[a + 2]) * t)
        }
      }
      for (let v = 0; v < ctx.source.vertexCount; v++) {
        if (now.vertexKind[v] === was.vertexKind[v]) continue
        vertexOff[v] = 1
        at.push(m[v * 3], m[v * 3 + 1], m[v * 3 + 2])
      }
    }
    {
      const spacing = sizing.spacing, magnetism = ctx.paint.magnetism, cross = ctx.cross, f = field.positions
      const sameSticky = magnetism === base.magnetism, sameCross = cross === base.cross
      const least = Math.cos((4 * K.LOCAL_TURN * Math.PI) / 180)
      for (let x = 0, o = 0; x < field.vertexCount; x++, o += 3) {
        let changed = spacing[x] !== base.spacing[x] || (!sameSticky && magnetism[x] !== base.magnetism[x])
        if (!changed && !sameCross) {
          // A direction is meant up to quarter turns: with c the cosine of the angle between the two, the cosine of
          // four times that angle is 1 - 8 c^2 (1 - c^2).
          const c = cross[o] * base.cross[o] + cross[o + 1] * base.cross[o + 1] + cross[o + 2] * base.cross[o + 2]
          changed = !(1 - 8 * c * c * (1 - c * c) >= least)
        }
        if (!changed) continue
        turned[x] = 1
        at.push(f[o], f[o + 1], f[o + 2])
      }
      const pins = ctx.pins?.magnetism ?? null, were = base.pinned, q = candidates.positions
      for (let v = 0, o = 0; v < candidates.count; v++, o += 3) {
        const was = base.rowOf[v], is = newRow[v]
        let changed = sizing.share[v] !== base.share[v] || (was < 0) !== (is < 0)
        if (!changed && was >= 0) changed = (old.kinds[was] === KIND.HELD) !== (seeded.kinds[is] === KIND.HELD)
        if (!changed && (pins || were)) {
          const a = pins ? pins[v] : NaN, b = were ? were[v] : NaN
          changed = a !== b && (a === a || b === b)
        }
        if (!changed) continue
        moved[v] = 1
        at.push(q[o], q[o + 1], q[o + 2])
        // Where its cube came to rest there is a row less, or one that goes back to its vertex.
        if (was >= 0) at.push(p[was * 3], p[was * 3 + 1], p[was * 3 + 2])
      }
    }
    // The seams that came or went, all along them. A seam that stays is simulated whole or not at all: its cubes are
    // counted from its ends. So where anything changes close to one, all of it changes, and that may reach the next.
    if (ctx.seams?.key !== base.seams?.key || (ctx.seams && at.length > 0)) {
      const now = ctx.seams?.seams ?? [], was = base.seams?.seams ?? []
      const all = (line: SeamLine): void => { for (let k = 0; k < line.points.length; k++) at.push(line.points[k]) }
      for (const line of now) if (!was.some(other => other.key === line.key)) all(line)
      for (const line of was) if (!now.some(other => other.key === line.key)) all(line)
      let left = now.filter(line => was.some(other => other.key === line.key)), done = 0
      const planes = mirrorPlanes(ctx.guides.mirror), reach = 2 * K.LOCAL_PAD * cell, mask = (n: number): boolean =>
        [0, 1, 2].every(a => !(n & (1 << a)) || (planes !== null && planes[a] === planes[a]))
      while (left.length > 0 && done < at.length) {
        const changes = new PointGrid()
        changes.build(at, at.length / 3, reach)
        done = at.length
        const touched = left.filter(line => {
          let near = false
          for (let m = 0; m < 8 && !near; m++) {
            if (!mask(m)) continue
            for (let k = 0; k < line.count && !near; k += 2) {
              const [x, y, z] = [0, 1, 2].map(a => (m & (1 << a) && planes ? 2 * planes[a] - line.points[k * 3 + a] : line.points[k * 3 + a]))
              const pad = Math.max(reach, 2 * K.LOCAL_PAD * old.scale * sizing.spacing[field.indices[line.triangles[k] * 3]])
              changes.around(x, y, z, pad, q => (near ||= (at[q * 3] - x) ** 2 + (at[q * 3 + 1] - y) ** 2 + (at[q * 3 + 2] - z) ** 2 < pad * pad))
            }
          }
          return near
        })
        touched.forEach(all)
        left = left.filter(line => !touched.includes(line))
      }
    }
    // A symmetric cloud: what changed on one side changed on the other, so that its cubes stay images.
    const planes = mirrorPlanes(ctx.guides.mirror)
    if (planes && at.length > 0) {
      let active = 0
      for (let a = 0; a < 3; a++) if (planes[a] === planes[a]) active |= 1 << a
      for (let k = 0, own = at.length; k < own; k += 3) {
        for (let mask = 1; mask < 8; mask++) {
          if ((mask & active) !== mask) continue
          at.push(mask & 1 ? 2 * planes[0] - at[k] : at[k], mask & 2 ? 2 * planes[1] - at[k + 1] : at[k + 1],
            mask & 4 ? 2 * planes[2] - at[k + 2] : at[k + 2])
        }
      }
    }

    // ---- The rows of the kept cloud that go ---------------------------------------------------------------------
    const core = new Uint8Array(rows)
    let cored = 0
    if (at.length > 0) {
      const changes = new PointGrid()
      changes.build(at, at.length / 3, K.LOCAL_PAD * cell)
      let x = 0, y = 0, z = 0, far = 0, near = false
      const visit = (k: number): boolean => {
        const dx = at[k * 3] - x, dy = at[k * 3 + 1] - y, dz = at[k * 3 + 2] - z
        return near = dx * dx + dy * dy + dz * dz < far
      }
      for (let i = 0; i < rows; i++) {
        const t = old.triangles[i] * 3
        near = i < old.count && old.origins[i] < candidates.count && moved[old.origins[i]] === 1
        if (!near && t >= 0) near = (turned[field.indices[t]] | turned[field.indices[t + 1]] | turned[field.indices[t + 2]]) === 1
        if (!near && offLine && old.kinds[i] === KIND.LINE && old.lineEdge[i] >= 0) near = offLine[old.lineEdge[i]] === 1
        if (!near && offCorner && old.kinds[i] === KIND.CORNER && old.lineVertex[i] >= 0) near = offCorner[old.lineVertex[i]] === 1
        if (!near) {
          const reach = K.LOCAL_PAD * old.sizes[i]
          x = p[i * 3]; y = p[i * 3 + 1]; z = p[i * 3 + 2]; far = reach * reach
          changes.around(x, y, z, reach, visit)
        }
        if (near) core[i] = 1
      }
      // The images of a cube go where it goes: of cubes that are images of each other all go, or none.
      if (planes) {
        const goes = new Uint8Array(old.count)
        for (let i = 0; i < old.count; i++) if (core[i] && old.mirrorRep[i] > 0) goes[old.mirrorRep[i] - 1] = 1
        for (let i = 0; i < old.count; i++) if (old.mirrorRep[i] > 0 && goes[old.mirrorRep[i] - 1]) core[i] = 1
      }
      for (let i = 0; i < rows; i++) cored += core[i]
    }

    // ---- The cubes of the part ----------------------------------------------------------------------------------
    const count = seeded.count
    const partOf = new Int32Array(count).fill(-1)                // per cube of the run: its row in the part
    let simulated = 0
    for (let j = 0; j < count; j++) {
      const was = base.rowOf[seeded.origins[j]]
      if (was < 0 || core[was]) partOf[j] = simulated++
    }
    this.simulated = simulated
    this.idle = simulated === 0 && cored === 0

    // ---- Where new places may lie: where rows were taken away, and around a vertex that a cube newly starts on ----
    let fresh = 0
    for (let j = 0; j < count; j++) if (base.rowOf[seeded.origins[j]] < 0) fresh++
    const marks = cored + fresh
    const holes = new Float32Array(marks * 3), reaches = new Float32Array(marks)
    let widest = 0, k = 0
    for (let i = 0; i < rows; i++) {
      if (!core[i]) continue
      holes[k * 3] = p[i * 3]; holes[k * 3 + 1] = p[i * 3 + 1]; holes[k * 3 + 2] = p[i * 3 + 2]
      reaches[k++] = K.LOCAL_MASK * old.sizes[i]
    }
    // Where no row lay near, because the density was painted down to none there, the new cube has no hole to go to.
    for (let j = 0; j < count; j++) {
      if (base.rowOf[seeded.origins[j]] >= 0) continue
      holes[k * 3] = seeded.positions[j * 3]; holes[k * 3 + 1] = seeded.positions[j * 3 + 1]
      holes[k * 3 + 2] = seeded.positions[j * 3 + 2]
      reaches[k++] = K.LOCAL_MASK * old.scale * seeded.sizes[j]
    }
    for (let m = 0; m < marks; m++) if (reaches[m] > widest) widest = reaches[m]
    const hole = new PointGrid()
    if (marks > 0) hole.build(holes, marks, Math.max(K.LOCAL_MASK * cell, widest / 4))
    let hx = 0, hy = 0, hz = 0, within = false
    const inHole = (m: number): boolean => {
      const dx = holes[m * 3] - hx, dy = holes[m * 3 + 1] - hy, dz = holes[m * 3 + 2] - hz
      return within = dx * dx + dy * dy + dz * dz < reaches[m] * reaches[m]
    }
    this.inside = (x, y, z) => {
      hx = x; hy = y; hz = z; within = false
      if (marks > 0) hole.around(x, y, z, widest, inHole)
      return within
    }

    // ---- The rows that stand around the part --------------------------------------------------------------------
    const stands = new Uint8Array(rows)
    let standing = 0
    if (simulated > 0 || cored > 0) {
      const all = new PointGrid()
      all.build(p, rows, K.REACH * cell)
      let x = 0, y = 0, z = 0, far = 0
      const visit = (k: number): void => {
        if (core[k] || stands[k]) return
        const dx = p[k * 3] - x, dy = p[k * 3 + 1] - y, dz = p[k * 3 + 2] - z
        if (dx * dx + dy * dy + dz * dz < far) { stands[k] = 1; standing++ }
      }
      const around = (px: number, py: number, pz: number, reach: number): void => {
        x = px; y = py; z = pz; far = reach * reach
        all.around(px, py, pz, reach, visit)
      }
      const spacing = sizing.spacing
      for (let i = 0; i < rows; i++) {
        if (!core[i]) continue
        // The side that a cube has there now: the rows of the part may be larger than those that were.
        const t = old.triangles[i] * 3
        let now = old.sizes[i]
        if (t >= 0) now = (old.scale * (spacing[field.indices[t]] + spacing[field.indices[t + 1]] + spacing[field.indices[t + 2]])) / 3
        else if (i < old.count && old.origins[i] < candidates.count) now = old.scale * sizing.base[old.origins[i]]
        around(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], K.LOCAL_MASK * old.sizes[i] + K.LOCAL_RIM * Math.max(old.sizes[i], now))
      }
      // A cube of the part starts on its vertex, which may lie among rows that stay.
      for (let j = 0; j < count; j++) {
        if (partOf[j] < 0) continue
        around(seeded.positions[j * 3], seeded.positions[j * 3 + 1], seeded.positions[j * 3 + 2],
          K.LOCAL_RIM * old.scale * seeded.sizes[j])
      }
    }
    this.rim = new Int32Array(standing)
    for (let i = 0, k = 0; i < rows; i++) if (stands[i]) this.rim[k++] = i

    // ---- The part as a cloud of its own -------------------------------------------------------------------------
    const part = this.part
    part.resize(simulated + standing)
    for (let j = 0; j < count; j++) if (partOf[j] >= 0) part.take(seeded, j, partOf[j])
    for (let k = 0; k < standing; k++) {
      const i = this.rim[k], row = simulated + k, o = row * 3
      part.take(old, i, row)
      // It stands: a cube on a face as a held cube does, a row on a line or a corner as it is.
      if (part.kinds[row] !== KIND.LINE && part.kinds[row] !== KIND.CORNER) {
        if (part.kinds[row] === KIND.FREE) {
          part.sides.fill(0, row * 9, row * 9 + 9)
          for (let c = 0; c < 3; c++) part.sides[row * 9 + c] = part.normals[o + c]
          part.sideCount[row] = 1
        }
        part.kinds[row] = KIND.HELD
      }
      part.origins[row] = NO_ORIGIN
      part.goals[o] = part.goals[o + 1] = part.goals[o + 2] = NaN
      part.mirrorRep[row] = 0; part.flips[row] = 0; part.onPlane[row] = 0
    }

    // ---- The whole cloud at the start of the run ----------------------------------------------------------------
    const cloud = this.cloud
    cloud.resize(count)
    cloud.scale = old.scale
    const rowNow = this.rowNow = new Int32Array(old.count).fill(-1)
    this.rowOfPart = new Int32Array(simulated)
    for (let j = 0; j < count; j++) {
      if (partOf[j] >= 0) {
        cloud.take(part, partOf[j], j)
        this.rowOfPart[partOf[j]] = j
      } else {
        const was = base.rowOf[seeded.origins[j]]
        cloud.take(old, was, j)
        rowNow[was] = j
      }
    }
    for (let j = 0; j < count; j++) {
      if (partOf[j] >= 0) continue
      const first = cloud.mirrorRep[j]
      if (first > 0) cloud.mirrorRep[j] = rowNow[first - 1] + 1  // 0 when its cube is gone
    }
    let stay = 0
    for (let i = old.count; i < rows; i++) if (!core[i]) stay++
    this.keptAdded = new Int32Array(stay)
    for (let i = old.count, k = 0; i < rows; i++) if (!core[i]) this.keptAdded[k++] = i

    // How far off the model the rows lie that are not simulated: asked once, not in every round.
    const kept = new Float32Array((count - simulated) * 3)
    for (let j = 0, k = 0; j < count; j++) {
      if (partOf[j] >= 0) continue
      kept[k++] = cloud.positions[j * 3]; kept[k++] = cloud.positions[j * 3 + 1]; kept[k++] = cloud.positions[j * 3 + 2]
    }
    this.keptOff = furthestOff(ctx.source, kept, count - simulated)
  }

  /** Where every cube of the run starts: the vertex it starts on, also for a cube that is kept at rest. */
  starts(): Float32Array {
    return this.cloud.starts.slice(0, this.cloud.count * 3)
  }

  /** The row that lies furthest off the model, in model units. */
  furthestOff(): number {
    return Math.max(this.keptOff, furthestOff(this.ctx.source, this.part.positions, this.simulated))
  }

  /** The plan of the part: its places laid between the rows that stand, and its cubes matched to them. The places
   *  that no cube took follow the cubes of the whole cloud, after those that were kept. */
  *plan(): Generator<string, void> {
    yield PLANNING
    const { ctx, part, cloud, simulated } = this, old = this.base.cloud, scale = old.scale
    const layer = new PlaceLayer(ctx, part, true)
    const planes = mirrorPlanes(ctx.guides.mirror)
    // The number: the rows around the part stand at the scale c of the kept run, and the places of the part are
    // laid at c too. Where that leaves fewer places than the part has cubes they are laid again, closer: a cube
    // without a place has no row to go to. More places than cubes are left as they are, and those that no cube
    // takes become vertices of the mesh as in any run (2.11): laid further apart they would not meet the rows
    // around them.
    let target = 0
    for (let s = 0; s < simulated; s++) if (part.kinds[s] !== KIND.HELD) target++
    let places: Places | null = null, room = 0, factor = 1
    for (let growth = 0; growth < K.GROWTHS; growth++) {
      if (growth > 0) yield PLANNING
      let grown = yield* layer.patch(scale * factor, simulated, this.inside)
      if (planes) grown = yield* layer.mirrored(grown, planes)
      let open = 0
      for (let g = 0; g < grown.count; g++) if (grown.cubes[g] < 0) open++
      if (!places || open > room) { places = grown; room = open }
      if (open >= target || open === 0) break
      const last = factor
      factor = Math.max(1 / K.LOCAL_SCALE, factor * Math.sqrt(open / target))
      if (factor === last) break
    }
    if (!places) return
    yield PLANNING

    // The places without a row are matched with the cubes of the part, and with no other cube.
    const open = new Places(places.scale), placeOfOpen: number[] = []
    for (let g = 0; g < places.count; g++) {
      if (places.cubes[g] >= 0) continue
      open.copy(places, g)
      placeOfOpen.push(g)
    }
    const movers = new Cloud()
    movers.resize(simulated)
    for (let s = 0; s < simulated; s++) movers.take(part, s, s)
    const found = matchPlaces(open, movers)
    const placeOf = new Int32Array(part.count).fill(-1)
    for (let g = 0; g < places.count; g++) {
      const cube = places.cubes[g]
      if (cube >= 0 && cube < simulated) placeOf[cube] = g       // a held cube of the part holds its own place
    }
    for (let s = 0; s < simulated; s++) {
      if (found[s] < 0) continue
      const g = placeOfOpen[found[s]]
      placeOf[s] = g
      places.cubes[g] = s
    }
    write(part, { places, placeOf })
    // The rows that stand keep the size that they have.
    for (let k = 0; k < this.rim.length; k++) part.sizes[simulated + k] = old.sizes[this.rim[k]]

    const cubes = cloud.count, stay = this.keptAdded.length
    cloud.resizeAdded(stay + part.added)
    for (let k = 0; k < stay; k++) cloud.take(old, this.keptAdded[k], cubes + k)
    for (let k = 0; k < part.added; k++) cloud.take(part, part.count + k, cubes + stay + k)
    this.sync()
  }

  /** One round of the part. Says whether it is at rest now, and the furthest move of the round, in percent of the
   *  side of the cube that made it. */
  round(): { atRest: boolean; restMove: number } {
    const { part, simulated } = this, p = part.positions
    if (this.before.length < simulated * 3) this.before = new Float32Array(simulated * 3)
    const before = this.before
    before.set(p.subarray(0, simulated * 3))
    const atRest = settle(this.ctx, part) === 0
    let worst = 0
    for (let s = 0, o = 0; s < simulated; s++, o += 3) {
      const move = Math.hypot(p[o] - before[o], p[o + 1] - before[o + 1], p[o + 2] - before[o + 2]) / part.sizes[s]
      if (move > worst) worst = move
    }
    this.sync()
    return { atRest, restMove: worst * 100 }
  }

  /** The pairs of the kept mesh between four rows that are kept, in the rows of the cloud as it is now: what the
   *  join pairs first, so that the mesh away from the part stays the mesh it was. */
  standing(): Uint32Array {
    const { rowNow, keptAdded } = this, old = this.base.cloud, was = this.base.joined.pairs ?? new Uint32Array(0)
    // Per row of the kept cloud: its row now, -1 if it is simulated or gone.
    const now = new Int32Array(old.rows).fill(-1)
    now.set(rowNow)
    for (let k = 0; k < keptAdded.length; k++) now[keptAdded[k]] = this.cloud.count + k
    const out = new Uint32Array(was.length)
    let n = 0
    for (let q = 0; q < was.length; q += 4) {
      const a = was[q], b = was[q + 1], c = was[q + 2], d = was[q + 3]
      if (a >= now.length || b >= now.length || c >= now.length || d >= now.length) continue
      if (now[a] < 0 || now[b] < 0 || now[c] < 0 || now[d] < 0) continue
      out[n++] = now[a]; out[n++] = now[b]; out[n++] = now[c]; out[n++] = now[d]
    }
    return out.subarray(0, n)
  }

  /** What to keep of this run, once it is joined. */
  remembered(joined: Joined): Settled {
    const { ctx, base } = this, field = ctx.field
    let cross = base.cross
    if (ctx.cross !== cross) {
      // The cubes of the part have read the directions as they are now; all others as they were.
      cross = cross.slice()
      const f = field.positions
      for (let x = 0, o = 0; x < field.vertexCount; x++, o += 3) {
        if (!this.inside(f[o], f[o + 1], f[o + 2])) continue
        cross[o] = ctx.cross[o]; cross[o + 1] = ctx.cross[o + 1]; cross[o + 2] = ctx.cross[o + 2]
      }
    }
    return { ...remember(ctx, this.cloud, joined), cross }
  }

  /** Brings the cubes of the part into the whole cloud as they are now. */
  private sync(): void {
    const { part, cloud, rowOfPart } = this
    for (let s = 0; s < this.simulated; s++) {
      const j = rowOfPart[s], first = part.mirrorRep[s]
      cloud.take(part, s, j)
      if (first > 0) cloud.mirrorRep[j] = first - 1 < this.simulated ? rowOfPart[first - 1] + 1 : 0
    }
    cloud.round = part.round
  }
}
