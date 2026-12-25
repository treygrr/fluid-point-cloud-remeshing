// The fluid as it is drawn: every row of a snapshot is a sphere that holds a square. The square lies flat on the
// surface under the sphere, and the four anchors of the sphere are its corners, where the square touches the sphere.
// Spheres, squares and anchors are each drawn in one call.
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DynamicDrawUsage, Group, InstancedBufferAttribute,
  InstancedMesh, MeshLambertMaterial, Points, PointsMaterial, SphereGeometry,
} from 'three'
import type { BufferGeometry as Geometry, IUniform, Material } from 'three'
import type { Snapshot } from '../../engine/types'
import { BOX_EDGES, BUBBLE, changeShader, nearer } from './shaders'

/** A sphere that is still loose, on its vertex; and one that the film has taken in. */
export const LOOSE_COLOUR = 0xf0913a
export const FILM_COLOUR = 0x47b4ff
export const ANCHOR_COLOUR = 0xffffff
/** A sphere of the film at rest that has a side with nothing connected to it. */
export const OPEN_COLOUR = 0xff5f9e
/** The bar between two spheres that are connected. */
export const LINK_COLOUR = 0x0c2a52
/** How wide and how high a bar is drawn, as parts of the side of a square. */
export const LINK = { wide: 0.09, high: 0.1 } as const
/** The square that a sphere holds has the colour of the sphere, this far on the way to white. */
export const SQUARE_PALE = 0.45
/** How thick a square is drawn, as a part of its side: a thin tile. */
export const TILE = 0.05
/** An anchor is drawn this wide, as a part of the mean side. */
export const ANCHOR = 0.24

const SET = 1                  // Snapshot.kinds of a sphere in the film

/** One 4 by 4 matrix per row, columns first, as three.js keeps them: a unit shape around the origin is laid on the
 *  row. Its x runs along the axis of the row, its y along normal x axis and its z along the normal, `across` times
 *  the side of the square long in the surface and `up` times along the normal. */
export function rowMatrices(mesh: Snapshot, across: number, up: number, out?: Float32Array): Float32Array {
  const { points, normals, axes, sizes } = mesh, rows = sizes.length
  const m = out && out.length >= rows * 16 ? out : new Float32Array(rows * 16)
  for (let row = 0, i = 0, o = 0; row < rows; row++, i += 3, o += 16) {
    const side = sizes[row] * across, high = sizes[row] * up
    const ax = axes[i], ay = axes[i + 1], az = axes[i + 2], nx = normals[i], ny = normals[i + 1], nz = normals[i + 2]
    m[o] = ax * side; m[o + 1] = ay * side; m[o + 2] = az * side; m[o + 3] = 0
    m[o + 4] = (ny * az - nz * ay) * side; m[o + 5] = (nz * ax - nx * az) * side; m[o + 6] = (nx * ay - ny * ax) * side
    m[o + 7] = 0
    m[o + 8] = nx * high; m[o + 9] = ny * high; m[o + 10] = nz * high; m[o + 11] = 0
    m[o + 12] = points[i]; m[o + 13] = points[i + 1]; m[o + 14] = points[i + 2]; m[o + 15] = 1
  }
  return m
}

/** Red, green and blue per row, as three.js reckons with colours: loose or in the film, `pale` of the way to white.
 *  With `open`, a sphere of the film that has a side with nothing connected to it has a colour of its own. */
export function rowColours(kinds: Uint8Array, pale = 0, out?: Float32Array, open?: Uint8Array | null): Float32Array {
  const rows = kinds.length, c = out && out.length >= rows * 3 ? out : new Float32Array(rows * 3)
  const white = new Color(0xffffff)
  const loose = new Color(LOOSE_COLOUR).lerp(white, pale), film = new Color(FILM_COLOUR).lerp(white, pale)
  const alone = new Color(OPEN_COLOUR).lerp(white, pale)
  for (let row = 0, o = 0; row < rows; row++, o += 3) {
    const colour = kinds[row] !== SET ? loose : open && open[row] > 0 ? alone : film
    c[o] = colour.r; c[o + 1] = colour.g; c[o + 2] = colour.b
  }
  return c
}

