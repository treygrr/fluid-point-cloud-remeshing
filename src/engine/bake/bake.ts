// Bakes what the original has onto the mesh that was rebuilt from it: unwraps the mesh, traces every texel to the
// original, and finishes the maps. The tracing is done by a farm: in this thread, or by several workers.
import { SurfaceHit, type PreparedSource } from '../source'
import type { Snapshot } from '../types'
import { Sheet, type Raw } from './finish'
import { lowMesh } from './low'
import type { Painted } from './paint'
import { Tracer, type BakeScene, type Strip } from './trace'
import type { Baked, BakedMesh, BakeSettings, MapKind } from './types'
import { unwrap } from './unwrap'

const UNWRAPPING = 'Unwrapping the Mesh', BAKING = 'Baking the Maps', FINISHING = 'Finishing the Maps'

export const BK = {
  /** Rows of texels that a worker does at a time, at 2048. */
  ROWS: 32,
  /** The least distance between two charts, as a share of the side of the texture, and in texels. */
  MARGIN: 1 / 512, MARGIN_TEXELS: 6,
  /** The original is looked for this much further than the mesh was found to be away from it, and at least and at most
   *  this share of D. */
  REACH: 3, REACH_LEAST: 0.003, REACH_MOST: 0.04,
}

export interface Farm {
  /** Does all the rows, in any order, and hands every strip over as it is done. Stops early when it is cancelled. */
  trace(scene: BakeScene, rows: [number, number][], done: (strip: Strip) => void, cancelled: () => boolean): Promise<void>
}

/** Everything in this thread. */
export const alone: Farm = {
  async trace(scene, rows, done, cancelled) {
    const tracer = new Tracer(scene)
    for (const [from, to] of rows) {
      if (cancelled()) return
      done(tracer.rows(from, to))
      await new Promise(resolve => setTimeout(resolve))
    }
  },
}

/** What is kept in the engine to write files from. */
export interface Finished { name: string; mesh: BakedMesh; raw: Raw; range: number; diagonal: number }

/** How far the middles of the quads and of their sides are from the original: most of them are nearer than this. */
function sag(source: PreparedSource, mesh: Snapshot): number {
  const { points: p, quads } = mesh, hit = new SurfaceHit(), all: number[] = [], step = Math.max(1, Math.floor(quads.length / 4 / 20000))
  for (let q = 0; q < quads.length; q += 4 * step) {
    const [a, b, c, d] = [0, 1, 2, 3].map(k => quads[q + k] * 3)
    source.closest((p[a] + p[b] + p[c] + p[d]) / 4, (p[a + 1] + p[b + 1] + p[c + 1] + p[d + 1]) / 4, (p[a + 2] + p[b + 2] + p[c + 2] + p[d + 2]) / 4, hit)
    all.push(hit.distance)
    source.closest((p[a] + p[b]) / 2, (p[a + 1] + p[b + 1]) / 2, (p[a + 2] + p[b + 2]) / 2, hit)
    all.push(hit.distance)
  }
  all.sort((x, y) => x - y)
  return all[Math.floor((all.length - 1) * 0.998)] ?? 0
}

/** Which maps there is something to bake for: a colour only when the original has one, and so on. */
function wantsOf(settings: BakeSettings, painted: Painted | null): Record<MapKind, boolean> {
  const used = painted ? [...new Set(painted.material ?? [0])].map(m => painted.materials[m]).filter(m => m !== undefined) : []
  const varies = (value: (m: (typeof used)[number]) => string): boolean => new Set(used.map(value)).size > 1
  const picture = (kind: 'color' | 'roughness' | 'metalness' | 'emissive'): boolean =>
    painted?.uvs != null && used.some(m => m.maps[kind] && painted.pictures[m.maps[kind].picture])
  const on = settings.textures && painted !== null
  return {
    normal: settings.normal, distance: settings.distance, occlusion: settings.occlusion,
    color: on && (picture('color') || painted.colors !== null || varies(m => m.color.join())),
    roughness: on && (picture('roughness') || varies(m => String(m.roughness))),
    metalness: on && (picture('metalness') || varies(m => String(m.metalness))),
    emissive: on && (picture('emissive') || varies(m => m.emissive.join())),
  }
}

