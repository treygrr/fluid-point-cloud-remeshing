// Symmetry (docs/DESIGN.md): the model is cut at a plane, one half of it is kept, and the other half is that one in
// the mirror. The fluid and the mesh are made for the half alone, whose cut is a border that the squares end on, and
// what is shown and written has both. So both sides of the mesh are the same to the last vertex, and the middle is a
// loop of edges.
import type { Skin } from './bake/types'
import type { PreparedSource } from './source'
import type { BrushEvent, Mirror, MirrorGuess, Snapshot, SourceInfo, SourceInput, Vec3 } from './types'

export const SY = {
  SAMPLES: 1500,         // places of the surface that a plane is tried with
  AROUND: 0.03,          // of D: how far from the middle of the box a plane is looked for
  ORIGIN: 1.3,           // the origin of the model is taken for the middle if it fits up to this many times as badly,
  CLOSE: 2e-4,           // or up to this much of D worse
  SNAP: 0.15,            // of its shortest edge: a vertex this near to the plane is put onto it
} as const

// ---- Which plane ----------------------------------------------------------------------------------------------------

/** For every axis the plane that the model is most alike on both sides of, and how unlike it still is: the mean distance
 *  from the surface in the mirror to the surface, in percent of D. The best one is the first. */
export function findMirrors(source: PreparedSource): MirrorGuess[] {
  const { diagonal: D, info } = source, { positions: p } = source.samples(SY.SAMPLES), n = p.length / 3
  const off = (axis: number, at: number): number => {
    let sum = 0
    for (let i = 0; i < n; i++) {
      const o = i * 3, q = [p[o], p[o + 1], p[o + 2]]
      q[axis] = 2 * at - q[axis]
      sum += Math.min(0.1 * D, source.distanceTo(q[0], q[1], q[2]))
    }
    return sum / n
  }
  const found: MirrorGuess[] = []
  for (const axis of [0, 1, 2] as const) {
    const middle = (info.bboxMin[axis] + info.bboxMax[axis]) / 2
    let at = middle, least = Infinity
    for (let k = -6; k <= 6; k++) { const x = middle + (k / 6) * SY.AROUND * D, d = off(axis, x); if (d < least) { least = d; at = x } }
    for (let step = (SY.AROUND * D) / 12; step > 1e-5 * D; step /= 2) {
      for (const x of [at - step, at + step]) { const d = off(axis, x); if (d < least) { least = d; at = x } }
    }
    // Models are built around their origin: that is taken when it is as good as the best.
    if (Math.abs(middle) < SY.AROUND * D) { const d = off(axis, 0); if (d <= Math.max(SY.ORIGIN * least, least + SY.CLOSE * D)) { at = 0; least = d } }
    found.push({ axis, at: Math.fround(at), off: 100 * least / D })
  }
  // Of planes that are equally good the one across the first axis: left and right.
  return found.sort((a, b) => (Math.abs(a.off - b.off) < 0.02 ? a.axis - b.axis : a.off - b.off))
}

// ---- The half, and the whole that it makes ----------------------------------------------------------------------------

