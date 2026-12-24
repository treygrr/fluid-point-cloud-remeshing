// What the point edit draws on the model: a dot on every vertex that can be selected, a bigger one in the colour of
// the paint on every vertex that has a value set, rings around the vertex under the pointer, the selected vertex and
// its mirror images, and a cross along a direction that is set.
//
// Dots are round points whose size is a part of the spacing of the vertices there, so they grow as the view comes
// nearer and never run into each other; seen from far, where they would be smaller than a few pixels, they fade away
// and leave the model to be seen.
import {
  BufferAttribute, BufferGeometry, Color, Group, NormalBlending, Points, ShaderMaterial,
} from 'three'
import type { IUniform } from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { PaintKind, Vec3, VertexSet } from '../../engine/types'
import { PAINT_COLOURS } from './paintOverlay'
import { changeShader, nearer as drawnNearer } from './shaders'

/** A vertex with a value set on it, as it is marked. */
export interface Mark {
  position: Vec3
  normal: Vec3
  spacing: number
  amount: number             // -1 to 1; of a direction, how firmly it holds
  direction: Vec3 | null     // a unit tangent, for a cross
}

/** A vertex with a ring around it. */
export interface Ringed { position: Vec3; spacing: number }

/** The sizes of what is drawn, as parts of the spacing of the vertices, with the pixels they are kept between. */
export const MARK_SIZES = {
  dot: { part: 0.3, min: 2.5, max: 9 },
  set: { part: 0.62, min: 7, max: 24 },
  ring: { part: 1.0, min: 20, max: 44 },
} as const
/** A filled vertex is drawn as a small ring, a vertex of the model as a dot. */
const DOT_COLOUR = 0xe9eef6, DOT_OPACITY = 0.85
const RIM_COLOUR = 0xffffff, NONE_COLOUR = 0x3a404b
const HOVER_COLOUR = 0xffffff, SELECTED_COLOUR = 0xffd84a
/** The arms of the cross of a direction, in spacings of the vertices, and how wide its lines are in pixels. */
const CROSS_ARM = 0.9, CROSS_WIDTH = 2.5, CROSS_COLOUR = 0xf3e3ff

const VERTEX_SHADER = `
uniform float pixelsPerUnit;   // at a distance of 1
uniform float nearerBy;
uniform float leastPixels;
uniform float mostPixels;
attribute float size;          // across, model units
attribute vec4 colour;
attribute float ring;          // above 0: a ring, with this part of its radius as the width of the line
varying vec4 vColour;
varying float vRing;
varying float vPixels;
void main() {
  vec4 inView = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * inView;
  gl_Position.z = (gl_Position.z + projectionMatrix[2][2] * nearerBy) * gl_Position.w / (gl_Position.w - nearerBy);
  float pixels = size * pixelsPerUnit / max(-inView.z, 1e-9);
  vPixels = clamp(pixels, leastPixels, mostPixels);
  gl_PointSize = vPixels;
  vColour = colour;
  // Smaller than the least: it fades, so that many far dots do not hide the model.
  vColour.a *= clamp(pixels / leastPixels, 0.0, 1.0) * clamp(pixels / leastPixels, 0.0, 1.0);
  vRing = ring;
}`

const FRAGMENT_SHADER = `
varying vec4 vColour;
varying float vRing;
varying float vPixels;
void main() {
  float d = length(gl_PointCoord * 2.0 - 1.0);
  float soft = 2.0 / vPixels;
  float alpha = vColour.a * (1.0 - smoothstep(1.0 - soft, 1.0, d));
  if (vRing > 0.0) {
    float inner = 1.0 - max(vRing, 3.0 / vPixels);
    alpha *= smoothstep(inner - soft, inner, d);
  }
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(vColour.rgb, alpha);
  #include <colorspace_fragment>
}`

interface Layer { points: Points<BufferGeometry, ShaderMaterial>; count: number }

/** Size, red, green, blue, opacity and ring of one point. */
type Spot = [position: Vec3, size: number, colour: number, opacity: number, ring: number]

export class VertexMarks {
  readonly object = new Group()
  private readonly scale: IUniform<number> = { value: 1 }
  private readonly dots: Layer
  private readonly set: Layer
  private readonly rings: Layer
  private readonly crosses: LineSegments2
  private marked = 0

  /** `nearer` is how much nearer to the eye than they are the marks are drawn: over the cubes and the quads. */
  constructor(private readonly nearer: IUniform<number>) {
    this.dots = this.layer(MARK_SIZES.dot)
    this.set = this.layer(MARK_SIZES.set)
    this.rings = this.layer(MARK_SIZES.ring)
    this.crosses = new LineSegments2(new LineSegmentsGeometry(), changeShader(new LineMaterial({
      color: CROSS_COLOUR, linewidth: CROSS_WIDTH, transparent: true, opacity: 0.95, depthWrite: false,
    }), drawnNearer(nearer)))
    this.crosses.visible = this.crosses.frustumCulled = false
    this.object.add(this.dots.points, this.set.points, this.crosses, this.rings.points)
  }

