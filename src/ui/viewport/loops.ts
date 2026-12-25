// The loops around the eyes, the nose and the mouth of a face, drawn on the model, with handles while they are adjusted.
import { BufferAttribute, BufferGeometry, Color, Group, Points, PointsMaterial } from 'three'
import type { IUniform } from 'three'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { Vec3 } from '../../engine/types'
import { curve } from '../face/outlines'
import type { FaceLoop, FacePart } from '../face/outlines'
import { ROUND, changeShader, nearer } from './shaders'

export const LOOP_COLOURS: Readonly<Record<FacePart, string>> = { eyes: '#45d3ff', mouth: '#ff6fae', nose: '#b6ee4c', ears: '#c9a2ff' }
const WIDTH = 3, HANDLE = 11           // pixels of the window

export class LoopLayer {
  readonly object = new Group()
  private readonly lines: LineSegments2
  private readonly handles: Points<BufferGeometry, PointsMaterial>
  private loops: readonly FaceLoop[] = []

  constructor(lift: IUniform<number>) {
    this.lines = new LineSegments2(new LineSegmentsGeometry(), changeShader(new LineMaterial({ linewidth: WIDTH, vertexColors: true }), nearer(lift)))
    this.handles = new Points(new BufferGeometry(), changeShader(new PointsMaterial({ size: HANDLE, sizeAttenuation: false, vertexColors: true }), nearer(lift), ROUND))
    this.handles.visible = false
    this.lines.frustumCulled = this.handles.frustumCulled = false
    this.lines.renderOrder = 3; this.handles.renderOrder = 4
    this.object.visible = false
    this.object.add(this.lines, this.handles)
  }

  get some(): boolean { return this.loops.length > 0 }

  set(loops: readonly FaceLoop[]): void {
    this.loops = loops
    const at: number[] = [], colours: number[] = [], ends: number[] = [], own: number[] = []
    for (const { points, part } of loops) {
      const line = curve(points), c = new Color(LOOP_COLOURS[part])
      line.forEach((p, i) => { at.push(...p, ...line[(i + 1) % line.length]); colours.push(c.r, c.g, c.b, c.r, c.g, c.b) })
      for (const p of points) { ends.push(...p); own.push(c.r, c.g, c.b) }
    }
    this.lines.geometry.dispose()
    this.lines.geometry = new LineSegmentsGeometry()
    if (at.length > 0) { this.lines.geometry.setPositions(at); this.lines.geometry.setColors(colours) }
    this.lines.visible = at.length > 0
    this.handles.geometry.dispose()
    this.handles.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(Float32Array.from(ends), 3)).setAttribute('color', new BufferAttribute(Float32Array.from(own), 3))
  }

  setHandles(on: boolean): void {
    this.handles.visible = on
  }

  /** The point of a loop that is nearest to a place, if one is within reach. With `apart` that is no further than to the next
   *  point of its loop: what cannot be told apart is not taken. */
  near(place: Vec3, reach: number, apart = false): { name: string; at: number } | null {
    const far = (p: Vec3, q: Vec3): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
    let best = reach, found: { name: string; at: number } | null = null
    for (const { name, points } of this.loops) points.forEach((p, at) => {
      const d = far(p, place), n = points.length
      if (d < best && (!apart || d < Math.min(far(p, points[(at + 1) % n]), far(p, points[(at + n - 1) % n])))) { best = d; found = { name, at } }
    })
    return found
  }

  dispose(): void {
    this.lines.geometry.dispose(); this.lines.material.dispose()
    this.handles.geometry.dispose(); this.handles.material.dispose()
  }
}
