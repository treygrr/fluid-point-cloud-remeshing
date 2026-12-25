// Reads what the original is painted with at a place of one of its triangles: pictures, colours of its corners, and
// the detail of a normal picture.
import type { Material, Paint, PictureUse, Skin } from './types'

/** The triangles of the file, as SourceInput had them, with what they carry. */
export interface Painted extends Skin, Paint { positions: Float32Array; indices: Uint32Array }

const TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const x = i / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
export const toSrgb = (x: number): number => 255 * (x <= 0.0031308 ? Math.max(0, x) * 12.92 : 1.055 * Math.min(1, x) ** (1 / 2.4) - 0.055)

/** Four values of a picture around a place, mixed. Goes to `out`, 0 to 255. */
function read(paint: Paint, use: PictureUse, u: number, v: number, out: Float64Array): boolean {
  const picture = paint.pictures[use.picture]
  if (!picture) return false
  const { width: w, height: h, pixels } = picture, m = use.matrix
  let x = m[0] * u + m[1] * v + m[2], y = m[3] * u + m[4] * v + m[5]
  if (use.repeat) { x -= Math.floor(x); y -= Math.floor(y) } else { x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y)) }
  x = x * w - 0.5; y = y * h - 0.5
  let x0 = Math.floor(x), y0 = Math.floor(y), x1 = x0 + 1, y1 = y0 + 1
  const fx = x - x0, fy = y - y0
  if (use.repeat) { x0 = (x0 + w) % w; x1 %= w; y0 = (y0 + h) % h; y1 %= h } else {
    x0 = Math.min(w - 1, Math.max(0, x0)); x1 = Math.min(w - 1, x1); y0 = Math.min(h - 1, Math.max(0, y0)); y1 = Math.min(h - 1, y1)
  }
  const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4
  for (let k = 0; k < 3; k++) {
    out[k] = (pixels[a + k] * (1 - fx) + pixels[b + k] * fx) * (1 - fy) + (pixels[c + k] * (1 - fx) + pixels[d + k] * fx) * fy
  }
  return true
}

export class Brush {
  /** The normal of the file there; unit. `hasNormal` says whether there is one. */
  nx = 0; ny = 0; nz = 0
  readonly color = new Float64Array(3)                     // sRGB, 0 to 255
  readonly emissive = new Float64Array(3)
  roughness = 255; metalness = 0
  private b0 = 1; private b1 = 0; private b2 = 0
  private t = 0; private u = 0; private v = 0
  private readonly texel = new Float64Array(4)

  constructor(private readonly p: Painted) {}

  /** Goes to the place (x, y, z) on the triangle t. */
  at(t: number, x: number, y: number, z: number): void {
    const { positions: q, indices, uvs } = this.p, a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3
    const ux = q[b] - q[a], uy = q[b + 1] - q[a + 1], uz = q[b + 2] - q[a + 2], vx = q[c] - q[a], vy = q[c + 1] - q[a + 1], vz = q[c + 2] - q[a + 2]
    const wx = x - q[a], wy = y - q[a + 1], wz = z - q[a + 2]
    const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz
    const wu = wx * ux + wy * uy + wz * uz, wv = wx * vx + wy * vy + wz * vz, det = uu * vv - uv * uv
    let s = 1 / 3, r = 1 / 3
    if (det > 1e-12 * uu * vv) { s = Math.min(1, Math.max(0, (vv * wu - uv * wv) / det)); r = Math.min(1 - s, Math.max(0, (uu * wv - uv * wu) / det)) }
    this.t = t
    this.b0 = 1 - s - r; this.b1 = s; this.b2 = r
    if (uvs) {
      this.u = this.b0 * uvs[t * 6] + s * uvs[t * 6 + 2] + r * uvs[t * 6 + 4]
      this.v = this.b0 * uvs[t * 6 + 1] + s * uvs[t * 6 + 3] + r * uvs[t * 6 + 5]
    }
  }

  private get material(): Material | undefined {
    return this.p.materials[this.p.material ? this.p.material[this.t] : 0]
  }

