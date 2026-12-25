// The three.js viewport: the model, the fluid on it, and the mesh that is rebuilt from the fluid. It draws what it is
// handed, and knows nothing of the store.
import {
  BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, HemisphereLight, LineBasicMaterial, LineSegments,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, MOUSE, PerspectiveCamera, PlaneGeometry, Raycaster, Scene, Vector2, Vector3, Vector4, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Baked } from '../../engine/bake/types'
import type { Mirror, Snapshot, SourceInfo, SourceInput, Vec3 } from '../../engine/types'
import type { FaceLoop } from '../face/outlines'
import { DEFAULT_VIEW } from '../store'
import type { Look, ViewSettings } from '../store'
import type { Pane } from './layout'
import { BakedLayer } from './baked'
import { coatGeometry, coatMaterials, disposeCoat } from './painted'
import type { Coat } from './painted'
import { BrushRing } from './brushRing'
import { pickSphere, type Pick } from './picking'
import { Quads, quadEdges } from './quads'
import { smoothTriangles } from './smooth'
import { LoopLayer } from './loops'
import { changeShader, dimmedBeyond, nearer } from './shaders'
import { Spheres, meanSide } from './spheres'

const BACKGROUND = 0x1a1d23
const FOV = 35                   // degrees, top to bottom
const QUAD_COLOURS = { face: 0xb8bbbf, edge: 0x14181f }

/** Quads follow a curved model only roughly, so they are drawn this much nearer to the eye than they are, as a part
 *  of their mean side: in front of the model, also where they cut under it. */
const QUADS_NEARER = 0.25
/** And the model is drawn this much further away while the faces of the quads are shown, as a part of their side: a
 *  crease that a quad goes straight across would come through it as a bare patch. */
const MODEL_FURTHER = 0.75
/** The squares of the fluid lie on the model: they are drawn this much nearer to the eye, as a part of their side. */
const FLUID_NEARER = 0.12
/** The loops of a face lie this much nearer to the eye, as a part of the size of the model: they go straight from point to
 *  point, and the surface between those is round. */
const LOOPS_NEARER = 0.012
/** A plane that nothing lies beyond. */
const NOWHERE = [0, 0, 0, -1] as const
/** The line of the brush ring, in pixels of the window. */
const RING_WIDTH = 2.5

const centreOf = (info: SourceInfo): Vec3 => [
  (info.bboxMin[0] + info.bboxMax[0]) / 2, (info.bboxMin[1] + info.bboxMax[1]) / 2,
  (info.bboxMin[2] + info.bboxMax[2]) / 2,
]

/** The edges of the original mesh are blue, to be told from those of the quads: on its faces, and with none. */
const MODEL_EDGE = { on: 0x2c5fa3, bare: 0x5f93d6 }

/** A pane: a view of what there is, in a part of the canvas, with the element over it that the pointer turns it by. All of
 *  them look at the model from the same place. */
interface PaneState extends Pane { pad: HTMLDivElement; controls: OrbitControls }

export class Viewport {
  readonly scene = new Scene()
  readonly camera = new PerspectiveCamera(FOV, 1, 0.01, 100)
  readonly canvas: HTMLCanvasElement