/** The half of the model on the side that is kept, cut at the plane, with what its triangles carry. */
export function halve(input: SourceInput, { axis, at, side }: Mirror): SourceInput {
  const { indices, skin } = input, positions = input.positions.slice(), V = positions.length / 3, T = indices.length / 3
  const short = new Float32Array(V).fill(Infinity), d = new Float64Array(V), middle = Math.fround(at)
  for (let c = 0; c < T * 3; c++) {
    const a = indices[c], b = indices[c % 3 === 2 ? c - 2 : c + 1]
    const l = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2])
    if (l > 0) { short[a] = Math.min(short[a], l); short[b] = Math.min(short[b], l) }
  }
  for (let v = 0; v < V; v++) {
    d[v] = side * (positions[v * 3 + axis] - middle)
    if (Math.abs(d[v]) < SY.SNAP * short[v]) { d[v] = 0; positions[v * 3 + axis] = middle }
  }
  // Corners of the triangles that are left: a vertex, or a place on an edge that the plane cuts.
  const xyz: number[] = [], own = new Int32Array(V).fill(-1), cuts = new Map<number, number>(), out: number[] = []
  const uvs: number[] | null = skin?.uvs ? [] : null, normals: number[] | null = skin?.normals ? [] : null
  const colors: number[] | null = skin?.colors ? [] : null, material: number[] | null = skin?.material ? [] : null
  interface Corner { vertex: number; a: number; b: number; t: number }         // a, b: corners of the triangle, t from a to b
  const keep = (v: number, k: number): Corner => {
    if (own[v] < 0) { own[v] = xyz.length / 3; xyz.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]) }
    return { vertex: own[v], a: k, b: k, t: 0 }
  }
  const cut = (v: number, k: number, w: number, l: number): Corner => {
    if (w < v) return cut(w, l, v, k)
    const t = d[v] / (d[v] - d[w]), key = v * V + w
    let at = cuts.get(key)
    if (at === undefined) {
      cuts.set(key, at = xyz.length / 3)
      for (let q = 0; q < 3; q++) xyz.push(q === axis ? middle : positions[v * 3 + q] + t * (positions[w * 3 + q] - positions[v * 3 + q]))
    }
    return { vertex: at, a: k, b: l, t }
  }
  const emit = (f: number, corners: Corner[]): void => {
    if (corners[0].vertex === corners[1].vertex || corners[1].vertex === corners[2].vertex || corners[2].vertex === corners[0].vertex) return
    for (const { vertex, a, b, t } of corners) {
      out.push(vertex)
      const mix = (from: ArrayLike<number>, wide: number, to: number[], whole: boolean): void => {
        for (let q = 0; q < wide; q++) { const x = from[(f * 3 + a) * wide + q], y = x + t * (from[(f * 3 + b) * wide + q] - x); to.push(whole ? Math.round(y) : y) }
      }
      if (uvs) mix(skin!.uvs!, 2, uvs, false)
      if (normals) mix(skin!.normals!, 3, normals, true)
      if (colors) mix(skin!.colors!, 3, colors, true)
    }
    if (material) material.push(skin!.material![f])
  }
  for (let f = 0; f < T; f++) {
    const v = [indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]], corners: Corner[] = []
    if (d[v[0]] <= 0 && d[v[1]] <= 0 && d[v[2]] <= 0) continue
    for (let k = 0; k < 3; k++) {
      const l = (k + 1) % 3, x = d[v[k]], y = d[v[l]]
      if (x >= 0) corners.push(keep(v[k], k))
      if ((x > 0 && y < 0) || (x < 0 && y > 0)) corners.push(cut(v[k], k, v[l], l))
    }
    for (let k = 2; k < corners.length; k++) emit(f, [corners[0], corners[k - 1], corners[k]])
  }
  if (out.length === 0) throw new Error('There is nothing of the model on that side of the middle.')
  return {
    name: input.name, positions: Float32Array.from(xyz), indices: Uint32Array.from(out),
    skin: skin && { uvs: uvs && Float32Array.from(uvs), normals: normals && Int16Array.from(normals), colors: colors && Uint8Array.from(colors), material: material && Uint16Array.from(material) },
  }
}

/** The half and its image in the mirror, as one model. */
export function double(half: SourceInput, { axis, at }: Mirror): SourceInput {
  const { positions: p, indices, skin } = half, V = p.length / 3, middle = Math.fround(at), twin = new Uint32Array(V)
  let made = 0
  const other = new Float32Array(V * 3)
  for (let v = 0; v < V; v++) {
    if (p[v * 3 + axis] === middle) { twin[v] = v; continue }
    twin[v] = V + made
    for (let q = 0; q < 3; q++) other[made * 3 + q] = q === axis ? 2 * middle - p[v * 3 + q] : p[v * 3 + q]
    made++
  }
  const both = <A extends Float32Array | Int16Array | Uint8Array | Uint32Array>(from: A, wide: number, turn: (x: number, q: number) => number): A => {
    const n = from.length, to = new (from.constructor as new (n: number) => A)(n * 2)
    to.set(from)
    // The corners go the other way round: 0, 2, 1.
    for (let t = 0; t < n; t += wide * 3) for (let k = 0; k < 3; k++) for (let q = 0; q < wide; q++) to[n + t + ((3 - k) % 3) * wide + q] = turn(from[t + k * wide + q], q)
    return to
  }
  const positions = new Float32Array((V + made) * 3)
  positions.set(p); positions.set(other.subarray(0, made * 3), V * 3)
  const same = (x: number): number => x
  return {
    name: half.name, positions, indices: both(indices, 1, v => twin[v]),
    skin: skin && {
      uvs: skin.uvs && both(skin.uvs, 2, same), normals: skin.normals && both(skin.normals, 3, (x, q) => (q === axis ? -x : x)),
      colors: skin.colors && both(skin.colors, 3, same), material: skin.material && twice(skin.material),
    } as Skin,
  }
}

