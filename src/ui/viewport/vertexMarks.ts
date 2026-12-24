// What the point edit draws on the model: an outline around the square under the pointer, around the selected square
// and, paler, around its mirror images; a dot in the colour of the paint on every square whose point has a value
// set; and a cross along a direction that is set.
//
// A point that has no square in the run that is shown, because its density was set to take it away, is drawn where
// its vertex is: with a round ring in place of the outline.
//
// The outlines are lines of a few pixels, a little wider than the square as it is drawn. The dots are round points
// whose size is a part of the side of the square, so they grow as the view comes nearer; they are never smaller
// than a few pixels, so that what is set is seen from far too.
import {
  BufferAttribute, BufferGeometry, Color, Group, NormalBlending, Points, ShaderMaterial,
} from 'three'
import type { IUniform } from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { PaintKind, Vec3 } from '../../engine/types'
import { PAINT_COLOURS } from './paintOverlay'
import { changeShader, nearer as drawnNearer } from './shaders'

/** A point as it is drawn: a square of the cloud, or with no axis the place of a vertex that has no square. */
export interface Ringed {
  position: Vec3
  normal: Vec3
  axis: Vec3 | null          // one side of the square runs along it
  size: number               // the side of the square at its full size; of a vertex, how far apart the vertices are
}

/** A point with a value set on it, as it is marked. */
export interface Mark extends Ringed {
  amount: number             // -1 to 1; of a direction, how firmly it holds
  direction: Vec3 | null     // a unit tangent, for a cross
}

/** The sizes of what is drawn, as parts of the side of the square as it is drawn, with the pixels they are kept
 *  between. `outline` is how much wider than the square its outline is. */
export const MARK_SIZES = {
  set: { part: 0.62, min: 7, max: 64 },
  ring: { part: 1.5, min: 20, max: 64 },
  outline: 1.16,
} as const
const RIM_COLOUR = 0xffffff, NONE_COLOUR = 0x3a404b
const HOVER_COLOUR = 0xffffff, SELECTED_COLOUR = 0xffd84a
/** The outlines: colour, width in pixels, and how solid. */
const OUTLINES = {
  mirrored: { colour: SELECTED_COLOUR, width: 2, opacity: 0.7 },
  hover: { colour: HOVER_COLOUR, width: 2, opacity: 0.9 },
  selected: { colour: SELECTED_COLOUR, width: 3.5, opacity: 1 },
} as const
type Outlined = keyof typeof OUTLINES
/** The arms of the cross of a direction, in sides of the square, and how wide its lines are in pixels. */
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

/** Place, size, colour, opacity and ring of one round point. */
type Spot = [position: Vec3, size: number, colour: number, opacity: number, ring: number]

export class VertexMarks {
  readonly object = new Group()
  private readonly scale: IUniform<number> = { value: 1 }
  private readonly set: Layer
  private readonly rings: Layer
  private readonly crosses: LineSegments2
  private readonly outlines: Record<Outlined, LineSegments2>
  private cubeScale = 1            // the squares are drawn at this part of their side
  private kind: PaintKind = 'density'
  private marks: readonly Mark[] = []
  private hover: Ringed | null = null
  private selected: Ringed | null = null
  private mirrored: readonly Ringed[] = []
  private outlined = 0

  /** `nearer` is how much nearer to the eye than they are the marks are drawn: over the cubes and the quads. */
  constructor(private readonly nearer: IUniform<number>) {
    this.set = this.layer(MARK_SIZES.set)
    this.rings = this.layer(MARK_SIZES.ring)
    this.crosses = this.lines(CROSS_COLOUR, CROSS_WIDTH, 0.95)
    const outline = (which: Outlined): LineSegments2 =>
      this.lines(OUTLINES[which].colour, OUTLINES[which].width, OUTLINES[which].opacity)
    this.outlines = { mirrored: outline('mirrored'), hover: outline('hover'), selected: outline('selected') }
    this.object.add(this.set.points, this.crosses, this.rings.points, this.outlines.mirrored, this.outlines.hover,
      this.outlines.selected)
  }

