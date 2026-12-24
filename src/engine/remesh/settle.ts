// One round in which the cubes pull on each other (docs/DESIGN.md, section 2.10). This is the surface tension: in the
// first rounds every cube flows to the place that the plan gave it, and after that the cubes pull each other side to
// side into a square lattice until nothing moves.
//
// Only cubes move. A held cube and an added place never do, a cube on a line or a corner only while it flows to its
// place. A cube that does not move in a round keeps its bits. Everything a round needs is in the cloud: what is kept
// here between two rounds is working memory that every round fills anew.
import { SurfaceHit } from '../source'
import { K, KIND, mirrorPlanes, type Cloud, type RunContext, type Settle } from './contract'
import { readCross } from './cross'
import { PointGrid } from './grid'

/** A cube comes back to the surface on the side that it is on: a thin wall does not let it through. */
const FACING = { minDot: K.COMPATIBLE }

const hit = new SurfaceHit()
const grid = new PointGrid()
let sums = new Float64Array(0)                  // per row: the votes A and B along its two axes, and their weight W
let sorted = new Float32Array(0)                // the sizes of the rows, in rising order

export const settle: Settle = (ctx, cloud) => {
  const round = ++cloud.round
  if (!anyMoves(cloud)) return 0
  return round <= K.FLOW_ROUNDS ? flow(ctx, cloud, round) : lattice(ctx, cloud, round)
}

/** Whether the cloud has a cube that a round can move. */
function anyMoves(cloud: Cloud): boolean {
  const { kinds, count } = cloud
  for (let i = 0; i < count; i++) {
    if (kinds[i] === KIND.FREE || kinds[i] === KIND.LINE || kinds[i] === KIND.CORNER) return true
  }
  return false
}

/** What a cube reads from the fields where the last query ended: the triangle under it, its axis in the plane of the
 *  normal given, the side that a cube has there and how sticky it is there. */
function read(ctx: RunContext, cloud: Cloud, i: number, nx: number, ny: number, nz: number): void {
  const { field } = ctx, spacing = ctx.sizing.spacing, sticky = ctx.paint.magnetism
  const t = hit.triangle * 3, a = field.indices[t], b = field.indices[t + 1], c = field.indices[t + 2]
  cloud.triangles[i] = hit.triangle
  readCross(field, ctx.cross, hit, nx, ny, nz, cloud.axes, i * 3)
  const size = cloud.scale * (hit.u * spacing[a] + hit.v * spacing[b] + hit.w * spacing[c])
  if (size > 0) cloud.sizes[i] = size
  cloud.magnets[i] = Math.pow(K.MAGNET_BASE, hit.u * sticky[a] + hit.v * sticky[b] + hit.w * sticky[c])
}

/** Puts cube i where the last query ended, with the normal of the surface there. */
function land(ctx: RunContext, cloud: Cloud, i: number): void {
  const o = i * 3, p = cloud.positions, n = cloud.normals
  p[o] = hit.x; p[o + 1] = hit.y; p[o + 2] = hit.z
  n[o] = hit.nx; n[o + 1] = hit.ny; n[o + 2] = hit.nz
  read(ctx, cloud, i, hit.nx, hit.ny, hit.nz)
}

/** A round of the flow: every cube with a goal goes an equal part of the way that is left, so that the last of these
 *  rounds ends on the goal. There it is set on its place exactly, with the normal of the place: of a place on a line
 *  or a corner, which has a normal per face that meets there, the unit mean. Returns the furthest move, and never 0:
 *  the flow does not end a run. */