function twice(from: Uint16Array): Uint16Array {
  const to = new Uint16Array(from.length * 2)
  to.set(from); to.set(from, from.length)
  return to
}

/** What is said of the whole model, from its prepared half. */
export function wholeInfo(half: PreparedSource, { axis, at }: Mirror): SourceInfo {
  const { info, edges, positions: p } = half, middle = Math.fround(at), bboxMin = [...info.bboxMin] as Vec3, bboxMax = [...info.bboxMax] as Vec3
  bboxMin[axis] = Math.min(info.bboxMin[axis], 2 * middle - info.bboxMax[axis]); bboxMax[axis] = Math.max(info.bboxMax[axis], 2 * middle - info.bboxMin[axis])
  let border = 0, on = 0
  for (let e = 0; e < edges.count; e++) if (edges.uses[e] === 1 && !cutEdge(half, e, axis, middle)) border++
  for (let v = 0; v < half.vertexCount; v++) if (p[v * 3 + axis] === middle) on++
  return {
    ...info, triangles: info.triangles * 2, vertices: info.vertices * 2 - on, bboxMin, bboxMax, area: info.area * 2,
    diagonal: Math.hypot(bboxMax[0] - bboxMin[0], bboxMax[1] - bboxMin[1], bboxMax[2] - bboxMin[2]),
    closed: border === 0, boundaryEdges: border * 2, components: on > 0 ? info.components : info.components * 2,
  }
}

/** Whether a border edge of the half lies on the cut. */
export const cutEdge = (half: PreparedSource, e: number, axis: number, middle: number): boolean =>
  half.edges.uses[e] === 1 && half.positions[half.edges.vertices[e * 2] * 3 + axis] === middle && half.positions[half.edges.vertices[e * 2 + 1] * 3 + axis] === middle

// ---- What was made for the half, for both ------------------------------------------------------------------------------

function reflected(from: Float32Array, axis: number, about: number | null): Float32Array {
  const to = new Float32Array(from.length * 2)
  to.set(from)
  for (let i = 0; i < from.length; i++) to[from.length + i] = i % 3 === axis ? (about === null ? 0 : 2 * about) - from[i] : from[i]
  return to
}

const repeated = <A extends Float32Array | Uint8Array>(from: A): A => {
  const to = new (from.constructor as new (n: number) => A)(from.length * 2)
  to.set(from); to.set(from, from.length)
  return to
}

/** The spheres and those in the mirror: sphere i has its image at i + count. `across`: the spheres that have a side on
 *  the cut, each connected there to its own image. */
export function bothSides(fluid: Snapshot, { axis, at }: Mirror, across: readonly number[] = []): Snapshot {
  const middle = Math.fround(at), n = fluid.sizes.length
  const out: Snapshot = {
    points: reflected(fluid.points, axis, middle), normals: reflected(fluid.normals, axis, null), sizes: repeated(fluid.sizes),
    axes: reflected(fluid.axes, axis, null), kinds: repeated(fluid.kinds), quads: new Uint32Array(0),
  }
  if (fluid.anchors) {
    // Seen from outside they have to go round the same way: from the last to the first.
    const from = fluid.anchors, to = out.anchors = new Float32Array(from.length * 2)
    to.set(from)
    for (let a = 0; a < n * 4; a++) for (let q = 0; q < 3; q++) {
      const x = from[a * 3 + q]
      to[(n * 4 + (a & ~3) + (3 - (a & 3))) * 3 + q] = q === axis ? 2 * middle - x : x
    }
  }
  if (fluid.links) {
    const from = fluid.links, to = out.links = new Uint32Array(from.length * 2 + across.length * 2)
    to.set(from)
    for (let i = 0; i < from.length; i++) to[from.length + i] = from[i] + n
    across.forEach((i, k) => { to[from.length * 2 + k * 2] = i; to[from.length * 2 + k * 2 + 1] = i + n })
  }
  if (fluid.open) out.open = repeated(fluid.open)
  return out
}

