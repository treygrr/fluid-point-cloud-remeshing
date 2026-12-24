// The film as spheres that are connected (docs/DESIGN.md). A sphere comes into the film by being put on a free side
// of a sphere that is in it already, a side away, and it is connected to that sphere and to every other one of the
// film that lies on one of its own sides. What is connected stays connected: surface tension then pulls every sphere
// to where the spheres on its sides want it, a side from each, and a square may be stretched a little by it instead
// of a row of squares ending.
//
// A side of a square has one of three things on it: a sphere, the end of the model (a hard line or a border), or
// nothing. Rows end and begin only where there is no room for a sphere or room for one more.
import { SurfaceHit } from '../source'
import { K, NO_ORIGIN, SET, type Cloud, type RunContext } from './contract'
import { PointGrid } from './grid'
import { EDGE, FREE, T, moveSphere, type Film, type Fluid, type Holds } from './tension'

/** The constants of the growing film. Lengths "of h" are in sides of a square. */
export const G = {
  LINK: 0.6,             // of h: a sphere of the film this near to the place beyond a side is what the side is connected to
  ROOM: 0.7,             // of h: with a sphere of the film nearer than this to the place, there is no room for another,
  AHEAD: 0.8,            // unless that sphere lies straight ahead (least cosine): then one more is squeezed in between
  FACING: 0.8,           // least cosine between a side and the way to the sphere that it is connected to
  NEAR: 0.45,            // of h: two spheres are connected only if they lie no nearer than this
  FAR: 1.7,              // and no further
  FOLD: 0.6,             // of h: the place beyond a side lies at least this far away; else the surface folds back there
  EDGE_OFF: 0.3,         // of h: how far beyond an end of the model a place on the way ahead may lie
  LOOK: 4,               // sides: how far ahead of a free side the film looks for what is in its way
  PATH: 0.6,             // of h: a sphere of the film this near to the way ahead is in the way
  SMALL: 0.65,           // of h: the shortest that a row of squares is made for a whole number of them to fit,
  LARGE: 1.5,            // and the longest
  SUPPLY: 3,             // of h: a place takes the loose sphere nearest to it within this; else one is made for it
  UNREACHED: 1.5,        // of h: a loose sphere with no sphere of the film this near lies where the film has not come
  AWAKE: 8,              // rings: a sphere is moved for this many rings after it came into the film
  SETTLE: 2,             // rounds of surface tension per ring
  STEP: 0.5,             // the part of the way that a sphere goes in a round
  SEED_ROUNDS: 8,        // rounds in which the first sphere of a film finds its place at the holds
  CROWD: 0.55,           // of h: two spheres of the film that are not connected and lie this near are one too many
  ALONE: 0.8,            // of h: a sphere connected to nothing, with another this near, is one too many as well
  CLOSE_ROUNDS: 40,      // rounds of surface tension on the whole film once it has grown over the model
  CLOSE_EVERY: 4,        // every so many of them the free sides are tried again
} as const

const FACING = { minDot: K.COMPATIBLE }
/** Fluid.age of a sphere that was taken out of the film. */
const GONE = -3
/** What the film finds when it looks ahead. */
const NOTHING = 0, END = 1, FILM = 2
const hit = new SurfaceHit()
const grid = new PointGrid()

// What the helpers below leave behind: the direction of a side, and what a search found.
let sx = 0, sy = 0, sz = 0
let cosine = 0
let least = 0

/** The direction of side s of sphere i: 0 along its axis, 1 along normal x axis, 2 and 3 against them. */
function side(cloud: Cloud, i: number, s: number): void {
  const o = i * 3, a = cloud.axes
  if (s & 1) {
    const n = cloud.normals, nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = a[o], uy = a[o + 1], uz = a[o + 2]
    sx = ny * uz - nz * uy; sy = nz * ux - nx * uz; sz = nx * uy - ny * ux
  } else {
    sx = a[o]; sy = a[o + 1]; sz = a[o + 2]
  }
  if (s & 2) { sx = -sx; sy = -sy; sz = -sz }
}

/** The side of sphere i that a point lies on; `cosine` is how straight. */
function sideTowards(cloud: Cloud, i: number, x: number, y: number, z: number): number {
  const o = i * 3, p = cloud.positions, n = cloud.normals, a = cloud.axes
  const dx = x - p[o], dy = y - p[o + 1], dz = z - p[o + 2], l = Math.hypot(dx, dy, dz) || 1
  const ux = a[o], uy = a[o + 1], uz = a[o + 2], nx = n[o], ny = n[o + 1], nz = n[o + 2]
  const along = (dx * ux + dy * uy + dz * uz) / l
  const across = (dx * (ny * uz - nz * uy) + dy * (nz * ux - nx * uz) + dz * (nx * uy - ny * ux)) / l
  if (Math.abs(along) >= Math.abs(across)) { cosine = Math.abs(along); return along >= 0 ? 0 : 2 }
  cosine = Math.abs(across)
  return across >= 0 ? 1 : 3
}

