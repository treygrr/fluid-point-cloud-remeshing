// The three.js side of the viewport: camera, model, the result, the paint, and finding the surface under the pointer.
// It draws only when something has changed: whoever changes the scene calls requestRender().
//
// What is drawn, from the model outwards: the model; the last finished result, dimmed, while a new run streams; the
// quads of the result and the cloud as cubes; the paint of the selected brush as a skin over all of it; for the point
// edit the squares that are selected and what is set on them; the planes of the mirrors; the ring of the brush, and its mirror
// images. What tools draw of their own goes into `overlay`.
import {
  BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, Group, HemisphereLight, LineBasicMaterial,
  LineLoop, LineSegments, Mesh, MeshBasicMaterial, MeshStandardMaterial, MOUSE, PerspectiveCamera, Ray, Raycaster, Scene, Vector2,
  Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { MeshBVH } from 'three-mesh-bvh'
import type {
  Mirror, PaintKind, PaintSurface, PaintValues, Ring, Snapshot, SourceInfo, SourceInput, Vec3,
} from '../../engine/types'
import type { LineShown } from '../seams'
import { DEFAULT_VIEW } from '../store'
import type { ViewSettings } from '../store'
import { ringShape } from '../tools/ring'
import type { RingShape } from '../tools/ring'
import { imagesOf, mirrorPoint, mirrorVector } from '../tools/symmetry'
import { ringOnSurface } from './brushRing'
import { Cubes, cubeSides, ON_QUADS } from './cubes'
import { PAINT_OVER, PaintOverlay } from './paintOverlay'
import { Quads, quadEdges } from './quads'
import { SeamLines } from './seamLines'
import { smoothTriangles } from './smooth'
import { VertexMarks } from './vertexMarks'
import type { Mark, Ringed } from './vertexMarks'

/** A place on the surface of the model. */
export interface SurfaceHit {
  point: Vec3
  normal: Vec3               // unit, of the triangle; as the model has it, so it may point away from the eye
  distance: number           // from the camera
}

const BACKGROUND = 0x1a1d23
const QUAD_COLOURS = { face: 0xb8bbbf, edge: 0x14181f }
/** The same, most of the way to the background. */
const KEPT_COLOURS = { face: 0x50545b, edge: 0x2b3039 }
const RING_COLOUR = 0xffffff

/** Quads follow a curved model only roughly, so they are drawn this much nearer to the eye than they are, as a part
 *  of the mean side of the cubes: in front of the model, also where they cut under it. */
const QUADS_NEARER = 0.25
/** The lines along a painted direction, as a part of the diagonal of the paint surface. */
const DIRECTION_LINE = 0.008
/** The marks of the point edit are drawn at least this much nearer to the eye than they are, and at most that much:
 *  over the cubes where those are small, and not through the model where they are big. As parts of the diagonal. */
const MARKS_NEARER = { least: 0.0015, most: 0.02 }
/** The plane of a mirror reaches this much further than the model's box, and has these colours for x, y and z. */
const PLANE_ROOM = 1.12
const PLANE_COLOURS = [0xff6b6b, 0x7bd88f, 0x6ba8ff]

const centreOf = (info: SourceInfo): Vec3 => [
  (info.bboxMin[0] + info.bboxMax[0]) / 2, (info.bboxMin[1] + info.bboxMax[1]) / 2,
  (info.bboxMin[2] + info.bboxMax[2]) / 2,
]

/** The edges of the original mesh are blue, to be told from those of the quads: on its faces, and with none. */
const MODEL_EDGE = { on: 0x2c5fa3, bare: 0x5f93d6 }

export class Viewport {
  readonly scene = new Scene()
  readonly camera = new PerspectiveCamera(35, 1, 0.01, 100)
  /** For whatever tools draw into the scene: strokes, a brush circle. In model space, above the model. */
  readonly overlay = new Group()
  readonly canvas: HTMLCanvasElement

  private readonly renderer: WebGLRenderer
  private readonly controls: OrbitControls
  private readonly raycaster = new Raycaster()
  private readonly model: Mesh<BufferGeometry, MeshStandardMaterial>
  // How much nearer to the eye the result and the kept result are drawn.
  private readonly resultNearer = { value: 0 }
  private readonly keptNearer = { value: 0 }
  private readonly kept = new Quads(KEPT_COLOURS, this.keptNearer)
  private readonly quads = new Quads(QUAD_COLOURS, this.resultNearer)
  private readonly cubes = new Cubes(this.resultNearer)
  private readonly paint = new PaintOverlay()
  private readonly marksNearer = { value: 0 }
  private readonly marks = new VertexMarks(this.marksNearer)
  private readonly seams: SeamLines
  private readonly planes = new Group()
  private readonly ring: LineSegments2
  private readonly observer: ResizeObserver
  private bvh: MeshBVH | null = null
  private sourceMesh: SourceInput | null = null
  private readonly modelEdges = new LineSegments(new BufferGeometry(), new LineBasicMaterial())
  private edgesMade = false        // of the model that is loaded
  private modelSmooth = false      // the geometry of the model that is drawn is the one for smooth shading
  private source: SourceInfo | null = null
  private radius = 0               // of the model around the centre of its box
  private result: Snapshot | null = null
  private meanSide = 0             // of the cubes of the result
  private hasQuads = false
  private hasKept = false
  private hasPaint = false
  private pointMode = false        // the point edit is on
  private mirrored = ''            // the planes that are drawn, as a text
  private paintLaid = false        // the paint lies over what is drawn on the model now
  private cubeScale = 1            // the cubes are drawn at this part of their side
  private view: ViewSettings = { ...DEFAULT_VIEW }
  private frameRequest = 0

  constructor(private readonly host: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.canvas = this.renderer.domElement
    host.appendChild(this.canvas)
    this.scene.background = new Color(BACKGROUND)

    this.camera.position.set(1, 0.7, 2)
    const key = new DirectionalLight(0xffffff, 1.9)
    key.position.set(-0.6, 0.9, 1)                 // over the left shoulder: it moves with the camera
    this.camera.add(key, key.target)
    this.scene.add(this.camera, new HemisphereLight(0xdfe8f5, 0x6a665e, 2.2))

    // Pushed back a little in depth, so that points lying on the surface are drawn in front of it.
    this.model = new Mesh(new BufferGeometry(), new MeshStandardMaterial({
      color: 0x8d949f, roughness: 0.8, metalness: 0, flatShading: true, side: DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
    }))
    this.model.visible = false
    // Drawn over the cubes, the quads and the paint: only the model itself hides the ring (see setBrush).
    this.ring = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({
      color: RING_COLOUR, linewidth: 1.75, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false,
    }))
    this.ring.visible = this.ring.frustumCulled = false
    this.marks.object.visible = false
    this.seams = new SeamLines(this.marksNearer, this.renderer.getPixelRatio())
    const layers = [
      this.kept.object, this.quads.object, this.cubes.object, this.paint.object, this.planes, this.seams.object, this.marks.object,
      this.ring, this.overlay,
    ]
    layers.forEach((layer, order) => { layer.renderOrder = order + 1 })
    this.modelEdges.visible = this.modelEdges.frustumCulled = false
    this.scene.add(this.model, this.modelEdges, ...layers)

    this.controls = new OrbitControls(this.camera, this.canvas)
    this.controls.zoomToCursor = true
    this.controls.addEventListener('change', () => this.requestRender())
    this.setLeftButtonOrbits(true)

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    this.resize()
  }

  // ---- Model ---------------------------------------------------------------------------------------------------

  /** `mesh` is kept: its index buffer is put in another order for the search tree. Frames the camera on the model. */
  setSource(mesh: SourceInput | null, info: SourceInfo | null): void {
    this.model.geometry.dispose()
    this.bvh = null
    this.source = info
    this.sourceMesh = mesh && info ? mesh : null
    this.modelSmooth = this.edgesMade = false
    this.model.material.flatShading = this.model.material.needsUpdate = true
    if (mesh && info) {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3))
      geometry.setIndex(new BufferAttribute(mesh.indices, 1))
      this.bvh = new MeshBVH(geometry)
      this.model.geometry = geometry
      const [x, y, z] = centreOf(info), p = mesh.positions
      let most = 0
      for (let i = 0; i < p.length; i += 3) most = Math.max(most, (p[i] - x) ** 2 + (p[i + 1] - y) ** 2 + (p[i + 2] - z) ** 2)
      this.radius = Math.sqrt(most)
      this.camera.position.set(0.55, 0.4, 1)
      this.controls.target.set(0, 0, 0)
      this.frame()
    }
    this.show()
  }

  /** Moves the camera so that the whole model is seen, from the direction it looks from now. */
  frame(): void {
    if (!this.source) return
    const centre = new Vector3(...centreOf(this.source))
    const direction = this.camera.position.clone().sub(this.controls.target).normalize()
    const vertical = (this.camera.fov * Math.PI) / 360
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect)
    const distance = (this.radius * 1.12) / Math.sin(Math.min(vertical, horizontal))
    this.controls.target.copy(centre)
    this.camera.position.copy(centre).addScaledVector(direction, distance)
    this.controls.minDistance = this.source.diagonal * 0.01
    this.controls.maxDistance = this.source.diagonal * 20
    this.controls.update()
    this.requestRender()
  }

  // ---- Result --------------------------------------------------------------------------------------------------

  /** `mesh` is kept and drawn from as it is: after changing it in place, call this again. Every row is a cube; with
   *  quads, the quads are drawn too and the cubes sit small on their corners. */
  setResult(mesh: Snapshot | null): void {
    this.result = mesh && mesh.sizes.length > 0 ? mesh : null
    this.meanSide = this.result ? cubeSides(this.result.sizes).mean : 0
    this.hasQuads = this.quads.set(this.result)
    this.cubeScale = this.scaleOfCubes()
    this.cubes.set(this.result, this.cubeScale)
    this.show()
  }

  /** The last finished result, drawn dimmed while the cloud of a new run streams over it; null removes it. */
  setKept(mesh: Snapshot | null): void {
    this.hasKept = this.kept.set(mesh)
    this.keptNearer.value = mesh ? QUADS_NEARER * cubeSides(mesh.sizes).mean : 0
    this.show()
  }

  /** The surface that paint is drawn on: built once per model; null removes it. Its arrays are kept. */
  setPaintSurface(surface: PaintSurface | null): void {
    let diagonal = 0
    if (surface) {
      const p = surface.positions, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i < p.length; i++) {
        if (p[i] < low[i % 3]) low[i % 3] = p[i]
        if (p[i] > high[i % 3]) high[i % 3] = p[i]
      }
      diagonal = p.length ? Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) : 0
    }
    this.paint.setSurface(surface, diagonal * DIRECTION_LINE)
    this.hasPaint = false
    this.show()
  }

  /** Colours it with what is painted of one kind; null hides it. */
  setPaint(values: PaintValues | null): void {
    this.hasPaint = this.paint.setValues(values)
    this.show(false)
  }

  /** The ring of the brush under the pointer; radius in percent of D. null hides it. The ring lies on the model, one
   *  radius from `at`, and is drawn where the model does not hide it from the eye. With mirror planes there is a ring
   *  at every image of the place too: where the brush paints as well. */
  setBrush(at: { point: Vec3; normal: Vec3 } | null, radius: number, mirror?: Mirror): void {
    const bvh = this.bvh, reach = this.percent(radius)
    this.ring.visible = false
    if (at && bvh && reach > 0) {
      const from = new Vector3(), found = { point: new Vector3(), distance: 0, faceIndex: 0 }
      const eye = this.camera.getWorldPosition(new Vector3()), ray = new Ray(eye), lines: number[] = []
      for (const signs of imagesOf(mirror)) {
        const ring = ringOnSurface(mirrorPoint(at.point, signs, mirror), mirrorVector(at.normal, signs), reach, (p, to) => {
          if (!bvh.closestPointToPoint(from.set(p[0], p[1], p[2]), found, 0, reach)) return false
          found.point.toArray(to)
          return true
        })
        // A point of the ring is seen when the model has nothing in front of it.
        const seen: boolean[] = []
        for (let i = 0; i < ring.length; i += 3) {
          const distance = ray.direction.fromArray(ring, i).sub(eye).length()
          ray.direction.normalize()
          const hit = bvh.raycastFirst(ray, DoubleSide)
          seen.push(!hit || hit.distance > distance - Math.max(reach * 0.05, this.percent(0.05)))
        }
        for (let i = 0; i + 1 < seen.length; i++) {
          if (seen[i] && seen[i + 1]) for (let k = 0; k < 6; k++) lines.push(ring[i * 3 + k])
        }
      }
      if (lines.length) {
        this.ring.geometry.dispose()
        this.ring.geometry = new LineSegmentsGeometry().setPositions(lines)
        this.ring.visible = true
      }
    }
    this.requestRender()
  }

  /** The planes of the mirrors that are on, drawn through the model; null or none takes them away. */
  setMirror(mirror: Mirror | null | undefined): void {
    const info = this.source, key = info && mirror ? `${mirror.join()}:${info.bboxMin.join()}:${info.bboxMax.join()}` : ''
    if (key === this.mirrored) return
    this.mirrored = key
    for (const plane of [...this.planes.children]) {
      this.planes.remove(plane)
      const drawn = plane as Mesh<BufferGeometry, MeshBasicMaterial>
      drawn.geometry.dispose()
      drawn.material.dispose()
    }
    if (info && mirror) {
      for (let axis = 0; axis < 3; axis++) {
        const place = mirror[axis]
        if (typeof place !== 'number' || !Number.isFinite(place)) continue
        // A sheet across the axis, a little wider than the model's box: its four corners, in order around it.
        const u = (axis + 1) % 3, v = (axis + 2) % 3, corners: number[] = []
        for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const corner = [0, 0, 0]
          corner[axis] = place
          for (const [k, side] of [[u, su], [v, sv]]) {
            const middle = (info.bboxMin[k] + info.bboxMax[k]) / 2, half = (info.bboxMax[k] - info.bboxMin[k]) / 2
            corner[k] = middle + side * Math.max(half * PLANE_ROOM, info.diagonal * 0.02)
          }
          corners.push(...corner)
        }
        const sheet = new BufferGeometry()
        sheet.setAttribute('position', new BufferAttribute(new Float32Array(corners), 3))
        sheet.setIndex([0, 1, 2, 0, 2, 3])
        this.planes.add(
          new Mesh(sheet, new MeshBasicMaterial({
            color: PLANE_COLOURS[axis], transparent: true, opacity: 0.07, side: DoubleSide, depthWrite: false,
          })),
          new LineLoop(sheet.clone(), new LineBasicMaterial({ color: PLANE_COLOURS[axis], transparent: true, opacity: 0.55 })),
        )
      }
    }
    this.requestRender()
  }

  // ---- Seams ---------------------------------------------------------------------------------------------------

  /** The seams and flows, and the handles of the loop that is being changed. */
  setLines(lines: readonly LineShown[], handles: readonly Vec3[]): void {
    this.seams.set(lines, handles)
    this.requestRender()
  }
  /** What of them is drawn: for tests. */
  lineCounts(): { lines: number; handles: number } {
    return this.seams.object.visible ? this.seams.counts() : { lines: 0, handles: 0 }
  }
  /** The places of a loop around the model; null where it is not cut. */
  shapeOf(ring: Ring): RingShape | null {
    return this.bvh && ringShape(this.bvh, ring)
  }
  /** The place of the model nearest to a point. */
  nearest(point: Vec3): Vec3 {
    const hit = this.bvh?.closestPointToPoint(new Vector3(...point))
    return hit ? [hit.point.x, hit.point.y, hit.point.z] : point
  }
  /** The way to the right of the view, a unit vector. */
  right(): Vec3 {
    this.camera.updateMatrixWorld()
    const v = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0)
    return [v.x, v.y, v.z]
  }
  /** Whether the model has nothing in front of a place on it. */
  seen(point: Vec3): boolean {
    if (!this.bvh) return false
    const eye = this.camera.getWorldPosition(new Vector3()), way = new Vector3(...point).sub(eye), far = way.length()
    const hit = this.bvh.raycastFirst(new Ray(eye, way.normalize()), DoubleSide)
    return !hit || hit.distance > far - this.percent(0.6)
  }

  // ---- Point edit ----------------------------------------------------------------------------------------------

  /** The point edit is on: what it marks is drawn, and the cubes are drawn whatever the view says, for they are
   *  what it selects. */
  setPointMode(on: boolean): void {
    if (on === this.pointMode) return
    this.pointMode = on
    this.show()
  }

  /** The points that have a value of `kind` set on them, each where its square is. */
  setPointMarks(kind: PaintKind, marks: readonly Mark[]): void {
    this.marks.setMarks(kind, marks)
    this.requestRender()
  }

  /** Outlines around the square under the pointer, the selected square and its mirror images. */
  setPointRings(hover: Ringed | null, selected: Ringed | null, mirrored: readonly Ringed[] = []): void {
    this.marks.setRings(hover, selected, mirrored)
    this.requestRender()
  }

  /** What the point edit has drawn: for tests. No dot is drawn on the vertices of the model: `dots` is 0. */
  pointCounts(): { dots: number; marks: number; rings: number; outlines: number; crosses: boolean; planes: number;
                   cubes: boolean } {
    return { dots: 0, ...this.marks.counts(), planes: this.planes.children.length / 2, cubes: this.cubes.object.visible }
  }

  /** The edges of the triangles of the model: made when they are first shown. */
  private makeModelEdges(): void {
    const mesh = this.sourceMesh
    if (!mesh || this.edgesMade) return
    this.edgesMade = true
    this.modelEdges.geometry.dispose()
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3))
    geometry.setIndex(new BufferAttribute(quadEdges(mesh.indices, 3), 1))
    this.modelEdges.geometry = geometry
  }

  /** Gives the model the geometry that its shading needs: made anew only when the shading changes. */
  private shadeModel(): void {
    const mesh = this.sourceMesh, smooth = this.view.sourceSmooth
    if (!mesh || smooth === this.modelSmooth) return
    this.modelSmooth = smooth
    const geometry = new BufferGeometry()
    if (smooth) {
      const { positions, normals } = smoothTriangles(mesh.positions, mesh.indices)
      geometry.setAttribute('position', new BufferAttribute(positions, 3))
      geometry.setAttribute('normal', new BufferAttribute(normals, 3))
    } else {
      geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3))
      geometry.setIndex(new BufferAttribute(mesh.indices, 1))
    }
    this.model.geometry.dispose()
    this.model.geometry = geometry
    this.model.material.flatShading = !smooth
    this.model.material.needsUpdate = true
  }

  setView(view: ViewSettings): void {
    // A mesh that is switched off as a whole has none of its parts.
    const { original, fluid } = view
    this.view = {
      ...view, source: original && view.source, sourceEdges: original && view.sourceEdges,
      quads: fluid && view.quads, edges: fluid && view.edges, cloud: fluid && view.cloud, kept: fluid && view.kept,
    }
    this.quads.setSmooth(view.smooth)
    this.kept.setSmooth(view.smooth)
    const scale = this.scaleOfCubes()
    if (scale !== this.cubeScale) this.cubes.set(this.result, this.cubeScale = scale)
    this.show()
  }

  /** A cube that sits on a corner of quads is small; without quads to be seen it has its whole side. */
  private scaleOfCubes(): number {
    return this.hasQuads && (this.view.quads || this.view.edges) ? ON_QUADS : 1
  }

  /** Shows and hides the layers. `changed` is false when what is drawn on the model is as it was: only the paint
   *  has other colours. */
  private show(changed = true): void {
    const { view } = this
    const mesh = view.quads || view.edges, quads = this.hasQuads && mesh
    // Once there are quads the cubes make way for them, unless they are to stay. The point edit needs them.
    const cloud = view.cloud && (view.cubesWhenDone || !this.hasQuads)
    const cubes = this.result !== null && (cloud || this.pointMode)
    // Not under the quads of the result that took its place.
    const kept = this.hasKept && !this.hasQuads && mesh && view.kept
    const paint = this.hasPaint && view.paint
    this.model.visible = this.source !== null && view.source
    if (this.model.visible) this.shadeModel()
    this.modelEdges.visible = this.source !== null && view.sourceEdges
    if (this.modelEdges.visible) this.makeModelEdges()
    this.modelEdges.material.color.set(view.source ? MODEL_EDGE.on : MODEL_EDGE.bare)
    this.cubes.object.visible = cubes
    this.quads.object.visible = quads
    this.kept.object.visible = kept
    const bare = !view.quads && !view.source
    this.quads.show(view.quads, view.edges, bare)
    this.kept.show(view.quads, view.edges)
    this.planes.visible = view.mirror
    this.seams.object.visible = view.seams
    this.paint.object.visible = paint
    this.marks.object.visible = this.pointMode || view.paint       // with a brush in the hand they are paint
    this.marks.setCubeScale(this.cubeScale)
    this.resultNearer.value = quads ? QUADS_NEARER * this.meanSide : 0
    // The marks of the point edit lie over the paint, which lies over the cubes and the quads.
    const diagonal = this.source?.diagonal ?? 0
    const tops = cubes && this.result ? (cubeSides(this.result.sizes).largest * this.cubeScale * PAINT_OVER) / 2 : 0
    const over = 1.2 * (2 * Math.max(quads ? this.resultNearer.value : 0, kept ? this.keptNearer.value : 0) + tops)
    this.marksNearer.value = Math.min(MARKS_NEARER.most * diagonal, Math.max(MARKS_NEARER.least * diagonal, over))
    // The paint lies over what is drawn on the model: over the tops of the cubes, or just over the quads. It is laid
    // there when it is seen.
    if (changed) this.paintLaid = false
    if (paint && !this.paintLaid) {
      const nearer = Math.max(quads ? this.resultNearer.value : 0, kept ? this.keptNearer.value : 0)
      this.paint.raise(nearer, cubes ? this.result : null, this.cubeScale)
      this.paintLaid = true
    }
    this.requestRender()
  }

  // ---- Pointer -------------------------------------------------------------------------------------------------

  /** The surface of the model under a pointer position (clientX, clientY). Works on a hidden model too. */
  pick(clientX: number, clientY: number): SurfaceHit | null {
    if (!this.bvh) return null
    this.aim(clientX, clientY)
    const hit = this.bvh.raycastFirst(this.raycaster.ray, DoubleSide)
    if (!hit?.face) return null
    const { point, face: { normal } } = hit
    return { point: [point.x, point.y, point.z], normal: [normal.x, normal.y, normal.z], distance: hit.distance }
  }

  /** The line of sight through a pointer position. `direction` is a unit vector. */
  rayAt(clientX: number, clientY: number): { origin: Vec3; direction: Vec3 } {
    this.aim(clientX, clientY)
    const { origin: o, direction: d } = this.raycaster.ray
    return { origin: [o.x, o.y, o.z], direction: [d.x, d.y, d.z] }
  }

  /** Where a point of the model is on the screen, in pixels from the top left of the viewport. */
  project(point: Vec3): { x: number; y: number } {
    this.camera.updateMatrixWorld()
    const v = new Vector3(...point).project(this.camera)
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight }
  }

  /** Percent of the diagonal of the model in model units. */
  percent(value: number): number {
    return (value / 100) * (this.source?.diagonal ?? 0)
  }

  private aim(clientX: number, clientY: number): void {
    const box = this.canvas.getBoundingClientRect()
    this.camera.updateMatrixWorld()
    this.raycaster.setFromCamera(new Vector2(
      ((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2,
    ), this.camera)
  }

  /** With false the left button belongs to a tool, and the right one orbits in its place. */
  setLeftButtonOrbits(orbits: boolean): void {
    this.controls.mouseButtons = {
      LEFT: orbits ? MOUSE.ROTATE : null, MIDDLE: MOUSE.PAN, RIGHT: orbits ? MOUSE.PAN : MOUSE.ROTATE,
    }
  }

  // ---- Drawing -------------------------------------------------------------------------------------------------

  requestRender(): void {
    if (this.frameRequest) return
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = 0
      this.render()
    })
  }

  /** The colour at a page pixel (clientX, clientY), as [r, g, b] 0 to 255: draws the frame and reads it. Black
   *  outside the canvas. */
  pixel(clientX: number, clientY: number): [number, number, number] {
    const box = this.canvas.getBoundingClientRect(), gl = this.renderer.getContext(), out = new Uint8Array(4)
    const x = Math.floor(((clientX - box.left) / box.width) * this.canvas.width)
    const y = this.canvas.height - 1 - Math.floor(((clientY - box.top) / box.height) * this.canvas.height)
    this.render()                                  // the drawing does not outlast the frame it was made in
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out)
    return [out[0], out[1], out[2]]
  }

  private render(): void {
    if (this.source) {
      // Near and far follow the camera, so that the depth buffer keeps its precision at every zoom.
      const distance = this.camera.position.distanceTo(new Vector3(...centreOf(this.source)))
      const { diagonal } = this.source
      this.camera.near = Math.max(distance - diagonal * 1.5, diagonal * 0.002)
      this.camera.far = distance + diagonal * 1.5
      this.camera.updateProjectionMatrix()
    }
    this.marks.setScale(this.canvas.height / (2 * Math.tan((this.camera.fov * Math.PI) / 360)))
    this.renderer.render(this.scene, this.camera)
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth), height = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(width, height)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest)
    this.frameRequest = 0
    this.render()                                  // at once: resizing has emptied the canvas
  }

  dispose(): void {
    cancelAnimationFrame(this.frameRequest)
    this.observer.disconnect()
    this.controls.dispose()
    this.model.geometry.dispose()
    this.model.material.dispose()
    this.modelEdges.geometry.dispose()
    this.modelEdges.material.dispose()
    this.kept.dispose()
    this.quads.dispose()
    this.cubes.dispose()
    this.paint.dispose()
    this.marks.dispose()
    this.seams.dispose()
    this.setMirror(null)
    this.ring.geometry.dispose()
    this.ring.material.dispose()
    this.renderer.dispose()
    this.canvas.remove()
  }
}
