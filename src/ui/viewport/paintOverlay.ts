// Paint in colour on the model: a skin over the surface that the engine gives for it, with a colour and an opacity
// per vertex. It hides nothing behind it and is drawn over whatever lies on the model: at every place it is raised
// just over the cubes that stand there, so that it stays close to the model where the cubes are small.
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshBasicMaterial } from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { PaintKind, PaintSurface, PaintValues, Snapshot } from '../../engine/types'
import { BRUSHES } from '../tools/brush'
import type { BrushId } from '../tools/brush'
import { changeShader, RAISED } from './shaders'

/** The colour of a brush as a number, 0xrrggbb. */
const colourOf = (id: BrushId): number => Number.parseInt(BRUSHES[id].colour.slice(1), 16)

/** The colour of each kind of paint where the brush added, which is the colour of its brush, and a dark one of the
 *  same hue where it took away. Density has a brush for each, and the colours of both. Direction is only ever laid. */
export const PAINT_COLOURS: Record<PaintKind, { added: number; taken: number }> = {
  density: { added: colourOf('density'), taken: colourOf('density-lower') },
  merge: { added: colourOf('merge'), taken: colourOf('merge') },
  magnetism: { added: colourOf('magnetism'), taken: 0x0e2c4d },
  direction: { added: colourOf('direction'), taken: colourOf('direction') },
}
/** How much of the model full paint covers. */
export const PAINT_OPACITY = 0.85
/** And merge paint, which is full wherever it is: the points that are left are seen through it. */
export const MERGE_OPACITY = 0.4
/** The short lines along a painted direction: at every so many vertices, where the paint is firmer than this. */
export const LINE_EVERY = 4
export const LINE_FROM = 0.2
const LINE_COLOUR = 0xf3e3ff
/** The paint lies this much higher than the tops of the cubes, as a part of their height over the surface. */
export const PAINT_OVER = 1.12
/** The side of a cell of the grid that the heights of the cubes are kept in, as a part of the diagonal of the surface. */
const LIFT_CELL = 0.02

/** Red, green, blue and opacity per vertex of the paint surface, the colours as three.js reckons with them. The
 *  opacity is the root of the size of the value, up to PAINT_OPACITY for a full one, so that also a weak stroke is
 *  seen; where nothing is painted it is 0. */
export function paintColours(paint: PaintValues, out?: Float32Array): Float32Array {
  const { values } = paint, n = values.length
  const c = out && out.length === n * 4 ? out : new Float32Array(n * 4)
  const full = paint.kind === 'merge' ? MERGE_OPACITY : PAINT_OPACITY
  const added = new Color(PAINT_COLOURS[paint.kind].added), taken = new Color(PAINT_COLOURS[paint.kind].taken)
  for (let v = 0, o = 0; v < n; v++, o += 4) {
    const value = values[v], colour = value < 0 ? taken : added
    c[o] = colour.r; c[o + 1] = colour.g; c[o + 2] = colour.b
    c[o + 3] = full * Math.sqrt(Math.min(1, Math.abs(value)))
  }
  return c
}

/** Short lines along the painted direction: a cross of two through every LINE_EVERY-th vertex whose paint is above
 *  LINE_FROM, each `length` long with the vertex in its middle. One runs along the direction of the vertex and one at
 *  a right angle to it in the surface, for rows run both ways and the direction given is any of the four. Two ends
 *  per line; `normals` holds the normal of the vertex for each end. */
export function directionLines(
  surface: PaintSurface, paint: PaintValues, length: number,
): { positions: Float32Array; normals: Float32Array; vertices: Uint32Array } {
  const { values, directions } = paint, half = length / 2, P = surface.positions, N = surface.normals
  const vertices = directions.length === values.length * 3 ? values.length : 0
  const positions = new Float32Array(Math.ceil(vertices / LINE_EVERY) * 12), normals = new Float32Array(positions.length)
  const crossed = new Uint32Array(positions.length / 12)
  let o = 0
  for (let v = 0; v < vertices; v += LINE_EVERY) {
    if (!(values[v] > LINE_FROM)) continue
    crossed[o / 12] = v
    const i = v * 3, nx = N[i], ny = N[i + 1], nz = N[i + 2]
    const dx = directions[i] * half, dy = directions[i + 1] * half, dz = directions[i + 2] * half
    // The second arm: normal x direction.
    const arms = [dx, dy, dz, ny * dz - nz * dy, nz * dx - nx * dz, nx * dy - ny * dx]
    for (let arm = 0; arm < 6; arm += 3, o += 6) {
      for (let k = 0; k < 3; k++) {
        positions[o + k] = P[i + k] - arms[arm + k]
        positions[o + 3 + k] = P[i + k] + arms[arm + k]
        normals[o + k] = normals[o + 3 + k] = N[i + k]
      }
    }
  }
  return { positions: positions.slice(0, o), normals: normals.slice(0, o), vertices: crossed.slice(0, o / 12) }
}