/** The surface `far` sides from sphere i beyond its side s, in `hit`. False where the model ends before that: there
 *  is no surface on the side of the model that the sphere is on, or the nearest of it lies more than `off` sides
 *  short of the place, which is then beyond a hard line or a border. */
function probe(ctx: RunContext, cloud: Cloud, i: number, s: number, far: number, off: number): boolean {
  const o = i * 3, p = cloud.positions, n = cloud.normals, h = cloud.sizes[i]
  side(cloud, i, s)
  const qx = p[o] + far * h * sx, qy = p[o + 1] + far * h * sy, qz = p[o + 2] + far * h * sz
  if (!ctx.field.closestFacing(qx, qy, qz, n[o], n[o + 1], n[o + 2], hit, FACING)) return false
  // From a place on a smooth surface the nearest point lies straight below, along the normal of its face.
  const f = hit.triangle * 3, fn = ctx.field.faceNormals
  const rx = qx - hit.x, ry = qy - hit.y, rz = qz - hit.z, up = rx * fn[f] + ry * fn[f + 1] + rz * fn[f + 2]
  return rx * rx + ry * ry + rz * rz - up * up <= off * off * h * h
}

/** One round of surface tension on sphere i: it goes `step` of the way to where the spheres on its sides want it, a
 *  side from each along its own square, and to where the holds near it want it: half a side from them, or one and a
 *  half. Returns how far it went, in sides. */
function pull(ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid, i: number, step: number): number {
  const { positions: p, normals: n, axes, sizes } = cloud, { link, rest: wanted } = fluid
  const o = i * 3, hi = sizes[i], px = p[o], py = p[o + 1], pz = p[o + 2]
  const nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
  let a = 0, b = 0, w = 0
  for (let s = 0; s < 4; s++) {
    const j = link[i * 4 + s]
    if (j < 0) continue
    const c = j * 3, rest = (wanted[i * 4 + s] * (hi + sizes[j])) / 2, dx = p[c] - px, dy = p[c + 1] - py, dz = p[c + 2] - pz
    const da = dx * ux + dy * uy + dz * uz, db = dx * vx + dy * vy + dz * vz
    a += s === 0 ? da - rest : s === 2 ? da + rest : da
    b += s === 1 ? db - rest : s === 3 ? db + rest : db
    w++
  }
  if (holds.count > 0) {
    const h = holds.positions, reach = T.REACH * hi, far = reach * reach
    holds.grid.around(px, py, pz, reach, k => {
      const c = k * 3, dx = h[c] - px, dy = h[c + 1] - py, dz = h[c + 2] - pz, r2 = dx * dx + dy * dy + dz * dz
      if (r2 >= far || Math.abs(dx * nx + dy * ny + dz * nz) > T.OFF_PLANE * hi) return
      const da = (dx * ux + dy * uy + dz * uz) / hi, db = (dx * vx + dy * vy + dz * vz) / hi
      const q = 1 - r2 / far, weight = T.HOLD_PULL * q * q
      a += weight * (da - (Math.round(da - 0.5) + 0.5)) * hi
      b += weight * (db - (Math.round(db - 0.5) + 0.5)) * hi
      w += weight
    })
  }
  if (!(w > 0)) return 0
  let ma = (step * a) / w, mb = (step * b) / w
  const length = Math.sqrt(ma * ma + mb * mb), cap = T.MOVE_CAP * hi
  if (!(length > 0)) return 0
  if (length > cap) { ma *= cap / length; mb *= cap / length }
  if (!moveSphere(ctx, cloud, i, px + ma * ux + mb * vx, py + ma * uy + mb * vy, pz + ma * uz + mb * vz)) return 0
  return Math.hypot(p[o] - px, p[o + 1] - py, p[o + 2] - pz) / hi
}

/** One round of surface tension on the spheres of the film that are marked in `awake`, or on all of them. Returns
 *  the furthest that one moved, in sides of its square. */
export function tension(
  ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid, awake: Uint8Array | null = null, step: number = G.STEP,
): number {
  const { count } = cloud, { age } = fluid
  let furthest = 0
  for (let i = 0; i < count; i++) {
    if (age[i] < 0 || (awake && !awake[i])) continue
    const moved = pull(ctx, cloud, holds, fluid, i, step)
    if (moved > furthest) furthest = moved
  }
  cloud.round++
  return furthest
}