export async function bake(
  source: PreparedSource, painted: Painted | null, mesh: Snapshot, settings: BakeSettings, farm: Farm,
  onProgress: (stage: string, fraction: number) => void, cancelled: () => boolean,
): Promise<{ baked: Baked; finished: Finished }> {
  const began = performance.now(), size = Math.min(8192, Math.max(64, Math.round(settings.size))), D = source.diagonal
  if (mesh.quads.length === 0) throw new Error('There is no mesh to bake onto. Rebuild it first.')
  onProgress(UNWRAPPING, 0)
  await new Promise(resolve => setTimeout(resolve))
  const layout = unwrap(mesh.points, mesh.quads, Math.max(BK.MARGIN, BK.MARGIN_TEXELS / size)), low = lowMesh(mesh.points, mesh.quads, layout)
  const msUnwrap = performance.now() - began
  const reach = settings.reach > 0 ? (settings.reach / 100) * D : Math.min(BK.REACH_MOST * D, Math.max(BK.REACH_LEAST * D, BK.REACH * sag(source, mesh)))
  const wants = wantsOf(settings, painted)
  const scene: BakeScene = {
    size, wants, reach, occlusionReach: (settings.occlusionReach / 100) * D, lift: 1e-4 * D, rays: Math.max(4, Math.round(settings.rays)),
    tree: source.bvh.data(), cornerNormals: source.cornerNormals, origin: source.origin, painted, low,
  }
  onProgress(BAKING, 0.12)
  const each = Math.max(8, Math.round((BK.ROWS * 2048) / size)), rows: [number, number][] = []
  for (let y = 0; y < size; y += each) rows.push([y, Math.min(size, y + each)])
  const sheet = new Sheet(size)
  let done = 0
  await farm.trace(scene, rows, strip => { sheet.put(strip); onProgress(BAKING, 0.12 + (0.8 * ++done) / rows.length) }, cancelled)
  if (cancelled()) throw new Error('The bake was cancelled.')
  onProgress(FINISHING, 0.93)
  const raw = sheet.finish()
  // The distance goes from -range to range: up to the farthest texel, so that none is cut off. A few far ones make the
  // others pale to look at; the file has 16 bits, which is enough for them.
  let range = 0
  for (let i = 0; i < raw.distance.length; i++) range = Math.max(range, Math.abs(raw.distance[i]))
  range = Math.max(range, 1e-6 * D)
  const { positions, normals, tangents, uvs, vertices, quads, triangles } = low
  const plain: BakedMesh = { positions, normals, tangents, uvs, vertices, quads, triangles }
  const maps: Baked['maps'] = {}
  const opaque = (from: Uint8Array): Uint8Array => {
    const to = new Uint8Array((from.length / 3) * 4)
    for (let i = 0, o = 0; i < from.length; i += 3, o += 4) { to[o] = from[i]; to[o + 1] = from[i + 1]; to[o + 2] = from[i + 2]; to[o + 3] = 255 }
    return to
  }
  for (const kind of ['normal', 'color', 'emissive'] as const) if (raw.bytes[kind]) maps[kind] = opaque(raw.bytes[kind])
  for (const kind of ['occlusion', 'roughness', 'metalness'] as const) if (raw.bytes[kind]) maps[kind] = raw.bytes[kind].slice()
  if (wants.distance) maps.distance = Uint8Array.from(raw.distance, d => Math.round(128 + (127 * d) / range))
  return {
    baked: {
      size, mesh: plain, maps, range, charts: layout.charts, used: raw.texels / (size * size), missed: raw.missed / Math.max(1, raw.texels), reach,
      ms: performance.now() - began, msUnwrap,
    },
    finished: { name: source.info.name, mesh: plain, raw: wants.distance ? raw : { ...raw, distance: new Float32Array(0) }, range, diagonal: D },
  }
}
