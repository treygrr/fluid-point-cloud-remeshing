// How the spheres become a film (docs/DESIGN.md). The film starts at one place of the plan and grows over the model
// ring by ring: into every place beside it flows the loose sphere that is nearest, off its vertex, and is connected to
// the spheres on its four sides. The plan has a place for every square before the film starts, so no sphere is put
// where another will be in its way, and none is left hanging on one side.
//
// When all of the film is there, surface tension acts on it until it has set.
import { NO_ORIGIN, SET, type Cloud, type RunContext } from './contract'
import { PointGrid } from './grid'
import type { Plan } from './plan'
import { moveSphere, setRest, tension, type Fluid } from './tension'

export const G = {
  SUPPLY: 3,             // sides: a place takes the loose sphere nearest to it within this; else one is made for it
  SET_ROUNDS: 16,        // rounds of surface tension on the whole film once it has grown over the model
} as const

export class Growth {
  /** The film has grown over the model and has set. */
  done = false
  /** From 0 to 1: how far the run is. */
  fraction = 0
  private readonly at: Int32Array        // per place: the sphere in it, or -1
  private readonly met: Uint8Array       // per place: 1 = the film has come beside it
  private ring: number[] = []            // the places that the film takes in next
  private taken = 0
  private setting = 0
  private readonly loose = new PointGrid()
  private readonly gone: Uint8Array      // per sphere at the start: 1 = it has flowed into a place
  private readonly began: number

  constructor(private readonly ctx: RunContext, private readonly cloud: Cloud, private readonly plan: Plan, private readonly fluid: Fluid) {
    const { count } = plan, began = this.began = cloud.count
    this.at = new Int32Array(count).fill(-1)
    this.met = new Uint8Array(count)
    this.gone = new Uint8Array(began)
    // The film starts on every part of the model at once: at the first of its places.
    const seen = new Uint8Array(count), stack: number[] = []
    for (let q = 0; q < count; q++) {
      if (seen[q]) continue
      seen[q] = 1; stack.push(q)
      this.ring.push(q); this.met[q] = 1
      while (stack.length > 0) {
        const x = stack.pop()!
        for (let s = 0; s < 4; s++) { const y = plan.link[x * 4 + s]; if (y >= 0 && !seen[y]) { seen[y] = 1; stack.push(y) } }
      }
    }
    const sizes = Float64Array.from(plan.sizes).sort()
    this.loose.build(cloud.positions.slice(0, began * 3), began, Math.max(1.5 * (sizes[count >> 1] ?? 1), 1e-12))
    // Room for the spheres that are made for places with none near.
    cloud.resize(began + count); cloud.resize(began)
  }

  /** One ring of spheres; or, when the film has grown over the model, one round of surface tension on all of it.
   *  Returns the furthest that a sphere of the film moved in that round, in sides of its square. */
  advance(): number {
    const { plan } = this
    if (this.done) return 0
    if (this.ring.length > 0) {
      const next: number[] = []
      for (const q of this.ring) {
        this.fill(q)
        for (let s = 0; s < 4; s++) { const y = plan.link[q * 4 + s]; if (y >= 0 && !this.met[y]) { this.met[y] = 1; next.push(y) } }
      }
      this.taken += this.ring.length
      this.ring = next
      this.fraction = 0.7 * this.taken / Math.max(1, plan.count)
      return 0
    }
    if (this.setting === 0) this.connect()
    const moved = this.setting < G.SET_ROUNDS ? tension(this.ctx, this.cloud, this.fluid) : 0
    if (++this.setting >= G.SET_ROUNDS) this.done = true
    this.fraction = this.done ? 1 : 0.7 + (0.3 * this.setting) / G.SET_ROUNDS
    return moved
  }

  /** The nearest loose sphere flows into place q. */
  private fill(q: number): void {
    const { ctx, cloud, plan, fluid, gone } = this, o = q * 3, h = plan.sizes[q]
    const x = plan.positions[o], y = plan.positions[o + 1], z = plan.positions[o + 2], p = cloud.positions, n = cloud.normals
    let i = -1, nearest = G.SUPPLY * h
    this.loose.around(x, y, z, nearest, j => {
      if (gone[j] || n[j * 3] * plan.normals[o] + n[j * 3 + 1] * plan.normals[o + 1] + n[j * 3 + 2] * plan.normals[o + 2] <= 0) return
      const d = Math.hypot(p[j * 3] - x, p[j * 3 + 1] - y, p[j * 3 + 2] - z)
      if (d < nearest) { nearest = d; i = j }
    })
    const made = i < 0
    if (made) {
      // None near: the place gets a sphere of its own.
      i = cloud.count
      cloud.resize(i + 1)
      cloud.origins[i] = NO_ORIGIN
      cloud.lineEdge[i] = -1; cloud.lineVertex[i] = -1
      fluid.added++
    } else { gone[i] = 1; fluid.loose-- }
    this.at[q] = i
    const at = i * 3
    for (let k = 0; k < 3; k++) {
      cloud.positions[at + k] = plan.positions[o + k]; cloud.normals[at + k] = plan.normals[o + k]; cloud.axes[at + k] = plan.axes[o + k]
    }
    cloud.sizes[i] = h
    cloud.kinds[i] = SET
    moveSphere(ctx, cloud, i, x, y, z)
    if (made) {
      // It starts on the vertex of the model nearest to its place.
      const t = cloud.triangles[i] * 3, f = ctx.field.positions
      let from = -1, close = Infinity
      for (let k = 0; k < 3; k++) {
        const v = ctx.field.indices[t + k] * 3, d = Math.hypot(f[v] - x, f[v + 1] - y, f[v + 2] - z)
        if (d < close) { close = d; from = v }
      }
      for (let k = 0; k < 3; k++) cloud.starts[at + k] = from >= 0 ? f[from + k] : cloud.positions[at + k]
    }
  }

  /** All places are taken: the loose spheres that none was left for go, and every sphere of the film is connected to
   *  what the plan has on its sides. */
  private connect(): void {
    const { cloud, plan, fluid, at, gone, began } = this, count = cloud.count
    const to = new Int32Array(count).fill(-1)
    let kept = 0
    for (let i = 0; i < count; i++) if (i >= began || gone[i]) { to[i] = kept; if (kept !== i) cloud.take(cloud, i, kept); kept++ }
    fluid.dropped = count - kept
    cloud.resize(kept)
    fluid.loose = 0
    fluid.age = new Int32Array(kept)
    fluid.link = new Int32Array(kept * 4); fluid.back = new Uint8Array(kept * 4); fluid.hard = new Uint8Array(kept * 4)
    fluid.knot = new Int32Array(kept * 4)
    for (let q = 0; q < plan.count; q++) {
      const i = to[at[q]]
      for (let s = 0; s < 4; s++) {
        const j = plan.link[q * 4 + s]
        fluid.link[i * 4 + s] = j >= 0 ? to[at[j]] : j
        fluid.back[i * 4 + s] = plan.back[q * 4 + s]
        fluid.hard[i * 4 + s] = plan.hard[q * 4 + s]
        fluid.knot[i * 4 + s] = plan.knot[q * 4 + s]
      }
    }
    fluid.knots = plan.knots
    fluid.held = plan.held
    setRest(cloud, fluid, plan.knotAt)
  }
}
