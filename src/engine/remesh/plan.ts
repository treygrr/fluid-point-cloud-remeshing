// The plan (docs/DESIGN.md, section 2.9): the rows of places, their number, and which cube goes where. The places are
// laid at the spacing c x h, and c is fitted until there are as many places as the spacing asks for, in three
// growths at most. Then every cube is given a place near it. A place that no cube took becomes a row of the cloud
// behind the cubes: a vertex of the result that is not a cube.
//
// The cubes are not moved here: a cube is told where to go, and settle takes it there. The cloud is written only at
// the very end, in one go, so a run that is cancelled during the plan still has the cloud of its start.
import { K, KIND, NO_ORIGIN, mirrorPlanes, type Cloud, type Plan, type RunContext } from './contract'
import { matching, matchPlaces } from './matching'
import { PLANNING, PlaceLayer, type Places } from './places'

/** What the plan decides: the places of the growth that is kept, each with its cube or none, and for every cube its
 *  place, -1 for none. */
export interface Planned { places: Places; placeOf: Int32Array }

/** Lays the places, fits their number and matches the cubes to them, without writing any of it to the cloud. */
export function* planPlaces(ctx: RunContext, cloud: Cloud): Generator<string, Planned> {
  yield PLANNING
  const layer = new PlaceLayer(ctx, cloud)
  let free = false
  for (let i = 0; i < cloud.count && !free; i++) free = cloud.kinds[i] !== KIND.HELD
  // Cubes that are all held stand where they are: nothing is laid between them.
  if (!free) {
    const places = layer.held()
    return { places, placeOf: matchPlaces(places, cloud) }
  }

  // The number: c is made larger where the growth gave too many places and smaller where it gave too few. Kept is
  // the growth with the fewest places that still has room for what the spacing asks for; if none has, the one with
  // the most.
  const target = Math.max(1, ctx.sizing.fit), planes = mirrorPlanes(ctx.guides.mirror)
  let kept: Places | null = null, scale = 1
  for (let growth = 0; growth < K.GROWTHS; growth++) {
    if (growth > 0) yield PLANNING
    let places = yield* layer.grow(scale)
    // A symmetric cloud: the places of one side, and their images on the other. They are counted as they then are.
    if (planes) places = yield* layer.mirrored(places, planes)
    const laid = places.count
    if (!kept || (laid >= target ? kept.count < target || laid < kept.count : laid > kept.count)) kept = places
    if (laid === 0 || (laid >= target && laid - target <= K.COUNT_TOLERANCE * target)) break
    scale *= Math.sqrt(laid / target)
  }

  yield PLANNING
  const places = kept as Places, looks = matching(places, cloud)
  for (;;) {
    const look = looks.next()
    if (look.done) return { places, placeOf: look.value }
    yield PLANNING
  }
}

export const plan: Plan = function* (ctx, cloud) {
  write(cloud, yield* planPlaces(ctx, cloud))
}

/** Writes the plan to the cloud: every cube that has a place gets it as its goal, with the normals of the place, and
 *  is a cube of a line or a corner if its place is on one; every size is multiplied by c; the places without a cube
 *  follow the cubes as added rows. Positions and normals of the cubes stay as they are. */