/** The four anchors of every row, xyz each: the ones that the snapshot brings, or else the corners of its square as it
 *  lies, counter-clockwise seen from outside. */
export function anchorsOf(mesh: Snapshot, out?: Float32Array): Float32Array {
  const { points, normals, axes, sizes } = mesh, rows = sizes.length
  if (mesh.anchors && mesh.anchors.length === rows * 12) return mesh.anchors
  const a = out && out.length >= rows * 12 ? out : new Float32Array(rows * 12)
  for (let row = 0, i = 0, o = 0; row < rows; row++, i += 3) {
    const half = sizes[row] / 2
    const ux = axes[i], uy = axes[i + 1], uz = axes[i + 2], nx = normals[i], ny = normals[i + 1], nz = normals[i + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    for (const [su, sv] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      a[o++] = points[i] + half * (su * ux + sv * vx)
      a[o++] = points[i + 1] + half * (su * uy + sv * vy)
      a[o++] = points[i + 2] + half * (su * uz + sv * vz)
    }
  }
  return a
}

/** One matrix per connection, as rowMatrices gives them: a box of side 1 around the origin becomes the bar between
 *  the middles of the two spheres, lying on the surface. */
export function linkMatrices(mesh: Snapshot, pairs: Uint32Array, out?: Float32Array): Float32Array {
  const { points: p, normals: n, sizes } = mesh, links = pairs.length >> 1
  const m = out && out.length >= links * 16 ? out : new Float32Array(links * 16)
  for (let link = 0, o = 0; link < links; link++, o += 16) {
    const a = pairs[link * 2] * 3, b = pairs[link * 2 + 1] * 3
    const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], length = Math.hypot(dx, dy, dz)
    let nx = n[a] + n[b], ny = n[a + 1] + n[b + 1], nz = n[a + 2] + n[b + 2]
    const nl = Math.hypot(nx, ny, nz)
    m.fill(0, o, o + 16)
    m[o + 15] = 1
    if (!(length > 0 && nl > 0)) continue          // drawn as nothing
    nx /= nl; ny /= nl; nz /= nl
    const side = (sizes[a / 3] + sizes[b / 3]) / 2, wide = (side * LINK.wide) / length, high = side * LINK.high
    m[o] = dx; m[o + 1] = dy; m[o + 2] = dz
    m[o + 4] = (ny * dz - nz * dy) * wide; m[o + 5] = (nz * dx - nx * dz) * wide; m[o + 6] = (nx * dy - ny * dx) * wide
    m[o + 8] = nx * high; m[o + 9] = ny * high; m[o + 10] = nz * high
    m[o + 12] = (p[a] + p[b]) / 2; m[o + 13] = (p[a + 1] + p[b + 1]) / 2; m[o + 14] = (p[a + 2] + p[b + 2]) / 2
  }
  return m
}

/** The mean of the sides; 0 when there are none. */
export function meanSide(sizes: Float32Array): number {
  let sum = 0
  for (let row = 0; row < sizes.length; row++) sum += sizes[row]
  return sizes.length ? sum / sizes.length : 0
}

/** Instances of one shape, a row each, with room that grows. */
class Rows<G extends Geometry, M extends Material> {
  mesh: InstancedMesh<G, M> | null = null
  private room = 0
  constructor(private readonly parent: Group, private readonly shape: G, private readonly material: M, private readonly order: number) {}

