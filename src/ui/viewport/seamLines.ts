// Seams and flows as they are drawn on the model, and the handles of the loop that is being changed: lines a few pixels
// wide over the cubes and the quads, hidden where the model hides them (docs/DESIGN.md, section 1, item 15).
import { BufferAttribute, BufferGeometry, Group, Points, ShaderMaterial } from 'three'
import type { IUniform } from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { Vec3 } from '../../engine/types'
import type { LineShown } from '../seams'
import { changeShader, nearer as drawnNearer } from './shaders'

const LOOKS: Record<LineShown['look'], { width: number; opacity: number }> = {
  image: { width: 2, opacity: 0.6 }, plain: { width: 3, opacity: 0.95 }, preview: { width: 2.5, opacity: 0.55 },
  hand: { width: 4, opacity: 1 },
}
/** A handle: a white dot with a dark rim, this many pixels across. */
const HANDLE_PIXELS = 13

const VERTEX_SHADER = `
uniform float nearerBy;
uniform float pixels;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z = (gl_Position.z + projectionMatrix[2][2] * nearerBy) * gl_Position.w / (gl_Position.w - nearerBy);
  gl_PointSize = pixels;
}`
const FRAGMENT_SHADER = `
void main() {
  float d = length(gl_PointCoord * 2.0 - 1.0);
  if (d > 1.0) discard;
  gl_FragColor = vec4(d > 0.68 ? vec3(0.04, 0.16, 0.2) : vec3(1.0), 1.0 - smoothstep(0.9, 1.0, d));
}`

export class SeamLines {
  readonly object = new Group()
  private readonly lines = new Map<string, LineSegments2>()      // by colour and look
  private readonly dots: Points<BufferGeometry, ShaderMaterial>
  private drawn = 0
  private handles = 0

  constructor(private readonly nearer: IUniform<number>, pixelRatio: number) {
    this.dots = new Points(new BufferGeometry(), new ShaderMaterial({
      vertexShader: VERTEX_SHADER, fragmentShader: FRAGMENT_SHADER, transparent: true, depthWrite: false,
      uniforms: { nearerBy: nearer, pixels: { value: HANDLE_PIXELS * pixelRatio } },
    }))
    this.dots.visible = this.dots.frustumCulled = false
    this.dots.renderOrder = 1
    this.object.add(this.dots)
  }

  set(lines: readonly LineShown[], handles: readonly Vec3[]): void {
    const segments = new Map<string, { line: LineShown; positions: number[] }>()
    for (const line of lines) {
      const key = `${line.colour} ${line.look}`, n = line.points.length / 3
      let part = segments.get(key)
      if (!part) segments.set(key, part = { line, positions: [] })
      for (let k = 0; k < (line.closed ? n : n - 1); k++) {
        const a = k * 3, b = ((k + 1) % n) * 3
        for (let c = 0; c < 3; c++) part.positions.push(line.points[a + c])
        for (let c = 0; c < 3; c++) part.positions.push(line.points[b + c])
      }
    }
    for (const [key, drawn] of this.lines) drawn.visible = segments.has(key)
    for (const [key, { line, positions }] of segments) {
      let drawn = this.lines.get(key)
      if (!drawn) {
        const { width, opacity } = LOOKS[line.look]
        drawn = new LineSegments2(new LineSegmentsGeometry(), changeShader(new LineMaterial({
          color: line.colour, linewidth: width, transparent: true, opacity, depthWrite: false,
        }), drawnNearer(this.nearer)))
        drawn.frustumCulled = false
        this.lines.set(key, drawn)
        this.object.add(drawn)
      }
      drawn.geometry.dispose()
      drawn.geometry = new LineSegmentsGeometry()
      drawn.visible = positions.length > 0
      if (positions.length) drawn.geometry.setPositions(positions)
    }
    this.dots.geometry.dispose()
    this.dots.geometry = new BufferGeometry()
    this.dots.geometry.setAttribute('position', new BufferAttribute(new Float32Array(handles.flat()), 3))
    this.dots.visible = handles.length > 0
    this.drawn = lines.length
    this.handles = handles.length
  }

  /** What is drawn: for tests. */
  counts(): { lines: number; handles: number } {
    return { lines: this.drawn, handles: this.handles }
  }

  dispose(): void {
    for (const part of [...this.lines.values(), this.dots]) {
      part.geometry.dispose()
      part.material.dispose()
    }
  }
}