export function write(cloud: Cloud, { places, placeOf }: Planned): void {
  const cubes = cloud.count, scale = places.scale
  let added = 0
  for (let g = 0; g < places.count; g++) if (places.cubes[g] < 0) added++
  cloud.resizeAdded(added)
  cloud.scale = scale

  const at = places.positions
  for (let i = 0; i < cubes; i++) {
    cloud.sizes[i] *= scale
    const g = placeOf[i]
    if (g < 0) continue
    for (let k = 0; k < 3; k++) cloud.goals[i * 3 + k] = at[g * 3 + k]
    const kind = places.kinds[g]
    if (kind === KIND.HELD) continue
    cloud.sides.set(places.normals.subarray(g * 9, g * 9 + 9), i * 9)
    cloud.sideCount[i] = places.sideCount[g]
    if (kind === KIND.LINE) {
      cloud.kinds[i] = KIND.LINE
      cloud.lineEdge[i] = places.edges[g]
      cloud.lineAt[i] = places.at[g]
    } else if (kind === KIND.CORNER) {
      cloud.kinds[i] = KIND.CORNER
      cloud.lineVertex[i] = places.vertices[g]
    }
  }

  // Mirrored places: the cubes of a place and of its images go together. That needs every one of them to be a cube;
  // where one is a place that no cube took, which never moves, the cubes of the others stay on their places too.
  const { twinOf } = places
  cloud.mirrorRep.fill(0, 0, cloud.rows)
  cloud.flips.fill(0, 0, cloud.rows)
  cloud.onPlane.fill(0, 0, cloud.rows)
  const whole = new Uint8Array(places.count)
  for (let g = 0; g < places.count; g++) if (twinOf[g] === g) whole[g] = 1
  for (let g = 0; g < places.count; g++) if (twinOf[g] >= 0 && places.cubes[g] < 0) whole[twinOf[g]] = 0
  for (let g = 0; g < places.count; g++) {
    const first = twinOf[g], cube = places.cubes[g]
    if (first < 0 || cube < 0) continue
    if (!whole[first]) { cloud.mirrorRep[cube] = -1; continue }
    cloud.mirrorRep[cube] = places.cubes[first] + 1
    cloud.flips[cube] = places.flips[g]
    cloud.onPlane[cube] = places.onPlane[first]
  }

  // An added row lies where its place is and never moves. On a line or a corner it is a row of that kind, so that
  // joining puts it on the line; on a face it is of the kind ADDED.
  let row = cubes
  for (let g = 0; g < places.count; g++) {
    if (places.cubes[g] >= 0) continue
    const o = row * 3, kind = places.kinds[g]
    for (let k = 0; k < 3; k++) {
      cloud.positions[o + k] = cloud.starts[o + k] = at[g * 3 + k]
      cloud.goals[o + k] = NaN
    }
    cloud.sides.set(places.normals.subarray(g * 9, g * 9 + 9), row * 9)
    cloud.sideCount[row] = places.sideCount[g]
    upright(places, g, cloud.normals, cloud.axes, o)
    cloud.origins[row] = NO_ORIGIN
    cloud.sizes[row] = places.sizes[g]
    cloud.kinds[row] = kind === KIND.LINE || kind === KIND.CORNER ? kind : KIND.ADDED
    cloud.magnets[row] = 1
    cloud.lineEdge[row] = places.edges[g]
    cloud.lineAt[row] = places.at[g]
    cloud.lineVertex[row] = places.vertices[g]
    cloud.triangles[row] = places.triangles[g]
    row++
  }
}

/** The one normal and the one axis of a place as a row of the cloud has them: the unit mean of its normals, and its
 *  first axis put into the plane of that normal. Three numbers each, to normals[o..] and axes[o..]. */
function upright(places: Places, g: number, normals: Float32Array, axes: Float32Array, o: number): void {
  const n = places.normals, s = g * 9
  let nx = 0, ny = 0, nz = 0
  for (let k = 0; k < places.sideCount[g]; k++) { nx += n[s + k * 3]; ny += n[s + k * 3 + 1]; nz += n[s + k * 3 + 2] }
  let length = Math.hypot(nx, ny, nz)
  // Normals that cancel each other out, on a sheet that is folded flat: the first one stands for them.
  if (!(length > 1e-6)) { nx = n[s]; ny = n[s + 1]; nz = n[s + 2]; length = Math.hypot(nx, ny, nz) }
  nx /= length; ny /= length; nz /= length
  const along = places.axes[s] * nx + places.axes[s + 1] * ny + places.axes[s + 2] * nz
  let ux = places.axes[s] - along * nx, uy = places.axes[s + 1] - along * ny, uz = places.axes[s + 2] - along * nz
  length = Math.hypot(ux, uy, uz)
  if (!(length > 1e-6)) {
    // The axis stands on the plane: the world axis that the normal leans on least will do.
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz)
    const k = ax <= ay && ax <= az ? 0 : ay <= az ? 1 : 2, lean = k === 0 ? nx : k === 1 ? ny : nz
    ux = (k === 0 ? 1 : 0) - lean * nx; uy = (k === 1 ? 1 : 0) - lean * ny; uz = (k === 2 ? 1 : 0) - lean * nz
    length = Math.hypot(ux, uy, uz)
  }
  normals[o] = nx; normals[o + 1] = ny; normals[o + 2] = nz
  axes[o] = ux / length; axes[o + 1] = uy / length; axes[o + 2] = uz / length
}