/** The film growing over the model, a ring of spheres at a time. */
export class Growth {
  /** The film has grown over the model and has set. */
  done = false
  /** From 0 to 1: how far the run is. */
  fraction = 0
  private ring = 0
  private queue: number[] = []           // sides to be tried in this ring: 4 x sphere + side
  private later: number[] = []           // and in the next
  private closing = 0                    // rounds since the film had grown over the model
  private cell = 0
  private readonly began: number         // the spheres that the cloud started with
  // What look() found: how far it is, the sphere, after how many sides; and for a sphere at the place beyond the
  // side itself, how far from that place it lies and how straight ahead of it.
  private far = 0
  private met = -1
  private hop = 0
  private gap = 0
  private straight = 0

  constructor(
    private readonly ctx: RunContext, private readonly cloud: Cloud, private readonly holds: Holds,
    private readonly fluid: Fluid,
  ) {
    this.began = cloud.count
    // Room for the spheres that are made for places with no loose sphere near.
    const rows = cloud.count
    cloud.resize(Math.ceil(rows * 1.2) + 1024)
    cloud.resize(rows)
    fluid.resize(Math.ceil(rows * 1.2) + 1024)
  }

  /** One ring: the film takes in the spheres for the places on its free sides, and surface tension acts on the
   *  spheres that came into it lately. Once the film has grown over the model, a round of surface tension on all of
   *  it. Returns the furthest that a sphere moved, in sides of its square. */
  advance(): number {
    const { cloud, fluid } = this
    if (this.done || cloud.count === 0) { this.done = true; this.fraction = 1; return 0 }
    this.ring++
    this.build()
    let moved = 0
    if (this.closing === 0 && this.queue.length === 0 && !this.start()) this.closing = 1
    if (this.closing > 0) {
      moved = tension(this.ctx, cloud, this.holds, fluid)
      if (this.closing % G.CLOSE_EVERY === 0 && this.closing < G.CLOSE_ROUNDS) {
        // Where the film lies on itself, one sphere of two goes. Then the sides that are still free are tried again:
        // the spheres have moved, and what did not fit may fit now.
        this.build()
        this.thin()
        const { link, age } = fluid
        for (let i = 0; i < cloud.count; i++) {
          if (age[i] < 0) continue
          for (let s = 0; s < 4; s++) if (link[i * 4 + s] === FREE) this.queue.push(i * 4 + s)
        }
        this.reachAll()
        this.queue = []
        this.later = []
      }
      if (++this.closing > G.CLOSE_ROUNDS) this.finish()
    } else {
      this.reachAll()
      this.queue = this.later
      this.later = []
      for (let k = 0; k < G.SETTLE; k++) moved = Math.max(moved, this.settle())
    }
    const grown = this.began > 0 ? 1 - fluid.loose / Math.max(this.began, 1) : 1
    this.fraction = this.done ? 1 : this.closing > 0 ? 0.75 + (0.25 * this.closing) / G.CLOSE_ROUNDS : 0.75 * Math.min(1, Math.max(0, grown))
    return moved
  }

  /** The grid over the spheres as they lie. */
  private build(): void {
    const { cloud } = this
    if (this.ring === 1 || this.ring % 16 === 0 || !(this.cell > 0)) {
      const sorted = cloud.sizes.slice(0, cloud.count).sort()
      this.cell = T.REACH * sorted[sorted.length >> 1]
    }
    if (!(this.cell > 0 && this.cell < Infinity)) this.cell = 1
    grid.build(cloud.positions, cloud.count, this.cell)
  }

  /** Surface tension on the spheres that came into the film in the last rings. */
  private settle(): number {
    const { cloud, fluid } = this, { age, joined } = fluid, since = this.ring - G.AWAKE
    let furthest = 0
    for (let i = 0; i < cloud.count; i++) {
      if (age[i] < 0 || joined[i] < since) continue
      const moved = pull(this.ctx, cloud, this.holds, fluid, i, G.STEP)
      if (moved > furthest) furthest = moved
    }
    cloud.round++
    return furthest
  }

  /** The sphere of the film nearest to a place, within `reach`, on the side of the model that (nx, ny, nz) faces;
   *  -1 if there is none. `least` is how far it is. */
  private nearest(x: number, y: number, z: number, reach: number, nx: number, ny: number, nz: number, but: number): number {
    const p = this.cloud.positions, n = this.cloud.normals, age = this.fluid.age
    let best = -1
    least = reach
    grid.around(x, y, z, reach, j => {
      if (j === but || age[j] < 0) return
      const o = j * 3
      if (nx * n[o] + ny * n[o + 1] + nz * n[o + 2] <= K.COMPATIBLE) return
      const d = Math.hypot(p[o] - x, p[o + 1] - y, p[o + 2] - z)
      if (d < least) { least = d; best = j }
    })
    return best
  }