/** Cells over a paint surface, for knowing how high the cubes stand near each of its vertices. */
export interface LiftGrid {
  low: [number, number, number]        // the corner of the first cell
  cell: number                         // the side of a cell
  cells: [number, number, number]      // how many along x, y and z
  cellOf: Uint32Array                  // the cell of every vertex of the surface
  heights: Float32Array                // per cell, the top of the highest cube that reaches into it: filled by paintLifts
  edge: number                         // the longest edge of the surface
}

/** The cells over `surface`: made once per surface, and used again for every cloud that is drawn on it. */
export function liftGrid(surface: PaintSurface): LiftGrid {
  const p = surface.positions, t = surface.indices, vertices = p.length / 3
  const low: [number, number, number] = [0, 0, 0], high = [0, 0, 0]
  for (let k = 0; k < 3 && vertices > 0; k++) low[k] = high[k] = p[k]
  for (let i = 0; i < p.length; i++) {
    if (p[i] < low[i % 3]) low[i % 3] = p[i]
    if (p[i] > high[i % 3]) high[i % 3] = p[i]
  }
  const cell = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) * LIFT_CELL || 1
  const cells = low.map((least, k) => Math.floor((high[k] - least) / cell) + 1) as [number, number, number]
  const cellOf = new Uint32Array(vertices)
  for (let v = 0, i = 0; v < vertices; v++, i += 3) {
    const x = Math.floor((p[i] - low[0]) / cell), y = Math.floor((p[i + 1] - low[1]) / cell)
    cellOf[v] = x + cells[0] * (y + cells[1] * Math.floor((p[i + 2] - low[2]) / cell))
  }
  let longest = 0
  for (let i = 0; i < t.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = t[i + k] * 3, b = t[i + (k + 1) % 3] * 3
      const squared = (p[a] - p[b]) ** 2 + (p[a + 1] - p[b + 1]) ** 2 + (p[a + 2] - p[b + 2]) ** 2
      if (squared > longest) longest = squared
    }
  }
  return { low, cell, cells, cellOf, heights: new Float32Array(cells[0] * cells[1] * cells[2]), edge: Math.sqrt(longest) }
}

/** How far over the surface the paint lies at each of its vertices, in model units. Where no cube is near that is
 *  twice `base`, which is how much nearer to the eye the quads are drawn: just over them. Where cubes stand, each
 *  with its middle on the surface and `scale` of its side long, it is `base` and the top of the highest of them,
 *  times PAINT_OVER. A cube counts for the vertices of every cell it reaches into, and it reaches as far as a
 *  triangle that lies over its top can have a corner: half the diagonal of the top and the longest edge of the
 *  surface. */
export function paintLifts(
  grid: LiftGrid, cubes: Pick<Snapshot, 'points' | 'sizes'> | null, scale: number, base: number, out?: Float32Array,
): Float32Array {
  const { low, cell, cells: [nx, ny, nz], cellOf, heights, edge } = grid
  const lifts = out && out.length === cellOf.length ? out : new Float32Array(cellOf.length)
  const within = (place: number, count: number): number => Math.max(0, Math.min(count - 1, Math.floor(place / cell)))
  heights.fill(0)
  if (cubes) {
    const { points, sizes } = cubes
    for (let row = 0, i = 0; row < sizes.length; row++, i += 3) {
      const side = sizes[row] * scale, top = side / 2, reach = side * Math.SQRT1_2 + edge
      const x = points[i] - low[0], y = points[i + 1] - low[1], z = points[i + 2] - low[2]
      const x0 = within(x - reach, nx), x1 = within(x + reach, nx), y0 = within(y - reach, ny), y1 = within(y + reach, ny)
      const z1 = within(z + reach, nz)
      for (let cz = within(z - reach, nz); cz <= z1; cz++) {
        for (let cy = y0; cy <= y1; cy++) {
          for (let c = x0 + nx * (cy + ny * cz), last = c + x1 - x0; c <= last; c++) if (heights[c] < top) heights[c] = top
        }
      }
    }
  }
  for (let v = 0; v < lifts.length; v++) lifts[v] = base + Math.max(base, heights[cellOf[v]] * PAINT_OVER)
  return lifts
}