/** The quads that are missing at the cut. Where the squares did not close there, a triangle of the half may be left out that
 *  has a side on the cut: with its image it is one quad. Or a quad with a side on it. `solid` tells whether the model has a
 *  surface at a place: an opening of the model stays open. */
function atCut(quads: ArrayLike<number>, p: ArrayLike<number>, twin: Uint32Array, solid: (x: number, y: number, z: number, near: number) => boolean): number[] {
  const V = twin.length, sides = new Set<number>(), onto = new Map<number, number>(), out: number[] = []
  const to = (c: number): number => quads[(c & ~3) + ((c + 1) & 3)]
  for (let c = 0; c < quads.length; c++) sides.add(quads[c] * V + to(c))
  // The sides with nothing on them, except those on the cut itself: from vertex to vertex, as the squares go round.
  for (let c = 0; c < quads.length; c++) {
    const a = quads[c], b = to(c)
    if (!sides.has(b * V + a) && !(twin[a] === a && twin[b] === b)) onto.set(a, b)
  }
  for (const [first, next] of onto) {
    if (twin[first] !== first) continue
    const last = onto.get(next) ?? -1, end = last >= 0 && twin[last] !== last ? onto.get(last) ?? -1 : last
    if (end < 0 || end === first || twin[end] !== end) continue
    const [x, y, z] = [0, 1, 2].map(q => (p[first * 3 + q] + p[end * 3 + q]) / 2)
    if (!solid(x, y, z, 0.25 * Math.hypot(...[0, 1, 2].map(q => p[first * 3 + q] - p[end * 3 + q])))) continue
    if (end === last) out.push(end, next, first, twin[next])
    else out.push(end, last, next, first, first, twin[next], twin[last], end)
  }
  return out
}

/** The mesh and its image as one: the vertices on the cut are in both. `solid`: see atCut. */
export function wholeMesh(mesh: Snapshot, { axis, at }: Mirror, solid: (x: number, y: number, z: number, near: number) => boolean = () => false): Snapshot {
  const middle = Math.fround(at), { points: p, quads } = mesh, V = p.length / 3, twin = new Uint32Array(V), from: number[] = []
  for (let v = 0; v < V; v++) { if (p[v * 3 + axis] === middle) twin[v] = v; else { twin[v] = V + from.length; from.push(v) } }
  const more = <A extends Float32Array | Uint8Array>(old: A, wide: number, turn: ((x: number) => number) | null): A => {
    const to = new (old.constructor as new (n: number) => A)((V + from.length) * wide)
    to.set(old)
    from.forEach((v, k) => { for (let q = 0; q < wide; q++) { const x = old[v * wide + q]; to[(V + k) * wide + q] = turn && q === axis ? turn(x) : x } })
    return to
  }
  const normals = more(mesh.normals, 3, x => -x)
  // On the cut the surface goes straight through the mirror.
  for (let v = 0; v < V; v++) {
    if (twin[v] !== v) continue
    const o = v * 3
    normals[o + axis] = 0
    const l = Math.hypot(normals[o], normals[o + 1], normals[o + 2])
    if (l > 1e-3) for (let q = 0; q < 3; q++) normals[o + q] /= l
    else normals[o + axis] = mesh.normals[o + axis]
  }
  const missing = atCut(quads, p, twin, solid), all = new Uint32Array(quads.length * 2 + missing.length)
  all.set(quads)
  all.set(missing, quads.length * 2)
  for (let c = 0; c < quads.length; c++) all[quads.length + (c & ~3) + (3 - (c & 3))] = twin[quads[c]]
  return { points: more(p, 3, x => 2 * middle - x), normals, sizes: more(mesh.sizes, 1, null), axes: more(mesh.axes, 3, x => -x), kinds: more(mesh.kinds, 1, null), quads: all }
}

/** A brush on the other side does in the half what it would do there. */
export function onKeptSide(event: BrushEvent, { axis, at }: Mirror): BrushEvent {
  const turn = (v: Vec3, about: number): Vec3 => { const out = [...v] as Vec3; out[axis] = 2 * about - out[axis]; return out }
  return { ...event, point: turn(event.point, at), normal: turn(event.normal, 0), delta: turn(event.delta, 0) }
}