  /** Connects side s of sphere i to sphere c, if the two lie as connected spheres do: each on a side of the other
   *  that is free, about a side apart. `wanted` is how long the connection wants to be, in sides. */
  private connect(i: number, s: number, c: number, wanted = 1): boolean {
    const { cloud, fluid } = this, { link, back, rest } = fluid, p = cloud.positions
    if (c === i || link[i * 4 + s] !== FREE) return false
    for (let k = 0; k < 4; k++) if (link[i * 4 + k] === c) return false
    const a = i * 3, b = c * 3, hh = (cloud.sizes[i] + cloud.sizes[c]) / 2
    const d = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2])
    if (d < G.NEAR * hh || d > G.FAR * hh) return false
    if (sideTowards(cloud, i, p[b], p[b + 1], p[b + 2]) !== s || cosine < G.FACING) return false
    const t = sideTowards(cloud, c, p[a], p[a + 1], p[a + 2])
    if (cosine < G.FACING || link[c * 4 + t] !== FREE) return false
    link[i * 4 + s] = c; back[i * 4 + s] = t
    link[c * 4 + t] = i; back[c * 4 + t] = s
    rest[i * 4 + s] = rest[c * 4 + t] = wanted
    return true
  }

  private reachAll(): void {
    // The queue may grow while it is gone through: only by sides for the next ring, which go to `later`.
    for (let k = 0; k < this.queue.length; k++) this.reach(this.queue[k] >> 2, this.queue[k] & 3)
  }

  /** Looks ahead from sphere i beyond its side s, over the surface, as far as G.LOOK sides. Returns what is first in
   *  the way: NOTHING, the END of the model (`far` is how far from the middle of the sphere), or a sphere of the
   *  FILM (`met`, and `far` to its middle). */
  private look(i: number, s: number): number {
    const { ctx, cloud } = this, p = cloud.positions, n = cloud.normals, h = cloud.sizes[i], o = i * 3
    const fn = ctx.field.faceNormals, off = (G.EDGE_OFF * h) ** 2
    side(cloud, i, s)
    let dx = sx, dy = sy, dz = sz, qx = p[o], qy = p[o + 1], qz = p[o + 2], nx = n[o], ny = n[o + 1], nz = n[o + 2]
    let gone = 0
    for (let k = 1; k <= G.LOOK; k++) {
      const tx = qx + h * dx, ty = qy + h * dy, tz = qz + h * dz
      if (!ctx.field.closestFacing(tx, ty, tz, nx, ny, nz, hit, FACING)) { this.far = gone; return END }
      // From a place on a smooth surface the nearest point lies straight below, along the normal of its face. Where
      // it lies to the side, the place is beyond a hard line or a border; where it lies near, the surface folds back.
      const f = hit.triangle * 3, rx = tx - hit.x, ry = ty - hit.y, rz = tz - hit.z
      const up = rx * fn[f] + ry * fn[f + 1] + rz * fn[f + 2]
      const mx = hit.x - qx, my = hit.y - qy, mz = hit.z - qz, went = Math.sqrt(mx * mx + my * my + mz * mz)
      if (rx * rx + ry * ry + rz * rz - up * up > off || went < G.FOLD * h) {
        this.far = gone + Math.max(0, mx * dx + my * dy + mz * dz)
        return END
      }
      gone += went
      // The way goes on in the surface.
      const lean = dx * hit.nx + dy * hit.ny + dz * hit.nz
      let ex = dx - lean * hit.nx, ey = dy - lean * hit.ny, ez = dz - lean * hit.nz
      const el = Math.sqrt(ex * ex + ey * ey + ez * ez)
      if (!(el > 1e-6)) { this.far = gone; return END }
      ex /= el; ey /= el; ez /= el
      const hx = hit.x, hy = hit.y, hz = hit.z
      const c = this.nearest(hx, hy, hz, (k === 1 ? G.ROOM : G.PATH) * h, hit.nx, hit.ny, hit.nz, i)
      if (c >= 0) {
        const along = (p[c * 3] - hx) * ex + (p[c * 3 + 1] - hy) * ey + (p[c * 3 + 2] - hz) * ez
        this.met = c; this.hop = k; this.gap = least; this.straight = least > 0 ? along / least : 1
        this.far = gone + along
        return FILM
      }
      qx = hx; qy = hy; qz = hz
      nx = hit.nx; ny = hit.ny; nz = hit.nz
      dx = ex; dy = ey; dz = ez
    }
    return NOTHING
  }

  /** How long the connections are that the spheres beside sphere i have on the side that s is of i: what the row
   *  ahead is being made as. 0 where the model ends there for them, -1 where they have nothing there yet. */
  private hint(i: number, s: number): number {
    const { link, back, rest } = this.fluid
    for (let turn = 1; turn < 4; turn += 2) {
      const a = (s + turn) & 3, j = link[i * 4 + a]
      if (j < 0) continue
      // The side of that sphere that looks the way side s of this one does.
      const same = (s + back[i * 4 + a] + 6 - a) & 3, k = link[j * 4 + same]
      if (k >= 0) return rest[j * 4 + same]
      if (k === EDGE) return 0
    }
    return -1
  }

  /** What is beyond the free side s of sphere i: the end of the model, a sphere of the film that it is then connected
   *  to, or a place for a sphere, which is then taken into the film there. The film looks ahead first: where
   *  something is in the way within a few sides, the rows of squares up to it are made a little longer or shorter,
   *  so that a whole number of them fits. The size that the density asks for is a target, not a rule. */
  private reach(i: number, s: number): void {
    const { ctx, cloud, fluid } = this
    if (fluid.link[i * 4 + s] !== FREE) return
    const h = cloud.sizes[i], o = i * 3, n = cloud.normals
    const ahead = this.look(i, s)
    // What the spheres beside this one did on the same side: a row is made the same way all along.
    const beside = this.hint(i, s), like = beside > 0 ? beside : 1
    let wanted = like
    if (ahead === END) {
      // As many rows as fit up to the end of the model: the far side of the last one lies on it.
      let rows = Math.round(this.far / (like * h) - 0.5)
      if (beside === 0 && this.far < 1.25 * h) rows = 0
      if (rows >= 1 && this.far / (rows + 0.5) < G.SMALL * h) rows--
      if (rows < 1) {
        // This row is the last one, and its square reaches to the end.
        fluid.link[i * 4 + s] = EDGE
        fluid.rest[i * 4 + s] = Math.min(G.LARGE, Math.max(G.SMALL, (2 * this.far) / h))
        return
      }
      wanted = this.far / (rows + 0.5) / h
    } else if (ahead === FILM) {
      const c = this.met
      if (this.hop === 1) {
        if (this.gap < G.LINK * h) { this.connect(i, s, c); return }
        // Nearer than there is room for a sphere beside it: only straight ahead, where one more may fit in between.
        if (this.straight < G.AHEAD) return
      }
      // As many rows as fit between this square and that one.
      const side = (h + cloud.sizes[c]) / 2, rows = Math.round(this.far / (like * side)) - 1
      if (rows < 1) { this.connect(i, s, c); return }
      wanted = this.far / (rows + 1) / side
    }
    wanted = Math.min(G.LARGE, Math.max(G.SMALL, wanted))
    if (!probe(ctx, cloud, i, s, wanted, G.EDGE_OFF)) { fluid.link[i * 4 + s] = EDGE; return }
    const tx = hit.x, ty = hit.y, tz = hit.z
    // No room where a sphere of the film lies beside the place.
    if (this.nearest(tx, ty, tz, G.ROOM * Math.min(1, wanted) * h, n[o], n[o + 1], n[o + 2], i) >= 0) return
    this.put(i, tx, ty, tz, wanted)
  }

  /** Takes a sphere into the film at a place beside sphere i, and connects it to what lies on its sides. */
  private put(i: number, x: number, y: number, z: number, wanted: number): void {
    const { ctx, cloud, fluid } = this
    const o = i * 3, n = cloud.normals, h = cloud.sizes[i], nx = n[o], ny = n[o + 1], nz = n[o + 2]
    // The loose sphere nearest to the place flows into it.
    let l = -1, nearest = G.SUPPLY * h
    {
      const p = cloud.positions, age = fluid.age
      grid.around(x, y, z, nearest, j => {
        if (age[j] !== -1) return
        const c = j * 3
        if (nx * n[c] + ny * n[c + 1] + nz * n[c + 2] <= K.COMPATIBLE) return
        const d = Math.hypot(p[c] - x, p[c + 1] - y, p[c + 2] - z)
        if (d < nearest) { nearest = d; l = j }
      })
    }
    const made = l < 0
    if (made) {
      // None near: the place gets a sphere of its own.
      l = cloud.count
      cloud.resize(l + 1)
      fluid.resize(l + 1)
      cloud.origins[l] = NO_ORIGIN
      cloud.lineEdge[l] = -1; cloud.lineVertex[l] = -1
    }
    // It comes to lie on the side of the model that sphere i is on, its square turned as the square of i is.
    const before = [cloud.positions[l * 3], cloud.positions[l * 3 + 1], cloud.positions[l * 3 + 2]]
    for (let k = 0; k < 3; k++) { cloud.normals[l * 3 + k] = cloud.normals[o + k]; cloud.axes[l * 3 + k] = cloud.axes[o + k] }
    cloud.sizes[l] = h
    if (!moveSphere(ctx, cloud, l, x, y, z)) {
      if (made) { cloud.resize(l); return }
      for (let k = 0; k < 3; k++) cloud.positions[l * 3 + k] = before[k]
      return
    }
    if (made) {
      // It starts on the vertex of the model nearest to its place.
      const t = cloud.triangles[l] * 3, f = ctx.field.positions, p = cloud.positions
      let from = -1, close = Infinity
      for (let k = 0; k < 3; k++) {
        const v = ctx.field.indices[t + k] * 3, d = Math.hypot(f[v] - p[l * 3], f[v + 1] - p[l * 3 + 1], f[v + 2] - p[l * 3 + 2])
        if (d < close) { close = d; from = v }
      }
      for (let k = 0; k < 3; k++) cloud.starts[l * 3 + k] = from >= 0 ? f[from + k] : p[l * 3 + k]
      fluid.added++
    } else fluid.loose--
    fluid.age[l] = 0
    fluid.joined[l] = this.ring
    cloud.kinds[l] = SET
    const p = cloud.positions
    grid.add(l, p[l * 3], p[l * 3 + 1], p[l * 3 + 2])
    this.join(l, i, wanted)
  }

  /** Connects every free side of sphere l to the sphere of the film that lies on it, and leaves the others for the
   *  next ring. Sphere l was put beside sphere `from`: along that row the connections want to be `wanted` sides long. */
  private join(l: number, from: number, wanted: number): void {
    const { ctx, cloud, fluid } = this, f = from * 3, p = cloud.positions
    const row = sideTowards(cloud, l, p[f], p[f + 1], p[f + 2]) & 1
    for (let s = 0; s < 4; s++) {
      if (fluid.link[l * 4 + s] !== FREE) continue
      const long = (s & 1) === row ? wanted : 1
      if (probe(ctx, cloud, l, s, long, G.EDGE_OFF)) {
        const o = l * 3, n = cloud.normals
        const c = this.nearest(hit.x, hit.y, hit.z, G.LINK * cloud.sizes[l], n[o], n[o + 1], n[o + 2], l)
        if (c >= 0 && this.connect(l, s, c, long)) continue
      }
      this.later.push(l * 4 + s)
    }
  }

  /** Takes a sphere out of the film: what was connected to it has a free side again. It is gone when the film has set. */
  private drop(i: number): void {
    const { link, back, age, rest } = this.fluid
    for (let s = 0; s < 4; s++) {
      const j = link[i * 4 + s]
      if (j >= 0) { link[j * 4 + back[i * 4 + s]] = FREE; rest[j * 4 + back[i * 4 + s]] = 1 }
      link[i * 4 + s] = FREE
      rest[i * 4 + s] = 1
    }
    age[i] = GONE
    this.fluid.dropped++
  }

  /** Where two spheres of the film lie in one place without being connected, the one that less is connected to goes;
   *  and so does a sphere that nothing is connected to, with another near it. */
  private thin(): void {
    const { cloud, fluid } = this, { link, age } = fluid, p = cloud.positions, n = cloud.normals, sizes = cloud.sizes
    const links = (i: number): number => {
      let k = 0
      for (let s = 0; s < 4; s++) if (link[i * 4 + s] >= 0) k++
      return k
    }
    for (let i = 0; i < cloud.count; i++) {
      if (age[i] < 0) continue
      const o = i * 3, mine = links(i), reach = (mine === 0 ? G.ALONE : G.CROWD) * sizes[i]
      let goes = -1
      grid.around(p[o], p[o + 1], p[o + 2], reach * 1.5, j => {
        if (j === i || age[j] < 0 || goes >= 0) return
        const c = j * 3
        if (n[o] * n[c] + n[o + 1] * n[c + 1] + n[o + 2] * n[c + 2] <= K.COMPATIBLE) return
        if (link[i * 4] === j || link[i * 4 + 1] === j || link[i * 4 + 2] === j || link[i * 4 + 3] === j) return
        const theirs = links(j), near = (mine === 0 || theirs === 0 ? G.ALONE : G.CROWD) * (sizes[i] + sizes[j]) / 2
        if (Math.hypot(p[c] - p[o], p[c + 1] - p[o + 1], p[c + 2] - p[o + 2]) >= near) return
        goes = theirs < mine || (theirs === mine && j > i) ? j : i
      })
      if (goes >= 0) this.drop(goes)
    }
  }

  /** A film starts where none has come: at the loose sphere nearest to a hold, or at the first one. False if the
   *  film has come everywhere. */
  private start(): boolean {
    const { ctx, cloud, holds, fluid } = this, { age } = fluid, p = cloud.positions, n = cloud.normals
    let first = -1, best = -1, close = Infinity
    for (let i = 0; i < cloud.count; i++) {
      if (age[i] !== -1) continue
      const o = i * 3, h = Math.max(cloud.sizes[i], this.cell / T.REACH)
      if (this.nearest(p[o], p[o + 1], p[o + 2], G.UNREACHED * h, n[o], n[o + 1], n[o + 2], i) >= 0) continue
      if (first < 0) first = i
      if (holds.count === 0) break
      holds.grid.around(p[o], p[o + 1], p[o + 2], T.REACH * h, k => {
        const c = k * 3, d = Math.hypot(holds.positions[c] - p[o], holds.positions[c + 1] - p[o + 1], holds.positions[c + 2] - p[o + 2]) / h
        if (d < close) { close = d; best = i }
      })
    }
    const i = best >= 0 ? best : first
    if (i < 0) return false
    age[i] = 0
    fluid.joined[i] = this.ring
    cloud.kinds[i] = SET
    fluid.loose--
    // Where it is, it reads how large the squares are there and how they are turned.
    moveSphere(ctx, cloud, i, cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2])
    for (let k = 0; k < G.SEED_ROUNDS; k++) pull(ctx, cloud, holds, fluid, i, G.STEP)
    // It looks ahead too: it takes its place so that whole squares fit between it and the ends of the model that it
    // sees, along both of its axes.
    for (let axis = 0; axis < 2; axis++) {
      const h = cloud.sizes[i]
      const fore = this.look(i, axis) === END ? this.far : -1, aft = this.look(i, axis + 2) === END ? this.far : -1
      if (fore < 0 && aft < 0) continue
      let off = 0
      if (fore >= 0 && aft >= 0) {
        const rows = Math.max(1, Math.round((fore + aft) / h)), each = (fore + aft) / rows
        off = fore - (Math.min(rows - 1, Math.max(0, Math.round(fore / each - 0.5))) + 0.5) * each
      } else if (fore >= 0) off = fore - (Math.max(0, Math.round(fore / h - 0.5)) + 0.5) * h
      else off = (Math.max(0, Math.round(aft / h - 0.5)) + 0.5) * h - aft
      side(cloud, i, axis)
      const o = i * 3, q = cloud.positions
      moveSphere(ctx, cloud, i, q[o] + off * sx, q[o + 1] + off * sy, q[o + 2] + off * sz)
    }
    grid.add(i, cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2])
    for (let s = 0; s < 4; s++) this.queue.push(i * 4 + s)
    return true
  }

  /** The film has set. The loose spheres that no place was left for go: each lay where spheres of the film lie. */
  private finish(): void {
    const { cloud, fluid } = this, { age, link, back, joined, rest } = fluid, count = cloud.count
    const to = new Int32Array(count).fill(-1), age0 = age.slice(0, count)
    let kept = 0
    for (let i = 0; i < count; i++) if (age[i] >= 0) to[i] = kept++
    for (let i = 0; i < count; i++) {
      const k = to[i]
      if (k < 0) continue
      if (k !== i) cloud.take(cloud, i, k)
      age[k] = age[i]; joined[k] = joined[i]
      for (let s = 0; s < 4; s++) {
        const j = link[i * 4 + s]
        link[k * 4 + s] = j >= 0 ? to[j] : j
        back[k * 4 + s] = back[i * 4 + s]
        rest[k * 4 + s] = rest[i * 4 + s]
      }
    }
    cloud.resize(kept)
    for (let i = 0; i < count; i++) if (age0[i] === -1) fluid.dropped++
    fluid.loose = 0
    fluid.whole = cloud.round
    this.done = true
  }
}