function flow(ctx: RunContext, cloud: Cloud, round: number): number {
  const { field } = ctx
  const { count, positions: p, normals: n, goals, kinds, sides, sideCount } = cloud
  const last = round === K.FLOW_ROUNDS, left = K.FLOW_ROUNDS + 1 - round
  let furthest = 0
  for (let i = 0; i < count; i++) {
    const kind = kinds[i], o = i * 3
    if (kind !== KIND.FREE && kind !== KIND.LINE && kind !== KIND.CORNER) continue
    const gx = goals[o], gy = goals[o + 1], gz = goals[o + 2]
    if (gx !== gx || gy !== gy || gz !== gz) continue                    // no goal: it rests
    const ox = p[o], oy = p[o + 1], oz = p[o + 2], free = kind === KIND.FREE
    if (last) {
      const s = i * 9, faces = sideCount[i]
      let nx = n[o], ny = n[o + 1], nz = n[o + 2]
      if (faces > 0) { nx = sides[s]; ny = sides[s + 1]; nz = sides[s + 2] }
      if (!free && faces > 1) {
        let x = 0, y = 0, z = 0
        for (let f = 0; f < faces; f++) { x += sides[s + f * 3]; y += sides[s + f * 3 + 1]; z += sides[s + f * 3 + 2] }
        const l = Math.sqrt(x * x + y * y + z * z)
        // Faces that look away from each other have no mean: the first of them stands.
        if (l > 1e-6) { nx = x / l; ny = y / l; nz = z / l }
      }
      // The query is for what lies under the place. The cube is not put where it ends but on the place itself.
      if (free) field.closestFacing(gx, gy, gz, nx, ny, nz, hit, FACING)
      else field.closest(gx, gy, gz, hit)
      p[o] = gx; p[o + 1] = gy; p[o + 2] = gz
      n[o] = nx; n[o + 1] = ny; n[o + 2] = nz
      read(ctx, cloud, i, n[o], n[o + 1], n[o + 2])
    } else {
      const tx = ox + (gx - ox) / left, ty = oy + (gy - oy) / left, tz = oz + (gz - oz) / left
      // A cube that finds no surface on its side stays where it is for this round.
      if (free) {
        if (!field.closestFacing(tx, ty, tz, n[o], n[o + 1], n[o + 2], hit, FACING)) continue
      } else field.closest(tx, ty, tz, hit)
      land(ctx, cloud, i)
    }
    const dx = p[o] - ox, dy = p[o + 1] - oy, dz = p[o + 2] - oz, moved = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (moved > furthest) furthest = moved
  }
  return Math.max(furthest, Number.MIN_VALUE)
}

/** The size in the middle of the sizes of rows 0 .. rows-1. */
function median(sizes: Float32Array, rows: number): number {
  if (rows === 0) return 0
  if (sorted.length < rows) sorted = new Float32Array(rows)
  const part = sorted.subarray(0, rows)
  part.set(sizes.subarray(0, rows))
  part.sort()
  return part[rows >> 1]
}

/** The votes of a lattice round, from the cloud as it is: three numbers per row, cubes and added places. A and B are
 *  where the neighbours of a free cube want it, along its axis u and along v = n x u, in model units and summed with
 *  the weights of the neighbours; W is the sum of the weights. A row that does not move has zeros.
 *
 *  Every neighbour j within reach of a cube i votes for the nearest place of a square lattice around itself, in the
 *  frame of i: the place a whole number of sides away along u and v, never its own. Of what the two disagree by, the
 *  stickier one gives way less.
 *
 *  A pair is handled by the larger of its two rows (of two of one size, by the later one), which looks as far as its
 *  own reach: no pair in reach is further apart than that, so every pair is found once.
 *
 *  Two rows of which one is more than `contrast` times as large as the other do not vote for each other: the lattice
 *  of the large one says nothing about where small ones lie in it, and would heap them up on its places.
 *
 *  What is returned is valid until the next call. */