  private lines(colour: number, width: number, opacity: number): LineSegments2 {
    const lines = new LineSegments2(new LineSegmentsGeometry(), changeShader(new LineMaterial({
      color: colour, linewidth: width, transparent: true, opacity, depthWrite: false,
    }), drawnNearer(this.nearer)))
    lines.visible = lines.frustumCulled = false
    return lines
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
    layer.points.geometry.dispose()
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(position, 3))
    geometry.setAttribute('size', new BufferAttribute(size, 1))
    geometry.setAttribute('colour', new BufferAttribute(colour, 4))
    geometry.setAttribute('ring', new BufferAttribute(ring, 1))
    layer.points.geometry = geometry
    layer.count = n
    layer.points.visible = n > 0
  }

  private segments(lines: LineSegments2, positions: number[]): void {
    lines.geometry.dispose()
    lines.geometry = new LineSegmentsGeometry()
    if (positions.length) lines.geometry.setPositions(positions)
    lines.visible = positions.length > 0
  }

  /** The side of what is drawn of a point: of a square as the cubes are drawn, of a bare vertex its spacing. */
  private side(at: Ringed): number {
    return at.axis ? at.size * this.cubeScale : at.size
  }

  /** Pixels that one model unit covers at a distance of 1 from the eye: the height of the drawing in pixels over
   *  twice the tangent of half the angle of view. */
  setScale(pixelsPerUnit: number): void {
    this.scale.value = pixelsPerUnit
  }

  /** The part of their side that the cubes are drawn at: what is drawn around them and on them goes with it. */
  setCubeScale(scale: number): void {
    if (scale === this.cubeScale) return
    this.cubeScale = scale
    this.drawMarks()
    this.drawRings()
  }

  /** The points with a value of one kind set on them: a dot on the square in the colour of that paint, pale for a
   *  small value and dark for one that takes away, with a white rim; and a cross along a direction. */
  setMarks(kind: PaintKind, marks: readonly Mark[]): void {
    this.kind = kind
    this.marks = marks
    this.drawMarks()
  }

  private drawMarks(): void {
    const spots: Spot[] = [], lines: number[] = [], colours = PAINT_COLOURS[this.kind]
    for (const mark of this.marks) {
      const across = this.side(mark) * MARK_SIZES.set.part, value = Math.min(1, Math.abs(mark.amount))
      spots.push([mark.position, across * 1.3, RIM_COLOUR, 0.95, 0])
      spots.push([mark.position, across, NONE_COLOUR, 1, 0])
      if (value > 0) spots.push([mark.position, across, mark.amount < 0 ? colours.taken : colours.added, 0.35 + 0.65 * value, 0])
      if (!mark.direction) continue
      const [nx, ny, nz] = mark.normal, [dx, dy, dz] = mark.direction, arm = this.side(mark) * CROSS_ARM
      const arms = [dx, dy, dz, ny * dz - nz * dy, nz * dx - nx * dz, nx * dy - ny * dx]
      for (let a = 0; a < 6; a += 3) {
        for (const side of [-1, 1]) for (let k = 0; k < 3; k++) lines.push(mark.position[k] + side * arm * arms[a + k])
      }
    }
    this.fill(this.set, spots)
    this.segments(this.crosses, lines)
  }

  /** What is ringed: the point under the pointer, the selected one, and paler its mirror images. A square gets an
   *  outline, a vertex without a square a round ring. */
  setRings(hover: Ringed | null, selected: Ringed | null, mirrored: readonly Ringed[]): void {
    this.hover = hover
    this.selected = selected
    this.mirrored = mirrored
    this.drawRings()
  }

  private drawRings(): void {
    const spots: Spot[] = []
    const lines: Record<Outlined, number[]> = { mirrored: [], hover: [], selected: [] }
    this.outlined = 0
    const draw = (at: Ringed, which: Outlined, part: number, width: number): void => {
      const { colour, opacity } = OUTLINES[which]
      if (!at.axis) {
        spots.push([at.position, at.size * MARK_SIZES.ring.part * part, colour, opacity, width])
        return
      }
      // The four sides of the square, a little outside it: along its axis, and along normal x axis.
      const [nx, ny, nz] = at.normal, [ux, uy, uz] = at.axis, half = (this.side(at) * MARK_SIZES.outline * part) / 2
      const u = [ux * half, uy * half, uz * half]
      const v = [(ny * uz - nz * uy) * half, (nz * ux - nx * uz) * half, (nx * uy - ny * ux) * half]
      const corner = (a: number, b: number): number[] => at.position.map((x, k) => x + a * u[k] + b * v[k])
      const corners = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
      for (let k = 0; k < 4; k++) lines[which].push(...corners[k], ...corners[(k + 1) % 4])
      this.outlined++
    }
    for (const at of this.mirrored) draw(at, 'mirrored', 1, 0.14)
    if (this.hover) draw(this.hover, 'hover', 0.94, 0.12)
    if (this.selected) draw(this.selected, 'selected', 1.06, 0.2)
    this.fill(this.rings, spots)
    for (const which of Object.keys(lines) as Outlined[]) this.segments(this.outlines[which], lines[which])
  }

  /** How many marks are drawn, and how many points are ringed: `rings` counts them all, `outlines` those of them
   *  that are squares. For tests. */
  counts(): { marks: number; rings: number; outlines: number; crosses: boolean } {
    return {
      marks: this.marks.length, rings: this.rings.count + this.outlined, outlines: this.outlined,
      crosses: this.crosses.visible,
    }
  }

  dispose(): void {
    for (const layer of [this.set, this.rings]) {
      layer.points.geometry.dispose()
      layer.points.material.dispose()
    }
    for (const lines of [this.crosses, ...Object.values(this.outlines)]) {
      lines.geometry.dispose()
      lines.material.dispose()
    }
  }
}
