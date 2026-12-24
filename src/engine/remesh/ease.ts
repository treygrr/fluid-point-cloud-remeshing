// The Relax passes (docs/DESIGN.md): once the film has set, its squares ease each other. A knot goes towards the middle
// of the squares around it, over the surface, but only as far as that makes those squares squarer than they were; so
// the film gets better with every pass and never worse, and nothing turns over.
import { SurfaceHit } from '../source'
import { K, type Cloud, type RunContext } from './contract'
import { moveSphere, setRest, type Film, type Fluid } from './tension'

export const EASE = {
  TRIES: 3,              // how far a knot tries to go: all of the way, half of it, a quarter
  FLAT: 0.05,            // the least that a corner opens, as a sine, before it counts as shut
  SHUT: 1e4,             // what a corner that is shut costs
} as const

const hit = new SurfaceHit()

export class Ease {
  private readonly start: Uint32Array
  private readonly at: Uint32Array       // corners, 4 x sphere + corner, listed by knot
  private readonly squares: number

  constructor(private readonly ctx: RunContext, private readonly cloud: Cloud, private readonly fluid: Fluid, private readonly film: Film) {
    const { knots } = film, { knot } = fluid, count = this.squares = cloud.count
    this.start = new Uint32Array(knots + 1)
    this.at = new Uint32Array(count * 4)
    for (let a = 0; a < count * 4; a++) this.start[knot[a] + 1]++
    for (let k = 0; k < knots; k++) this.start[k + 1] += this.start[k]
    const fill = this.start.slice(0, knots)
    for (let a = 0; a < count * 4; a++) this.at[fill[knot[a]]++] = a
  }

  /** What the squares around knot k cost: nothing if all are square, more the more slanted or stretched they are. */
  private cost(k: number): number {
    const { points: p, normals: n } = this.film, { knot } = this.fluid
    let sum = 0
    for (let e = this.start[k]; e < this.start[k + 1]; e++) {
      const i = this.at[e] >> 2
      let nx = 0, ny = 0, nz = 0
      for (let c = 0; c < 4; c++) { const o = knot[i * 4 + c] * 3; nx += n[o]; ny += n[o + 1]; nz += n[o + 2] }
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
      for (let c = 0; c < 4; c++) {
        const o = knot[i * 4 + c] * 3, a = knot[i * 4 + ((c + 1) & 3)] * 3, b = knot[i * 4 + ((c + 3) & 3)] * 3
        const ax = p[a] - p[o], ay = p[a + 1] - p[o + 1], az = p[a + 2] - p[o + 2], bx = p[b] - p[o], by = p[b + 1] - p[o + 1], bz = p[b + 2] - p[o + 2]
        const open = ((ay * bz - az * by) * nx + (az * bx - ax * bz) * ny + (ax * by - ay * bx) * nz) / l
        const long = (ax * ax + ay * ay + az * az + bx * bx + by * by + bz * bz) / 2
        // 1 for two sides of one length at a right angle. A corner that is shut costs more the further it is.
        sum += open > EASE.FLAT * long ? long / open - 1 : EASE.SHUT * (1 - open / (long || 1))
      }
    }
    return sum
  }

  /** One pass over all knots that are free. Returns the furthest that one went, in sides of a square. */
  pass(): number {
    const { ctx, film, fluid, start, at } = this, { points: p, normals: n, held, knots } = film, { knot } = fluid
    let furthest = 0
    for (let k = 0; k < knots; k++) {
      if (held[k] || start[k] === start[k + 1]) continue
      const o = k * 3, x = p[o], y = p[o + 1], z = p[o + 2], nx = n[o], ny = n[o + 1], nz = n[o + 2]
      let tx = 0, ty = 0, tz = 0, m = 0, side = 0
      for (let e = start[k]; e < start[k + 1]; e++) {
        const i = at[e] >> 2
        side += this.cloud.sizes[i]
        for (let c = 0; c < 4; c++) { const q = knot[i * 4 + c] * 3; tx += p[q]; ty += p[q + 1]; tz += p[q + 2]; m++ }
      }
      side /= start[k + 1] - start[k]
      const before = this.cost(k), near = { minDot: K.COMPATIBLE, reach: 0.25 * side }
      for (let tries = 0, part = 1; tries < EASE.TRIES; tries++, part /= 2) {
        const found = ctx.field.closestFacing(x + part * (tx / m - x), y + part * (ty / m - y), z + part * (tz / m - z), nx, ny, nz, hit, near)
        if (!found) continue
        p[o] = hit.x; p[o + 1] = hit.y; p[o + 2] = hit.z; n[o] = hit.nx; n[o + 1] = hit.ny; n[o + 2] = hit.nz
        if (this.cost(k) < before * (1 - 1e-6)) { furthest = Math.max(furthest, Math.hypot(p[o] - x, p[o + 1] - y, p[o + 2] - z) / side); break }
        p[o] = x; p[o + 1] = y; p[o + 2] = z; n[o] = nx; n[o + 1] = ny; n[o + 2] = nz
      }
    }
    return furthest
  }

  /** The spheres go to the middle of their squares as they now are, and are at rest there. */
  settle(): void {
    const { ctx, cloud, fluid, film, squares } = this, p = film.points, a = cloud.axes
    for (let i = 0; i < squares; i++) {
      const [q, r, s, t] = [0, 1, 2, 3].map(c => fluid.knot[i * 4 + c] * 3)
      for (let d = 0; d < 3; d++) a[i * 3 + d] = p[q + d] + p[t + d] - p[r + d] - p[s + d]
      moveSphere(ctx, cloud, i, (p[q] + p[r] + p[s] + p[t]) / 4, (p[q + 1] + p[r + 1] + p[s + 1] + p[t + 1]) / 4, (p[q + 2] + p[r + 2] + p[s + 2] + p[t + 2]) / 4)
    }
    setRest(cloud, fluid, p)
  }
}
