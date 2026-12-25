// From strips to whole maps: puts them together, evens out the occlusion, and carries every chart on beyond its border.
import { TURNS, type Strip } from './trace'
import type { MapKind } from './types'

export interface Raw {
  size: number
  chart: Uint32Array
  distance: Float32Array
  bytes: Partial<Record<Exclude<MapKind, 'distance'>, Uint8Array>>
  texels: number; missed: number
}

const EACH = { normal: 3, color: 3, emissive: 3, occlusion: 1, roughness: 1, metalness: 1 } as const
const KINDS = Object.keys(EACH) as (keyof typeof EACH)[]

export class Sheet {
  readonly raw: Raw
  constructor(size: number) {
    this.raw = { size, chart: new Uint32Array(size * size), distance: new Float32Array(size * size), bytes: {}, texels: 0, missed: 0 }
  }

  put(strip: Strip): void {
    const { raw } = this, at = strip.from * raw.size
    raw.chart.set(strip.chart, at)
    raw.distance.set(strip.distance, at)
    for (const kind of KINDS) {
      const part = strip[kind]
      if (part) (raw.bytes[kind] ??= new Uint8Array(raw.size * raw.size * EACH[kind])).set(part, at * EACH[kind])
    }
    raw.texels += strip.texels; raw.missed += strip.missed
  }

  finish(): Raw {
    const { raw } = this
    if (raw.bytes.occlusion) raw.bytes.occlusion = even(raw.bytes.occlusion, raw.chart, raw.size)
    this.carryOn()
    return raw
  }

  /** Gives every texel outside of the charts what the nearest one inside has, so that no background shows at a seam,
   *  also when the texture is made smaller. */
  private carryOn(): void {
    const { size, chart, distance, bytes } = this.raw, from = new Int32Array(size * size).fill(-1), queue = new Int32Array(size * size)
    let end = 0
    for (let i = 0; i < from.length; i++) if (chart[i] !== 0) { from[i] = i; queue[end++] = i }
    if (end === 0) return
    for (let at = 0; at < end; at++) {
      const i = queue[at], x = i % size, y = (i / size) | 0
      if (x > 0 && from[i - 1] < 0) { from[i - 1] = from[i]; queue[end++] = i - 1 }
      if (x < size - 1 && from[i + 1] < 0) { from[i + 1] = from[i]; queue[end++] = i + 1 }
      if (y > 0 && from[i - size] < 0) { from[i - size] = from[i]; queue[end++] = i - size }
      if (y < size - 1 && from[i + size] < 0) { from[i + size] = from[i]; queue[end++] = i + size }
    }
    for (let i = 0; i < from.length; i++) {
      if (chart[i] !== 0) continue
      const o = from[i]
      distance[i] = distance[o]
      for (const kind of KINDS) {
        const map = bytes[kind], n = EACH[kind]
        if (map) for (let k = 0; k < n; k++) map[i * n + k] = map[o * n + k]
      }
    }
  }
}

/** Every texel had one of TURNS x TURNS sets of rays. Mixed with its neighbours of the same chart, over five texels
 *  with the outer ones counted half, it has all of them, each as much as the others: the pattern is gone. */
function even(map: Uint8Array, chart: Uint32Array, size: number): Uint8Array {
  const reach = TURNS / 2, pass = (from: Float32Array | Uint8Array, along: number, across: number): Float32Array => {
    const out = new Float32Array(from.length)
    for (let line = 0; line < size; line++) for (let at = 0; at < size; at++) {
      const i = line * across + at * along, c = chart[i]
      if (c === 0) continue
      let sum = 0, weight = 0
      for (let d = -reach; d <= reach; d++) {
        const o = at + d
        if (o < 0 || o >= size || chart[i + d * along] !== c) continue
        const w = d === -reach || d === reach ? 0.5 : 1
        sum += w * from[i + d * along]; weight += w
      }
      out[i] = sum / weight
    }
    return out
  }
  const both = pass(pass(map, 1, size), size, 1), out = new Uint8Array(map.length)
  for (let i = 0; i < out.length; i++) out[i] = Math.round(both[i])
  return out
}