  /** The normal here: that of the file if it has one, else the one given; and the detail of the normal picture on it.
   *  The one given says which side is outside. */
  normal(gx: number, gy: number, gz: number): void {
    const { normals, uvs, positions: q, indices } = this.p, { t, b0, b1, b2 } = this
    let x = gx, y = gy, z = gz
    if (normals) {
      const o = t * 9
      x = b0 * normals[o] + b1 * normals[o + 3] + b2 * normals[o + 6]
      y = b0 * normals[o + 1] + b1 * normals[o + 4] + b2 * normals[o + 7]
      z = b0 * normals[o + 2] + b1 * normals[o + 5] + b2 * normals[o + 8]
      const l = Math.sqrt(x * x + y * y + z * z), d = x * gx + y * gy + z * gz
      if (l > 3000 && Math.abs(d) > 0.2 * l) { const s = d < 0 ? -1 / l : 1 / l; x *= s; y *= s; z *= s } else { x = gx; y = gy; z = gz }
    }
    const material = this.material, use = material?.maps.normal
    if (uvs && material && use && read(this.p, use, this.u, this.v, this.texel)) {
      const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3
      const ux = q[b] - q[a], uy = q[b + 1] - q[a + 1], uz = q[b + 2] - q[a + 2], vx = q[c] - q[a], vy = q[c + 1] - q[a + 1], vz = q[c + 2] - q[a + 2]
      const u1 = uvs[t * 6 + 2] - uvs[t * 6], v1 = uvs[t * 6 + 3] - uvs[t * 6 + 1], u2 = uvs[t * 6 + 4] - uvs[t * 6], v2 = uvs[t * 6 + 5] - uvs[t * 6 + 1]
      // The ways in which u and v grow on the triangle: across the normal, as a renderer has them.
      const px = vy * z - vz * y, py = vz * x - vx * z, pz = vx * y - vy * x, rx = y * uz - z * uy, ry = z * ux - x * uz, rz = x * uy - y * ux
      let tx = px * u1 + rx * u2, ty = py * u1 + ry * u2, tz = pz * u1 + rz * u2
      let bx = px * v1 + rx * v2, by = py * v1 + ry * v2, bz = pz * v1 + rz * v2
      const most = Math.max(tx * tx + ty * ty + tz * tz, bx * bx + by * by + bz * bz)
      if (most > 0) {
        // They are turned the wrong way when the outside of the triangle is not where its winding says.
        const outside = (uy * vz - uz * vy) * x + (uz * vx - ux * vz) * y + (ux * vy - uy * vx) * z < 0 ? -1 : 1, s = outside / Math.sqrt(most)
        tx *= s; ty *= s; tz *= s; bx *= s; by *= s; bz *= s
        const mx = (this.texel[0] / 127.5 - 1) * material.bump[0], my = (this.texel[1] / 127.5 - 1) * material.bump[1], mz = Math.max(0, this.texel[2] / 127.5 - 1)
        const X = tx * mx + bx * my + x * mz, Y = ty * mx + by * my + y * mz, Z = tz * mx + bz * my + z * mz, l = Math.sqrt(X * X + Y * Y + Z * Z)
        if (l > 1e-6) { x = X / l; y = Y / l; z = Z / l }
      }
    }
    this.nx = x; this.ny = y; this.nz = z
  }

  paint(): void {
    const material = this.material, { colors } = this.p, { color, emissive, texel } = this
    if (!material) { color.fill(204); emissive.fill(0); this.roughness = 255; this.metalness = 0; return }
    const { maps } = material, hasPicture = maps.color !== undefined && this.p.uvs !== null && read(this.p, maps.color, this.u, this.v, texel)
    for (let k = 0; k < 3; k++) {
      let c = hasPicture ? texel[k] : 255, f = material.color[k]
      if (colors) {
        const o = this.t * 9 + k
        f *= this.b0 * TO_LINEAR[colors[o]] + this.b1 * TO_LINEAR[colors[o + 3]] + this.b2 * TO_LINEAR[colors[o + 6]]
      }
      if (f < 0.9999) { const i = Math.floor(c), w = c - i; c = toSrgb((TO_LINEAR[i] * (1 - w) + TO_LINEAR[Math.min(255, i + 1)] * w) * f) }
      color[k] = c
    }
    const one = (kind: 'roughness' | 'metalness', channel: number, factor: number): number => {
      const use = maps[kind]
      return 255 * factor * (use && this.p.uvs && read(this.p, use, this.u, this.v, texel) ? texel[channel] / 255 : 1)
    }
    // Where glTF and three.js keep them: roughness in green, metalness in blue. In a grey picture all three are one.
    this.roughness = one('roughness', 1, material.roughness)
    this.metalness = one('metalness', 2, material.metalness)
    const glow = maps.emissive !== undefined && this.p.uvs !== null && read(this.p, maps.emissive, this.u, this.v, texel)
    for (let k = 0; k < 3; k++) emissive[k] = toSrgb((glow ? TO_LINEAR[Math.round(texel[k])] : 1) * material.emissive[k])
  }
}