export function latticeVotes(cloud: Cloud, contrast = Infinity): Float64Array {
  const rows = cloud.rows
  const { count, positions: p, normals: n, axes, sizes, kinds, magnets, sides, sideCount } = cloud
  if (sums.length < rows * 3) sums = new Float64Array(rows * 3)
  const out = sums.subarray(0, rows * 3)
  out.fill(0)
  const cell = K.REACH * median(sizes, rows)
  if (!(cell > 0 && cell < Infinity)) return out
  grid.build(p, rows, cell)

  /** Whether row `other` is on the side of the model that the free cube `cube` is on: a row with several normals
   *  if one of them is. A free cube has the normal of where it is; every other row the normals of its place. */
  const sameSide = (cube: number, other: number): boolean => {
    const c = cube * 3, nx = n[c], ny = n[c + 1], nz = n[c + 2], faces = sideCount[other]
    if (faces === 0 || (other < count && kinds[other] === KIND.FREE)) {
      const o = other * 3
      return nx * n[o] + ny * n[o + 1] + nz * n[o + 2] > K.COMPATIBLE
    }
    for (let f = 0, s = other * 9; f < faces; f++, s += 3) {
      if (nx * sides[s] + ny * sides[s + 1] + nz * sides[s + 2] > K.COMPATIBLE) return true
    }
    return false
  }
  /** Adds the vote of the row `other`, which lies at (dx, dy, dz) from the cube, to the sums of the cube. */
  const vote = (cube: number, other: number, dx: number, dy: number, dz: number, hh: number, w: number): void => {
    const c = cube * 3, nx = n[c], ny = n[c + 1], nz = n[c + 2], ux = axes[c], uy = axes[c + 1], uz = axes[c + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    const a = (dx * ux + dy * uy + dz * uz) / hh, b = (dx * vx + dy * vy + dz * vz) / hh
    let ta = Math.round(a), tb = Math.round(b)
    if (ta === 0 && tb === 0) {
      if (Math.abs(a) >= Math.abs(b)) ta = a >= 0 ? 1 : -1
      else tb = b >= 0 ? 1 : -1
    }
    // An added place is as sticky as a cube where nothing is painted.
    const mine = magnets[cube], theirs = other < count ? magnets[other] : 1
    const share = (w * 2 * theirs) / (mine + theirs)
    out[c] += share * (a - ta) * hh
    out[c + 1] += share * (b - tb) * hh
    out[c + 2] += w
  }

  let i = 0, px = 0, py = 0, pz = 0, hi = 0, moves = false
  const visit = (j: number): void => {
    if (j === i) return
    const hj = sizes[j]
    if (!(hj < hi || (hj === hi && j < i)) || hj * contrast < hi) return
    const other = j < count && kinds[j] === KIND.FREE
    if (!moves && !other) return
    const o = j * 3, dx = p[o] - px, dy = p[o + 1] - py, dz = p[o + 2] - pz
    const hh = (hi + hj) / 2, reach = K.REACH * hh, far = reach * reach, r2 = dx * dx + dy * dy + dz * dz
    if (r2 >= far) return
    const q = 1 - r2 / far, w = q * q
    if (moves && sameSide(i, j)) vote(i, j, dx, dy, dz, hh, w)
    if (other && sameSide(j, i)) vote(j, i, -dx, -dy, -dz, hh, w)
  }
  for (i = 0; i < rows; i++) {
    px = p[i * 3]; py = p[i * 3 + 1]; pz = p[i * 3 + 2]
    hi = sizes[i]
    moves = i < count && kinds[i] === KIND.FREE
    grid.around(px, py, pz, K.REACH * hi, visit)
  }
  return out
}

/** Whether anything is merged in this run: only there are cubes next to each other of so different sizes. */
const merged = new WeakMap<Float32Array, boolean>()
function merges({ paint: { merge } }: RunContext): boolean {
  let known = merged.get(merge)
  if (known === undefined) merged.set(merge, known = merge.some(size => size > 0))
  return known
}

/** A round of the lattice: every free cube goes a part of the way to where its neighbours want it, all of them from
 *  the cloud as it was before the round, and is put back on the surface. The part is K.STEP for K.FULL_ROUNDS rounds
 *  and shrinks by K.DECAY a round after that, so the cloud freezes. Returns the furthest that a cube really moved, as
 *  measured when it is back on the surface, and 0 if no cube moved by K.REST of its side. */
function lattice(ctx: RunContext, cloud: Cloud, round: number): number {
  const { field } = ctx
  const { count, positions: p, normals: n, axes, sizes, kinds, mirrorRep, flips, onPlane } = cloud
  const votes = latticeVotes(cloud, merges(ctx) ? K.MERGE_CONTRAST : Infinity)
  const over = round - K.FLOW_ROUNDS - K.FULL_ROUNDS
  const step = over <= 0 ? K.STEP : K.STEP * Math.pow(K.DECAY, over)
  const planes = mirrorPlanes(ctx.guides.mirror)
  let furthest = 0, part = 0
  for (let i = 0; i < count; i++) {
    if (kinds[i] !== KIND.FREE) continue
    // In a symmetric cloud an image does not go by its own votes: it is put where its cube goes, below. And a cube
    // whose image cannot move stays on its place.
    const mirrored = planes !== null && mirrorRep[i] !== 0
    if (mirrored && mirrorRep[i] !== i + 1) continue
    const o = i * 3, weight = votes[o + 2]
    if (!(weight > 0)) continue
    let ma = (step * votes[o]) / weight, mb = (step * votes[o + 1]) / weight
    const length = Math.sqrt(ma * ma + mb * mb), cap = K.MOVE_CAP * sizes[i]
    if (!(length > 0)) continue
    if (length > cap) { ma *= cap / length; mb *= cap / length }
    const nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    const ox = p[o], oy = p[o + 1], oz = p[o + 2]
    let tx = ox + ma * ux + mb * vx, ty = oy + ma * uy + mb * vy, tz = oz + ma * uz + mb * vz
    // A cube on a mirror plane stays on it.
    if (mirrored && onPlane[i] !== 0 && planes) {
      if (onPlane[i] & 1) tx = planes[0]
      if (onPlane[i] & 2) ty = planes[1]
      if (onPlane[i] & 4) tz = planes[2]
    }
    // A cube that finds no surface on its side stays where it is.
    if (!field.closestFacing(tx, ty, tz, nx, ny, nz, hit, FACING)) continue
    land(ctx, cloud, i)
    const dx = p[o] - ox, dy = p[o + 1] - oy, dz = p[o + 2] - oz, moved = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (moved > furthest) furthest = moved
    if (moved / sizes[i] > part) part = moved / sizes[i]
  }

  // The images: each where its cube is now, mirrored, and back on the surface on its own side, with the axis of its
  // cube mirrored. An image that finds no surface there stays where it is.
  if (planes) {
    for (let i = 0; i < count; i++) {
      const first = mirrorRep[i] - 1
      if (first < 0 || first === i || kinds[i] !== KIND.FREE) continue
      const o = i * 3, r = first * 3, mask = flips[i]
      let x = p[r], y = p[r + 1], z = p[r + 2], nx = n[r], ny = n[r + 1], nz = n[r + 2]
      let ux = axes[r], uy = axes[r + 1], uz = axes[r + 2]
      if (mask & 1) { x = 2 * planes[0] - x; nx = -nx; ux = -ux }
      if (mask & 2) { y = 2 * planes[1] - y; ny = -ny; uy = -uy }
      if (mask & 4) { z = 2 * planes[2] - z; nz = -nz; uz = -uz }
      const ox = p[o], oy = p[o + 1], oz = p[o + 2]
      if (!field.closestFacing(x, y, z, nx, ny, nz, hit, FACING)) continue
      land(ctx, cloud, i)
      const along = ux * n[o] + uy * n[o + 1] + uz * n[o + 2]
      ux -= along * n[o]; uy -= along * n[o + 1]; uz -= along * n[o + 2]
      const length = Math.sqrt(ux * ux + uy * uy + uz * uz)
      if (length > 1e-6) { axes[o] = ux / length; axes[o + 1] = uy / length; axes[o + 2] = uz / length }
      const dx = p[o] - ox, dy = p[o + 1] - oy, dz = p[o + 2] - oz, moved = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (moved > furthest) furthest = moved
      if (moved / sizes[i] > part) part = moved / sizes[i]
    }
  }
  return part < K.REST ? 0 : furthest
}
