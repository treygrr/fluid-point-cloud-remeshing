// The ring that shows where the brush is and how large: it lies on the fluid under the pointer.
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three'
import type { Vec3 } from '../../engine/types'

const SEGMENTS = 96
const Z = new Vector3(0, 0, 1)
const COLOURS = { move: 0xffffff, relax: 0x7fe0a0, edge: 0x10141a }

/** A flat band between two circles around the origin, in the plane of x and y: the inner circle is set later. */
function band(): BufferGeometry {
  const geometry = new BufferGeometry(), index: number[] = []
  geometry.setAttribute('position', new BufferAttribute(new Float32Array((SEGMENTS + 1) * 6), 3))
  for (let i = 0; i < SEGMENTS; i++) {
    const a = i * 2
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  geometry.setIndex(index)
  return geometry
}

/** Makes the band run from `inner` to `outer`. */
function shape(geometry: BufferGeometry, inner: number, outer: number): void {
  const at = geometry.getAttribute('position') as BufferAttribute
  for (let i = 0; i <= SEGMENTS; i++) {
    const a = (i / SEGMENTS) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a)
    at.setXYZ(i * 2, inner * c, inner * s, 0)
    at.setXYZ(i * 2 + 1, outer * c, outer * s, 0)
  }
  at.needsUpdate = true
}

export class BrushRing {
  readonly object = new Group()
  // A light band on a dark one a little wider: seen on the bubbles and on the background alike.
  private readonly line: Mesh<BufferGeometry, MeshBasicMaterial>
  private readonly edge: Mesh<BufferGeometry, MeshBasicMaterial>
  private readonly turn = new Quaternion()
  private readonly normal = new Vector3()

  constructor() {
    // Seen through everything: the ring is a pointer, not a part of the scene.
    const material = (color: number, opacity: number): MeshBasicMaterial =>
      new MeshBasicMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, side: DoubleSide })
    this.edge = new Mesh(band(), material(COLOURS.edge, 0.55))
    this.line = new Mesh(band(), material(COLOURS.move, 0.95))
    this.edge.renderOrder = 10
    this.line.renderOrder = 11
    this.edge.frustumCulled = this.line.frustumCulled = false
    this.object.add(this.edge, this.line)
    this.object.visible = false
  }

  /** `width` is how wide the line is, in the units of the radius. `relaxing` gives it the colour of Relax. */
  set(point: Vec3, normal: Vec3, radius: number, width: number, relaxing: boolean): void {
    this.object.position.set(point[0], point[1], point[2])
    this.object.quaternion.copy(this.turn.setFromUnitVectors(Z, this.normal.set(normal[0], normal[1], normal[2]).normalize()))
    this.object.scale.setScalar(radius)
    const w = radius > 0 ? Math.min(0.5, width / radius) : 0
    shape(this.line.geometry, 1 - w, 1)
    shape(this.edge.geometry, 1 - 1.75 * w, 1 + 0.75 * w)
    this.line.material.color.set(relaxing ? COLOURS.relax : COLOURS.move)
    this.object.visible = radius > 0
  }

  hide(): void {
    this.object.visible = false
  }

  dispose(): void {
    for (const part of [this.line, this.edge]) {
      part.geometry.dispose()
      part.material.dispose()
    }
  }
}