  private readonly renderer: WebGLRenderer
  private readonly panes = new Map<string, PaneState>()
  private active: PaneState | null = null                    // where the pointer was last
  private readonly target = new Vector3()                    // what the camera looks at and turns around
  private orbiting = true
  private readonly model: Mesh<BufferGeometry, MeshStandardMaterial | MeshStandardMaterial[]>
  private readonly plain: MeshStandardMaterial               // of the model without its textures
  private coat: Coat | null = null                           // the textures and colours of the model
  private coated: MeshStandardMaterial[] = []
  private readonly meshNearer = { value: 0 }
  private readonly modelNearer = { value: 0 }
  private readonly fluidNearer = { value: 0 }
  private readonly quads = new Quads(QUAD_COLOURS, this.meshNearer)
  private readonly baked: BakedLayer
  private readonly spheres = new Spheres(this.fluidNearer, FOV)
  private readonly ring = new BrushRing()
  private readonly loopsNearer = { value: 0 }
  readonly loops = new LoopLayer(this.loopsNearer)
  private adjusting = false        // the points of the loops can be taken
  private readonly dimPlane = { value: new Vector4(...NOWHERE) }
  /** The plane of the symmetry, while it is chosen. */
  private readonly middle = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color: 0xf0913a, transparent: true, opacity: 0.2, side: DoubleSide, depthWrite: false }))
  private readonly raycaster = new Raycaster()
  private readonly observer: ResizeObserver
  private sourceMesh: SourceInput | null = null
  private readonly modelEdges = new LineSegments(new BufferGeometry(), new LineBasicMaterial())
  private edgesMade = false        // of the model that is loaded
  private modelShown = ''          // how the model has been made to be drawn: smooth or flat, with textures or without
  private source: SourceInfo | null = null
  private radius = 0               // of the model around the centre of its box
  private fluid: Snapshot | null = null
  private fluidSide = 0            // the mean side of its squares
  private meshSide = 0             // the mean side that the mesh was rebuilt from
  private hasQuads = false
  private asked = false            // the plane of the symmetry is chosen
  private ringed = false           // the ring of the brush is on the fluid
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

    this.plain = changeShader(new MeshStandardMaterial({
      color: 0x8d949f, roughness: 0.8, metalness: 0, flatShading: true, side: DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
    }), nearer(this.modelNearer), dimmedBeyond(this.dimPlane))
    this.model = new Mesh(new BufferGeometry(), this.plain)
    this.model.visible = false
    this.modelEdges.visible = this.modelEdges.frustumCulled = false
    this.baked = new BakedLayer(this.meshNearer, Math.min(8, this.renderer.capabilities.getMaxAnisotropy()))
    this.quads.object.renderOrder = this.baked.object.renderOrder = 1
    this.spheres.object.renderOrder = 2
    this.scene.add(this.model, this.modelEdges, this.quads.object, this.baked.object, this.spheres.object, this.ring.object, this.loops.object, this.middle)
    this.middle.visible = false
    this.middle.renderOrder = 5

    // The camera is that of the pane under the pointer before the controls of it are asked: they reckon with its shape.
    for (const type of ['pointermove', 'pointerdown', 'wheel'] as const) {
      host.addEventListener(type, event => { this.activate(event.clientX, event.clientY) }, { capture: true, passive: true })
    }
    this.setPanes([{ view: 'base', x: 0, y: 0, w: 1, h: 1 }])

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    this.resize()
  }

  /** Which views are shown, and where. */
  setPanes(panes: readonly Pane[]): void {
    const before = this.panes.size > 0 ? this.fit() : 0
    for (const [view, { pad, controls }] of this.panes) {
      if (panes.some(p => p.view === view)) continue
      controls.dispose(); pad.remove()
      this.panes.delete(view)
      if (this.active?.view === view) this.active = null
    }
    for (const pane of panes) {
      let state = this.panes.get(pane.view)
      if (!state) {
        const pad = document.createElement('div')
        pad.style.position = 'absolute'
        this.host.appendChild(pad)
        const controls = new OrbitControls(this.camera, pad)
        controls.target = this.target
        controls.zoomToCursor = true
        controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN }
        controls.enabled = this.orbiting
        controls.addEventListener('change', () => this.requestRender())
        this.panes.set(pane.view, state = { ...pane, pad, controls })
      }
      Object.assign(state, pane)
      Object.assign(state.pad.style, { left: `${pane.x * 100}%`, top: `${pane.y * 100}%`, width: `${pane.w * 100}%`, height: `${pane.h * 100}%` })
    }
    // As much of the model is seen as before.
    if (before > 0 && this.source) this.camera.position.sub(this.target).multiplyScalar(this.fit() / before).add(this.target)
    this.setLimits()
    this.requestRender()
  }

  private setLimits(): void {
    for (const { controls } of this.panes.values()) {
      if (this.source) { controls.minDistance = this.source.diagonal * 0.01; controls.maxDistance = this.source.diagonal * 20 }
      controls.update()
    }
  }

  /** How far away the camera has to be for all of the model to be seen in every pane, in radii of the model. */
  private fit(): number {
    const vertical = (this.camera.fov * Math.PI) / 360, width = Math.max(1, this.host.clientWidth), height = Math.max(1, this.host.clientHeight)
    let far = 0
    for (const { w, h } of this.panes.values()) far = Math.max(far, 1.12 / Math.sin(Math.min(vertical, Math.atan((Math.tan(vertical) * w * width) / (h * height)))))
    return far
  }

  private activate(clientX: number, clientY: number): { pane: PaneState; x: number; y: number; w: number; h: number } | null {
    const box = this.canvas.getBoundingClientRect()
    if (!(box.width > 0 && box.height > 0)) return null
    const px = (clientX - box.left) / box.width, py = (clientY - box.top) / box.height
    for (const pane of this.panes.values()) {
      if (px < pane.x || py < pane.y || px >= pane.x + pane.w || py >= pane.y + pane.h) continue
      this.active = pane
      this.camera.aspect = (pane.w * box.width) / (pane.h * box.height)
      this.camera.updateProjectionMatrix()
      return { pane, x: (px - pane.x) / pane.w, y: (py - pane.y) / pane.h, w: pane.w * box.width, h: pane.h * box.height }
    }
    return null
  }

  /** `mesh` is kept and drawn from as it is. Frames the camera on the model, unless it is the one before made another. */
  setSource(mesh: SourceInput | null, info: SourceInfo | null, coat: Coat | null): void {
    const same = mesh !== null && info !== null && this.sourceMesh !== null && this.source?.symmetry === info.symmetry && info.symmetry !== undefined
    this.coat = coat
    this.source = info
    this.sourceMesh = mesh && info ? mesh : null
    this.edgesMade = false
    this.modelShown = ''
    if (mesh && info) {
      const [x, y, z] = centreOf(info), p = mesh.positions
      let most = 0
      for (let i = 0; i < p.length; i += 3) most = Math.max(most, (p[i] - x) ** 2 + (p[i + 1] - y) ** 2 + (p[i + 2] - z) ** 2)
      this.radius = Math.sqrt(most)
      this.loopsNearer.value = LOOPS_NEARER * info.diagonal
    }
    if (mesh && info && !same) {
      this.camera.position.set(0.55, 0.4, 1)
      this.target.set(0, 0, 0)
      this.frame()
    }
    this.requestRender()
  }

  /** Shows where the model would be made symmetrical, and darkens the side that would go; null ends that. */
  setMiddle(plane: Mirror | null): void {
    this.asked = plane !== null && this.source !== null
    this.dimPlane.value.set(...NOWHERE)
    if (plane && this.source) {
      const { axis, at, side } = plane, size = this.source.diagonal * 0.95, normal: Vec3 = [0, 0, 0]
      normal[axis] = side
      this.dimPlane.value.set(...normal, side * at)
      this.middle.position.set(...centreOf(this.source)).setComponent(axis, at)
      this.middle.rotation.set(axis === 1 ? Math.PI / 2 : 0, axis === 0 ? Math.PI / 2 : 0, 0)
      this.middle.scale.set(size, size, 1)
    }
    this.requestRender()
  }

  /** The loops of the face, and whether their points can be taken. */
  setLoops(loops: readonly FaceLoop[], adjusting: boolean): void {
    this.loops.set(loops)
    this.adjusting = adjusting
    this.requestRender()
  }

  /** The place on the model under a place of the window. */
  pickModel(clientX: number, clientY: number): Vec3 | null {
    if (this.aimAt(clientX, clientY) !== 'base' || !this.source) return null
    const hit = this.raycaster.intersectObject(this.model, false)[0]
    return hit ? hit.point.toArray() as Vec3 : null
  }

  /** What the model that is loaded is painted with, when that has changed. */
  setCoat(coat: Coat | null): void {
    if (coat === this.coat) return
    this.coat = coat
    this.modelShown = ''
    this.requestRender()
  }

  /** Moves the camera so that the whole model is seen, from the direction it looks from now. */
  frame(): void {
    if (!this.source) return
    const centre = new Vector3(...centreOf(this.source))
    const direction = this.camera.position.clone().sub(this.target).normalize()
    this.target.copy(centre)
    this.camera.position.copy(centre).addScaledVector(direction, this.radius * this.fit())
    this.setLimits()
    this.requestRender()
  }

  /** The fluid: every row a sphere with its square and its anchors. `spheres` is kept and drawn from as it is. */
  setFluid(spheres: Snapshot | null): void {
    this.fluid = spheres && spheres.sizes.length > 0 ? spheres : null
    this.fluidSide = this.fluid ? meanSide(this.fluid.sizes) : 0
    this.spheres.set(this.fluid)
    this.requestRender()
  }

  /** The mesh that was rebuilt from the fluid; null removes it. */
  setMesh(mesh: Snapshot | null): void {
    this.hasQuads = this.quads.set(mesh)
    this.meshSide = mesh ? meanSide(mesh.sizes) : 0
    this.requestRender()
  }

  /** What was baked onto the mesh; null when there is nothing for the mesh that is shown. */
  setBaked(baked: Baked | null): void {
    this.baked.set(baked)
    this.requestRender()
  }

  setLook(look: Look): void {
    this.baked.setLook(look)
    this.requestRender()
  }

  /** Looks at the model, or at a place of it, from a side. `nearer`: how many times closer than for all of it. */
  lookFrom(from: Vec3, nearer = 1, at?: Vec3): void {
    this.camera.position.copy(this.target).add(new Vector3(...from))
    this.frame()
    const way = this.camera.position.clone().sub(this.target).divideScalar(nearer)
    if (at) this.target.set(...at)
    this.camera.position.copy(this.target).add(way)
    this.setLimits()
    this.requestRender()
  }

  /** The sphere of the fluid under a place of the window, if the fluid is shown and one is there. */
  pick(clientX: number, clientY: number): Pick | null {
    if (!this.fluid || this.aimAt(clientX, clientY) !== 'fluid') return null
    const { origin, direction } = this.raycaster.ray
    return pickSphere(this.fluid, origin.x, origin.y, origin.z, direction.x, direction.y, direction.z)
  }

  /** Points the raycaster through a place of the window, and says which view is there. */
  private aimAt(clientX: number, clientY: number): string | null {
    const at = this.activate(clientX, clientY)
    if (!at) return null
    this.camera.updateMatrixWorld()
    this.raycaster.setFromCamera(new Vector2(at.x * 2 - 1, 1 - at.y * 2), this.camera)
    return at.pane.view
  }

  /** Model units per pixel of the window, at the depth of a point. */
  pixelSize(point: Vec3): number {
    const forward = this.camera.getWorldDirection(new Vector3())
    const depth = new Vector3(point[0], point[1], point[2]).sub(this.camera.position).dot(forward)
    return (2 * Math.max(depth, 0) * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.canvas.clientHeight * (this.active?.h ?? 1))
  }

  /** How far a move of the pointer by (dx, dy) pixels goes at the depth of `point`, in the plane of the screen. */
  shift(dx: number, dy: number, point: Vec3): Vec3 {
    const size = this.pixelSize(point), e = this.camera.matrixWorld.elements
    // The camera's right and up: the first two columns of its matrix.
    return [(dx * e[0] - dy * e[4]) * size, (dx * e[1] - dy * e[5]) * size, (dx * e[2] - dy * e[6]) * size]
  }

  /** The ring of the brush, on the fluid; null takes it away. */
  setRing(point: Vec3 | null, normal: Vec3 = [0, 0, 1], radius = 0, relaxing = false): void {
    const shown = this.ringed
    this.ringed = point !== null && radius > 0
    if (point) this.ring.set(point, normal, radius, RING_WIDTH * this.pixelSize(point), relaxing)
    if (shown || this.ringed) this.requestRender()
  }

  /** Whether the pointer moves the camera: off for as long as a brush stroke lasts. */
  set orbit(on: boolean) {
    this.orbiting = on
    for (const { controls } of this.panes.values()) controls.enabled = on
  }

  /** What is drawn: for tests. */
  counts(): { spheres: number; squares: number; anchors: number; links: number; quads: boolean; model: boolean } {
    const out = { spheres: 0, squares: 0, anchors: 0, links: 0, quads: false, model: false }
    for (const { view } of this.panes.values()) {
      this.arrange(view)
      if (this.spheres.object.visible) Object.assign(out, this.spheres.counts())
      out.quads ||= this.quads.object.visible
      out.model ||= this.model.visible
    }
    return out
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

  /** Gives the model the geometry and the materials that its look needs: made anew only when that changes. */
  private shadeModel(): void {
    const mesh = this.sourceMesh, smooth = this.view.sourceSmooth, coat = this.view.sourcePaint ? this.coat : null
    const shown = `${smooth ? 'smooth' : 'flat'}, ${coat ? 'textures' : 'plain'}`
    if (!mesh || shown === this.modelShown) return
    this.modelShown = shown
    disposeCoat(this.coated)
    this.coated = coat ? coatMaterials(coat, this.modelNearer, Math.min(8, this.renderer.capabilities.getMaxAnisotropy()), !smooth, dimmedBeyond(this.dimPlane)) : []
    this.model.material = coat ? this.coated : this.plain
    if (coat) {
      this.model.geometry.dispose()
      this.model.geometry = coatGeometry(mesh, coat, smooth)
      return
    }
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
    this.plain.flatShading = !smooth
    this.plain.needsUpdate = true
  }

  setView(view: ViewSettings): void {
    this.view = { ...view }
    this.quads.setSmooth(view.smooth)
    this.requestRender()
  }

  /** Shows what belongs to a view, and hides the rest. */
  private arrange(name: string): void {
    const { view } = this, base = name === 'base', fluid = name === 'fluid', loaded = this.source !== null
    const mesh = this.hasQuads && (name === 'mesh' || (name === 'baked' && this.baked.any)), baked = mesh && name === 'baked' && this.baked.shows
    const behind = mesh && name === 'mesh' && view.meshBase
    this.model.visible = loaded && ((base && (view.source || this.adjusting)) || (fluid && view.fluidBase) || behind)
    if (this.model.visible) this.shadeModel()
    this.modelEdges.visible = loaded && base && view.sourceEdges
    if (this.modelEdges.visible) this.makeModelEdges()
    this.modelEdges.material.color.set(view.source ? MODEL_EDGE.on : MODEL_EDGE.bare)
    this.middle.visible = base && this.asked
    this.loops.object.visible = this.loops.some && loaded && ((base && (view.loops || this.adjusting)) || (fluid && view.loops))
    this.loops.setHandles(base && this.adjusting, this.renderer.getPixelRatio())
    const faces = mesh && (name === 'baked' ? !baked : view.quads), edges = mesh && (name === 'baked' ? view.bakedEdges : view.edges)
    this.quads.object.visible = faces || edges
    this.quads.show(faces, edges, !faces && !behind && !baked)
    this.baked.object.visible = baked
    this.spheres.object.visible = fluid && this.fluid !== null
    this.spheres.show(view.spheres, view.squares, view.anchors, view.links)
    this.ring.object.visible = fluid && this.ringed
    this.meshNearer.value = behind ? QUADS_NEARER * this.meshSide : 0
    this.modelNearer.value = behind && view.quads ? -MODEL_FURTHER * this.meshSide : 0
    this.fluidNearer.value = FLUID_NEARER * this.fluidSide
  }

  requestRender(): void {
    if (this.frameRequest) return
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = 0
      this.render()
    })
  }

  private render(): void {
    if (this.source) {
      // Near and far follow the camera, so that the depth buffer keeps its precision at every zoom.
      const distance = this.camera.position.distanceTo(new Vector3(...centreOf(this.source)))
      const { diagonal } = this.source
      this.camera.near = Math.max(distance - diagonal * 1.5, diagonal * 0.002)
      this.camera.far = distance + diagonal * 1.5
    }
    const width = Math.max(1, this.host.clientWidth), height = Math.max(1, this.host.clientHeight), { renderer } = this
    renderer.setScissorTest(true)
    for (const { view, x, y, w, h } of this.panes.values()) {
      // From the bottom up, as WebGL counts; whole pixels, so that no line is left between two panes.
      const left = Math.round(x * width), right = Math.round((x + w) * width), top = Math.round(y * height), bottom = Math.round((y + h) * height)
      if (right <= left || bottom <= top) continue
      renderer.setViewport(left, height - bottom, right - left, bottom - top)
      renderer.setScissor(left, height - bottom, right - left, bottom - top)
      this.camera.aspect = (right - left) / (bottom - top)
      this.camera.updateProjectionMatrix()
      this.arrange(view)
      this.spheres.setPane(h)
      renderer.render(this.scene, this.camera)
    }
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth), height = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(width, height)
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest)
    this.frameRequest = 0
    this.render()                                  // at once: resizing has emptied the canvas
  }

  dispose(): void {
    cancelAnimationFrame(this.frameRequest)
    this.observer.disconnect()
    for (const { controls, pad } of this.panes.values()) { controls.dispose(); pad.remove() }
    this.model.geometry.dispose()
    this.plain.dispose()
    disposeCoat(this.coated)
    this.modelEdges.geometry.dispose()
    this.modelEdges.material.dispose()
    this.quads.dispose()
    this.baked.dispose()
    this.spheres.dispose()
    this.ring.dispose()
    this.loops.dispose()
    this.middle.geometry.dispose()
    this.middle.material.dispose()
    this.renderer.dispose()
    this.canvas.remove()
  }
}