/** The paint in the scene. */
export class PaintOverlay {
  readonly object = new Group()
  private readonly skin: Mesh<BufferGeometry, MeshBasicMaterial>
  private readonly lines: LineSegments2
  private surface: PaintSurface | null = null
  private grid: LiftGrid | null = null
  private lifts = new Float32Array(0)              // per vertex of the surface: how far over it the paint lies
  private lineLength = 0
  private crosses: ReturnType<typeof directionLines> | null = null

  constructor() {
    this.skin = new Mesh(new BufferGeometry(), changeShader(new MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), RAISED))
    this.lines = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({
      color: LINE_COLOUR, linewidth: 1, transparent: true, opacity: 0.95, depthWrite: false,
    }))
    this.skin.frustumCulled = this.lines.frustumCulled = false
    this.lines.renderOrder = 1
    this.skin.visible = this.lines.visible = false
    this.object.add(this.skin, this.lines)
  }

  /** The surface to paint on; its arrays are kept. `lineLength` is that of the lines along a direction. */
  setSurface(surface: PaintSurface | null, lineLength: number): void {
    this.skin.geometry.dispose()
    this.skin.geometry = new BufferGeometry()
    this.surface = surface
    this.grid = surface && liftGrid(surface)
    this.lifts = new Float32Array(surface ? surface.positions.length / 3 : 0)
    this.lineLength = lineLength
    this.setValues(null)
    if (!surface) return
    this.skin.geometry.setAttribute('position', new BufferAttribute(surface.positions, 3))
    this.skin.geometry.setAttribute('normal', new BufferAttribute(surface.normals, 3))
    this.skin.geometry.setAttribute('raisedBy', new BufferAttribute(this.lifts, 1))
    this.skin.geometry.setAttribute('color', new BufferAttribute(new Float32Array(surface.positions.length / 3 * 4), 4))
    this.skin.geometry.setIndex(new BufferAttribute(surface.indices, 1))
  }

  /** Colours the surface; null, or values that are not of this surface, hide the paint. Says whether it is shown. */
  setValues(paint: PaintValues | null): boolean {
    const surface = this.surface
    this.crosses = null
    this.skin.visible = surface !== null && paint !== null && paint.values.length * 3 === surface.positions.length
    if (surface && paint && this.skin.visible) {
      const colour = this.skin.geometry.getAttribute('color') as BufferAttribute
      paintColours(paint, colour.array as Float32Array)
      colour.needsUpdate = true
      const crosses = directionLines(surface, paint, this.lineLength)
      if (crosses.positions.length > 0) this.crosses = crosses
    }
    this.layLines()
    return this.skin.visible
  }

  /** Lays the paint over what is drawn on the model: over the rows of `cubes` at `scale` of their sides, and `base`
   *  over the surface where there are none (see paintLifts). */
  raise(base: number, cubes: Snapshot | null, scale: number): void {
    if (!this.grid) return
    paintLifts(this.grid, cubes, scale, base, this.lifts)
    const raisedBy = this.skin.geometry.getAttribute('raisedBy') as BufferAttribute
    raisedBy.needsUpdate = true
    this.layLines()
  }

  /** The lines along the direction, as high over the surface as the skin is at their vertex. */
  private layLines(): void {
    this.lines.geometry.dispose()
    this.lines.geometry = new LineSegmentsGeometry()
    this.lines.visible = this.crosses !== null
    if (!this.crosses) return
    const { positions, normals, vertices } = this.crosses, raisedLines = new Float32Array(positions.length)
    for (let i = 0; i < positions.length; i++) raisedLines[i] = positions[i] + normals[i] * this.lifts[vertices[Math.floor(i / 12)]]
    this.lines.geometry.setPositions(raisedLines)
  }

  dispose(): void {
    this.skin.geometry.dispose()
    this.skin.material.dispose()
    this.lines.geometry.dispose()
    this.lines.material.dispose()
  }
}