  /** The mesh, with room for `rows`: a larger one takes its place when it is too small. */
  holding(rows: number): InstancedMesh<G, M> {
    if (this.mesh && rows <= this.room) return this.mesh
    this.drop()
    this.room = Math.max(1024, Math.ceil(rows * 1.25))
    const mesh = new InstancedMesh(this.shape, this.material, this.room)
    mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(this.room * 3), 3)
    mesh.frustumCulled = false     // the fluid is wherever the model is, and that is in view
    mesh.renderOrder = this.order
    this.parent.add(mesh)
    this.mesh = mesh
    return mesh
  }

  drop(): void {
    if (!this.mesh) return
    this.parent.remove(this.mesh)
    this.mesh.dispose()
    this.mesh = null
    this.room = 0
  }

  dispose(): void {
    this.drop()
    this.shape.dispose()
    this.material.dispose()
  }
}

/** A round dot, for the anchors. */
function dot(): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const pen = canvas.getContext('2d')
  if (pen) {
    pen.fillStyle = '#fff'
    pen.beginPath()
    pen.arc(32, 32, 26, 0, Math.PI * 2)
    pen.fill()
    pen.lineWidth = 6
    pen.strokeStyle = '#14181f'
    pen.stroke()
  }
  return new CanvasTexture(canvas)
}

/** The fluid in the scene. */
export class Spheres {
  readonly object = new Group()
  private readonly squares: Rows<BoxGeometry, MeshLambertMaterial>
  private readonly balls: Rows<SphereGeometry, MeshLambertMaterial>
  private readonly bars: Rows<BoxGeometry, MeshLambertMaterial>
  private readonly anchors: Points<BufferGeometry, PointsMaterial>
  private readonly sprite = dot()
  private corners = new Float32Array(0)
  private rows = 0
  // What the spheres are connected to, as the last snapshot of a film at rest said: while a brush moves the spheres
  // the snapshots say nothing of it, and the bars go with the spheres.
  private pairs: Uint32Array | null = null
  private open: Uint8Array | null = null
  private shown = { spheres: true, squares: true, anchors: true, links: true }

  /** `lift` brings the squares and the anchors nearer to the eye: in front of the model that they lie on. `fov` is
   *  the angle of view of the camera from top to bottom, in degrees: three.js sizes points for one of 90. */
  constructor(lift: IUniform<number>, private readonly fov: number) {
    this.squares = new Rows(this.object, new BoxGeometry(1, 1, 1),
      changeShader(new MeshLambertMaterial(), BOX_EDGES, nearer(lift)), 1)
    // A sphere of radius 1, laid at side / sqrt(2): the corners of the square that it holds lie on it.
    this.balls = new Rows(this.object, new SphereGeometry(1, 18, 12),
      changeShader(new MeshLambertMaterial({ transparent: true, opacity: 0.85, depthWrite: false }), BUBBLE), 3)
    // Before the spheres, and seen through them.
    this.bars = new Rows(this.object, new BoxGeometry(1, 1, 1),
      changeShader(new MeshLambertMaterial({ color: LINK_COLOUR }), nearer(lift)), 2)
    this.anchors = new Points(new BufferGeometry(), changeShader(new PointsMaterial({
      color: ANCHOR_COLOUR, map: this.sprite, alphaTest: 0.5, sizeAttenuation: true,
    }), nearer(lift)))
    this.anchors.frustumCulled = false
    // After the spheres: an anchor lies on its sphere, and on those of its neighbours, and is seen through them.
    this.anchors.renderOrder = 4
    this.object.add(this.anchors)
  }