/** The film as it is: the four anchors of every sphere, the corners of its square. The spheres that are connected
 *  around a corner have one anchor there between them, where their squares meet: on the surface of the model, or on
 *  the hold that it is near. Counter-clockwise seen from outside, from the corner along both axes. */
export function anchorsOf(ctx: RunContext, cloud: Cloud, holds: Holds, fluid: Fluid): Film {
  const { count, positions: p, normals: n, sizes } = cloud, { link, back, rest } = fluid
  const anchors = new Float32Array(count * 12), held = new Int32Array(count * 4).fill(-1)
  const knot = new Int32Array(count * 4).fill(-1)
  const done = new Uint8Array(count * 4), around: number[] = []
  let knots = 0
  for (let first = 0; first < count * 4; first++) {
    if (done[first]) continue
    // The corners that meet here: around the corner from square to square, across the side that the corner begins,
    // until the first one comes again or a side has no sphere on it; then the other way around, across the side
    // that it ends.
    around.length = 0
    let b = first >> 2, c = first & 3, closed = false
    for (let guard = 0; guard < 12; guard++) {
      around.push(b * 4 + c)
      const j = link[b * 4 + c]
      if (j < 0) break
      c = (back[b * 4 + c] + 3) & 3
      b = j
      if (b * 4 + c === first) { closed = true; break }
      if (done[b * 4 + c]) break
    }
    if (!closed) {
      b = first >> 2; c = first & 3
      for (let guard = 0; guard < 12; guard++) {
        const s = (c + 1) & 3, j = link[b * 4 + s]
        if (j < 0) break
        c = back[b * 4 + s]
        b = j
        if (b * 4 + c === first || done[b * 4 + c] || around.includes(b * 4 + c)) break
        around.push(b * 4 + c)
      }
    }
    // Where each of them has its corner: half of the way to the sphere on either side of the corner, or half a side
    // where there is none.
    let x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0, h = 0
    for (const corner of around) {
      const i = corner >> 2, o = i * 3
      x += p[o]; y += p[o + 1]; z += p[o + 2]
      for (let k = 0; k < 2; k++) {
        const s = ((corner & 3) + k) & 3, j = link[i * 4 + s]
        if (j >= 0) {
          x += (p[j * 3] - p[o]) / 2; y += (p[j * 3 + 1] - p[o + 1]) / 2; z += (p[j * 3 + 2] - p[o + 2]) / 2
        } else {
          // As far as its square reaches on that side: half a side, or to the end of the model.
          const half = (sizes[i] * rest[i * 4 + s]) / 2
          side(cloud, i, s)
          x += half * sx; y += half * sy; z += half * sz
        }
      }
      nx += n[o]; ny += n[o + 1]; nz += n[o + 2]
      h += sizes[i]
    }
    const m = around.length, nl = Math.hypot(nx, ny, nz) || 1
    x /= m; y /= m; z /= m; h /= m
    nx /= nl; ny /= nl; nz /= nl
    let hold = -1, near = (T.ANCHOR_HOLD * h) ** 2
    if (holds.count > 0) {
      holds.grid.around(x, y, z, T.ANCHOR_HOLD * h, k => {
        const d = (holds.positions[k * 3] - x) ** 2 + (holds.positions[k * 3 + 1] - y) ** 2 + (holds.positions[k * 3 + 2] - z) ** 2
        if (d < near) { near = d; hold = k }
      })
    }
    if (hold >= 0) {
      x = holds.positions[hold * 3]; y = holds.positions[hold * 3 + 1]; z = holds.positions[hold * 3 + 2]
    } else if (ctx.field.closestFacing(x, y, z, nx, ny, nz, hit, FACING)) {
      x = hit.x; y = hit.y; z = hit.z
    }
    for (const corner of around) {
      anchors[corner * 3] = x; anchors[corner * 3 + 1] = y; anchors[corner * 3 + 2] = z
      held[corner] = hold
      knot[corner] = knots
      done[corner] = 1
    }
    knots++
  }
  return { anchors, held, knot, knots }
}

/** What the spheres are connected to. */
export interface Links {
  /** Two spheres per connection: a side of the square of one is a side of the square of the other. */
  pairs: Uint32Array
  /** Per sphere: how many of its four sides have nothing on them, neither a sphere nor an end of the model. */
  open: Uint8Array
  /** How many spheres have no such side. */
  whole: number
}

/** The connections of the film, as they are kept. */
export function linksOf(cloud: Cloud, fluid: Fluid): Links {
  const { count } = cloud, { link } = fluid, open = new Uint8Array(count), pairs: number[] = []
  let whole = 0
  for (let i = 0; i < count; i++) {
    for (let s = 0; s < 4; s++) {
      const j = link[i * 4 + s]
      if (j === FREE) open[i]++
      else if (j > i) pairs.push(i, j)
    }
    if (open[i] === 0) whole++
  }
  return { pairs: Uint32Array.from(pairs), open, whole }
}