  private layer(sizes: { min: number; max: number }): Layer {
    const material = new ShaderMaterial({
      vertexShader: VERTEX_SHADER, fragmentShader: FRAGMENT_SHADER, transparent: true, depthWrite: false,
      blending: NormalBlending,
      uniforms: {
        pixelsPerUnit: this.scale, nearerBy: this.nearer,
        leastPixels: { value: sizes.min }, mostPixels: { value: sizes.max },
      },
    })
    const points = new Points(new BufferGeometry(), material)
    points.visible = points.frustumCulled = false
    return { points, count: 0 }
  }

  private fill(layer: Layer, spots: readonly Spot[]): void {
    const n = spots.length
    const position = new Float32Array(n * 3), size = new Float32Array(n), colour = new Float32Array(n * 4)
    const ring = new Float32Array(n), tint = new Color()
    spots.forEach(([at, across, hex, opacity, ringed], i) => {
      position.set(at, i * 3)
      size[i] = across
      tint.set(hex)
      colour.set([tint.r, tint.g, tint.b, opacity], i * 4)
      ring[i] = ringed
    })
    this.put(layer, position, size, colour, ring)
  }

  private put(layer: Layer, position: Float32Array, size: Float32Array, colour: Float32Array, ring: Float32Array): void {
    layer.points.geometry.dispose()
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(position, 3))
    geometry.setAttribute('size', new BufferAttribute(size, 1))
    geometry.setAttribute('colour', new BufferAttribute(colour, 4))
    geometry.setAttribute('ring', new BufferAttribute(ring, 1))
    layer.points.geometry = geometry
    layer.count = size.length
    layer.points.visible = layer.count > 0
  }

  /** Pixels that one model unit covers at a distance of 1 from the eye: the height of the drawing in pixels over
   *  twice the tangent of half the angle of view. */
  setScale(pixelsPerUnit: number): void {
    this.scale.value = pixelsPerUnit
  }

  /** A dot on every vertex; null takes them away. The vertices of the model are dots, the filled ones small rings. */
  setVertices(vertices: VertexSet | null): void {
    const n = vertices ? vertices.spacing.length : 0
    const size = new Float32Array(n), colour = new Float32Array(n * 4), ring = new Float32Array(n)
    const tint = new Color(DOT_COLOUR)
    for (let v = 0; v < n && vertices; v++) {
      size[v] = vertices.spacing[v] * MARK_SIZES.dot.part
      colour.set([tint.r, tint.g, tint.b, DOT_OPACITY], v * 4)
      ring[v] = v >= vertices.modelVertices ? 0.45 : 0
    }
    this.put(this.dots, vertices ? vertices.positions.slice() : new Float32Array(0), size, colour, ring)
  }

  /** The vertices with a value of one kind set on them: a dot in the colour of that paint, pale for a small value
   *  and dark for one that takes away, with a white rim; and a cross along a direction. */
  setMarks(kind: PaintKind, marks: readonly Mark[]): void {
    const spots: Spot[] = [], lines: number[] = []
    for (const mark of marks) {
      const across = mark.spacing * MARK_SIZES.set.part, value = Math.min(1, Math.abs(mark.amount))
      const colours = PAINT_COLOURS[kind]
      spots.push([mark.position, across * 1.3, RIM_COLOUR, 0.95, 0])
      spots.push([mark.position, across, NONE_COLOUR, 1, 0])
      if (value > 0) spots.push([mark.position, across, mark.amount < 0 ? colours.taken : colours.added, 0.35 + 0.65 * value, 0])
      if (!mark.direction) continue
      const [nx, ny, nz] = mark.normal, [dx, dy, dz] = mark.direction, arm = mark.spacing * CROSS_ARM
      const arms = [dx, dy, dz, ny * dz - nz * dy, nz * dx - nx * dz, nx * dy - ny * dx]
      for (let a = 0; a < 6; a += 3) {
        for (const side of [-1, 1]) for (let k = 0; k < 3; k++) lines.push(mark.position[k] + side * arm * arms[a + k])
      }
    }
    this.marked = marks.length
    this.fill(this.set, spots)
    this.crosses.geometry.dispose()
    this.crosses.geometry = new LineSegmentsGeometry()
    if (lines.length) this.crosses.geometry.setPositions(lines)
    this.crosses.visible = lines.length > 0
  }

  /** Rings: around the vertex under the pointer, around the selected one, and paler around its mirror images. */
  setRings(hover: Ringed | null, selected: Ringed | null, mirrored: readonly Ringed[]): void {
    const spots: Spot[] = []
    const ring = (at: Ringed, colour: number, opacity: number, part: number, width: number): void => {
      spots.push([at.position, at.spacing * MARK_SIZES.ring.part * part, colour, opacity, width])
    }
    for (const at of mirrored) ring(at, SELECTED_COLOUR, 0.65, 1, 0.14)
    if (hover) ring(hover, HOVER_COLOUR, 0.9, 0.8, 0.12)
    if (selected) ring(selected, SELECTED_COLOUR, 1, 1.2, 0.2)
    this.fill(this.rings, spots)
  }

  /** How many dots, marks and rings are drawn: for tests. */
  counts(): { dots: number; marks: number; rings: number; crosses: boolean } {
    return { dots: this.dots.count, marks: this.marked, rings: this.rings.count, crosses: this.crosses.visible }
  }

  dispose(): void {
    for (const layer of [this.dots, this.set, this.rings]) {
      layer.points.geometry.dispose()
      layer.points.material.dispose()
    }
    this.crosses.geometry.dispose()
    this.crosses.material.dispose()
  }
}