  /** Draws the rows of `mesh`; null or no rows draws none. */
  set(mesh: Snapshot | null): void {
    const rows = this.rows = mesh ? mesh.sizes.length : 0
    const before = this.open ? this.open.length : -1
    if (mesh?.links && mesh.open && mesh.open.length === rows) { this.pairs = mesh.links; this.open = mesh.open }
    else if (before !== rows) this.pairs = this.open = null
    if (!mesh || rows === 0) {
      if (this.squares.mesh) this.squares.mesh.count = 0
      if (this.balls.mesh) this.balls.mesh.count = 0
      if (this.bars.mesh) this.bars.mesh.count = 0
      this.anchors.geometry.setDrawRange(0, 0)
      return
    }
    const squares = this.squares.holding(rows), balls = this.balls.holding(rows)
    rowMatrices(mesh, 1, TILE, squares.instanceMatrix.array as Float32Array)
    rowMatrices(mesh, Math.SQRT1_2, Math.SQRT1_2, balls.instanceMatrix.array as Float32Array)
    this.colour(mesh)
    const links = this.pairs ? this.pairs.length >> 1 : 0, bars = this.bars.holding(links)
    if (this.pairs) linkMatrices(mesh, this.pairs, bars.instanceMatrix.array as Float32Array)
    ;(bars.instanceColor!.array as Float32Array).fill(1, 0, links * 3)
    bars.instanceMatrix.needsUpdate = bars.instanceColor!.needsUpdate = true
    bars.count = links
    for (const drawn of [squares, balls]) {
      drawn.instanceMatrix.needsUpdate = true
      drawn.instanceColor!.needsUpdate = true
      drawn.count = rows
    }

    if (this.corners.length < rows * 12) {
      this.corners = new Float32Array(Math.max(4096, Math.ceil(rows * 1.25)) * 12)
      this.anchors.geometry.dispose()
      this.anchors.geometry = new BufferGeometry()
      this.anchors.geometry.setAttribute('position', new BufferAttribute(this.corners, 3).setUsage(DynamicDrawUsage))
    }
    const corners = anchorsOf(mesh, this.corners)
    if (corners !== this.corners) this.corners.set(corners)
    this.anchors.geometry.attributes.position.needsUpdate = true
    this.anchors.geometry.setDrawRange(0, rows * 4)
    this.anchorSize = (ANCHOR * meanSide(mesh.sizes)) / Math.tan((this.fov * Math.PI) / 360)
    this.mesh = mesh
    this.show(this.shown.spheres, this.shown.squares, this.shown.anchors, this.shown.links)
  }

  private mesh: Snapshot | null = null
  private anchorSize = 0

  /** How much of the height of the canvas the pane has that is drawn next: three.js sizes points by the whole of it. */
  setPane(part: number): void {
    this.anchors.material.size = this.anchorSize * part
  }

  /** The colours of the spheres and of their squares: with the connections shown, those with an open side stand out. */
  private colour(mesh: Snapshot): void {
    const squares = this.squares.mesh, balls = this.balls.mesh, open = this.shown.links ? this.open : null
    if (!squares || !balls) return
    rowColours(mesh.kinds, SQUARE_PALE, squares.instanceColor!.array as Float32Array, open)
    rowColours(mesh.kinds, 0, balls.instanceColor!.array as Float32Array, open)
    squares.instanceColor!.needsUpdate = balls.instanceColor!.needsUpdate = true
  }

  /** Which of the four are drawn. */
  show(spheres: boolean, squares: boolean, anchors: boolean, links: boolean): void {
    const recolour = links !== this.shown.links
    if (this.balls.mesh) this.balls.mesh.visible = spheres
    if (this.squares.mesh) this.squares.mesh.visible = squares
    if (this.bars.mesh) this.bars.mesh.visible = links
    this.anchors.visible = anchors && this.rows > 0
    this.shown = { spheres, squares, anchors, links }
    if (recolour && this.mesh && this.rows > 0) this.colour(this.mesh)
  }

  /** What is drawn: for tests. */
  counts(): { spheres: number; squares: number; anchors: number; links: number } {
    return {
      spheres: this.balls.mesh?.visible ? this.balls.mesh.count : 0,
      squares: this.squares.mesh?.visible ? this.squares.mesh.count : 0,
      anchors: this.anchors.visible ? this.rows * 4 : 0,
      links: this.bars.mesh?.visible ? this.bars.mesh.count : 0,
    }
  }

  dispose(): void {
    this.squares.dispose()
    this.balls.dispose()
    this.bars.dispose()
    this.anchors.geometry.dispose()
    this.anchors.material.dispose()
    this.sprite.dispose()
  }
}
