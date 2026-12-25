// Pictures of the model for finding a face in it, and what lies behind every pixel of them: the place on the surface.
import {
  BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, FloatType, HemisphereLight, Mesh, MeshStandardMaterial, NearestFilter, PerspectiveCamera,
  RGBAFormat, Scene, ShaderMaterial, Vector3, WebGLRenderer, WebGLRenderTarget,
} from 'three'
import type { SourceInput, Vec3 } from '../../engine/types'
import { coatGeometry, coatMaterials, disposeCoat } from '../viewport/painted'
import type { Coat } from '../viewport/painted'
import { smoothTriangles } from '../viewport/smooth'

/** Where a picture is taken from: it looks at `at` against `front`, and `width` of the model fits into it. */
export interface Look { at: Vec3; front: Vec3; up: Vec3; width: number }

/** The surface behind the pixels of a picture, from its top left. */
export class Places {
  constructor(readonly size: number, private readonly xyz: Float32Array) {}

  has(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size && this.xyz[((this.size - 1 - y) * this.size + x) * 4 + 3] > 0
  }

  at(x: number, y: number): Vec3 {
    const o = ((this.size - 1 - y) * this.size + x) * 4
    return [this.xyz[o], this.xyz[o + 1], this.xyz[o + 2]]
  }

  /** The place behind a point of the picture, or behind the nearest pixel that has one, up to `far` pixels away. */
  near(x: number, y: number, far = 14): Vec3 | null {
    const px = Math.round(x), py = Math.round(y)
    if (this.has(px, py)) return this.at(px, py)
    let best = far * far + 1, found: Vec3 | null = null
    for (let j = -far; j <= far; j++) for (let i = -far; i <= far; i++) {
      const d = i * i + j * j
      if (d < best && this.has(px + i, py + j)) { best = d; found = this.at(px + i, py + j) }
    }
    return found
  }
}

const FOV = 20, SIZE = 1024

export class Shots {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.1, 100)
  private readonly mesh: Mesh<BufferGeometry, MeshStandardMaterial | MeshStandardMaterial[] | ShaderMaterial>
  private readonly surface: MeshStandardMaterial | MeshStandardMaterial[]
  private readonly places_ = new ShaderMaterial({
    side: DoubleSide,
    vertexShader: 'varying vec3 at; void main() { at = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 at; void main() { gl_FragColor = vec4(at, 1.0); }',
  })

  constructor(mesh: SourceInput, coat: Coat | null) {
    this.renderer = new WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(1)
    this.renderer.setSize(SIZE, SIZE, false)
    this.scene.background = new Color(0x30343c)
    const key = new DirectionalLight(0xffffff, 1.9)
    key.position.set(-0.4, 0.8, 1)
    this.camera.add(key, key.target)
    this.scene.add(this.camera, new HemisphereLight(0xdfe8f5, 0x6a665e, 2.2))
    let geometry: BufferGeometry
    if (coat) {
      geometry = coatGeometry(mesh, coat, true)
      this.surface = coatMaterials(coat, { value: 0 }, 4, false)
    } else {
      const { positions, normals } = smoothTriangles(mesh.positions, mesh.indices)
      geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)).setAttribute('normal', new BufferAttribute(normals, 3))
      this.surface = new MeshStandardMaterial({ color: 0xb09a8c, roughness: 0.8, side: DoubleSide })
    }
    this.mesh = new Mesh(geometry, this.surface)
    this.mesh.frustumCulled = false
    this.scene.add(this.mesh)
  }

  private aim({ at, front, up, width }: Look): void {
    const far = width / 2 / Math.tan((FOV * Math.PI) / 360), { camera } = this
    camera.up.set(...up)
    camera.position.set(...at).addScaledVector(new Vector3(...front).normalize(), far)
    camera.lookAt(...at)
    camera.near = far * 0.2; camera.far = far * 4
    camera.updateProjectionMatrix()
  }

  picture(look: Look): Promise<ImageBitmap> {
    this.aim(look)
    this.mesh.material = this.surface
    this.renderer.setRenderTarget(null)
    this.renderer.render(this.scene, this.camera)
    return createImageBitmap(this.renderer.domElement)       // taken before the canvas is emptied again
  }

  places(look: Look): Places {
    this.aim(look)
    const target = new WebGLRenderTarget(SIZE, SIZE, { type: FloatType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter })
    const xyz = new Float32Array(SIZE * SIZE * 4), { background } = this.scene
    this.scene.background = null
    // One group after another would need a material each: all of it is drawn with the one.
    this.mesh.material = this.places_
    const { groups } = this.mesh.geometry
    this.mesh.geometry.groups = []
    this.renderer.setRenderTarget(target)
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.clear()
    this.renderer.render(this.scene, this.camera)
    this.renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, xyz)
    this.mesh.geometry.groups = groups
    this.renderer.setRenderTarget(null)
    this.scene.background = background
    target.dispose()
    return new Places(SIZE, xyz)
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    if (Array.isArray(this.surface)) disposeCoat(this.surface)
    else this.surface.dispose()
    this.places_.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }
}
