// Reads a dropped or picked model file in the page: OBJ, STL, PLY, GLB, GLTF and FBX.
import { BufferAttribute, Color, ColorManagement, Group, LoadingManager, Mesh, SRGBColorSpace } from 'three'
import type { BufferGeometry, Object3D } from 'three'
import type { SourceInput } from '../../engine/types'
import { takePictures } from './fbxPictures'
import { mergeMeshes } from './mergeMeshes'
import { addPictures, isPicture, missingPicture, pictureNamed, readPaint, type PaintPlan } from './paint'

export const MODEL_EXTENSIONS = ['obj', 'stl', 'ply', 'glb', 'gltf', 'fbx'] as const
type Extension = (typeof MODEL_EXTENSIONS)[number]

/** A model, and what it is painted with. */
export interface LoadedModel extends SourceInput { paint?: PaintPlan }

/** ms to wait for the pictures of a model. */
const PATIENCE = 30_000

function extensionOf(name: string): Extension | null {
  const extension = name.toLowerCase().split('.').pop() ?? ''
  return MODEL_EXTENSIONS.find(known => known === extension) ?? null
}

/** The first model among `files`; the others can be parts of it, such as the .bin of a .gltf, the .mtl of an .obj, or
 *  its pictures. Throws an Error with a message for the user. */
export async function loadModelFiles(files: readonly File[]): Promise<LoadedModel> {
  const file = files.find(f => extensionOf(f.name))
  const extension = file && extensionOf(file.name)
  if (!file || !extension) {
    const what = files.length > 0 ? `"${files[0].name}" is not a model file this app can read.` : 'There is no file here.'
    throw new Error(`${what} It reads OBJ, STL, PLY, GLB, GLTF and FBX.`)
  }

  const urls: string[] = []
  const missing: string[] = [], lost: string[] = [], used = new Set<File>()
  let packed: File[] = []
  const manager = new LoadingManager()
  // The pictures go on loading after the model is there.
  let loading = false, loaded = (): void => undefined
  const pictures = (): Promise<void> => new Promise(resolve => {
    if (!loading) { resolve(); return }
    loaded = resolve
    setTimeout(resolve, PATIENCE)
  })
  manager.onStart = () => { loading = true }
  manager.onLoad = () => { loading = false; loaded() }
  manager.setURLModifier(url => {
    if (/^(data|blob):/.test(url)) return url
    const name = plainly(url).split(/[\\/]/).pop() ?? ''
    const part = files.find(f => f.name === name) ?? pictureNamed(files, name) ?? pictureNamed(packed, name)
    if (part) {
      used.add(part)
      const partUrl = URL.createObjectURL(part)
      urls.push(partUrl)
      return partUrl
    }
    // Nothing is fetched from elsewhere.
    if (/\.(bin|glb|buffer)$/i.test(name)) { missing.push(name); return 'data:application/octet-stream;base64,' }
    if (!lost.includes(name)) lost.push(name)
    return missingPicture(lost.indexOf(name))
  })

  try {
    const data = await file.arrayBuffer()
    if (extension === 'fbx') packed = takePictures(data)
    const root = await parse(extension, data, manager, [...files, ...packed]), mesh = mergeMeshes(root)
    if (!mesh) throw new NoMesh(`"${file.name}" holds no mesh: there is not a single triangle in it.`)
    const { positions, indices, skin, materials } = mesh
    await pictures()
    const paint = readPaint(materials, lost, extension === 'fbx'), rest = files.filter(f => isPicture(f) && !used.has(f))
    if (rest.length > 0 && skin.uvs) {
      const { plan } = await addPictures(paint, rest, false)
      return { name: file.name, positions, indices, skin, paint: { ...plan, fresh: [...paint.fresh, ...plan.fresh] } }
    }
    return { name: file.name, positions, indices, skin, paint }
  } catch (error) {
    if (error instanceof NoMesh) throw error
    if (missing.length > 0) {
      throw new Error(`"${file.name}" needs the file "${missing[0]}". Drop both together.`)
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`"${file.name}" could not be read: ${reason}`)
  } finally {
    for (const url of urls) URL.revokeObjectURL(url)
  }
}

class NoMesh extends Error {}

/** A name as it is on the disk. In some files a % is only a %. */
function plainly(url: string): string {
  try { return decodeURIComponent(url) } catch { return url }
}

/** The loaders are fetched when they are first needed. */
async function parse(extension: Extension, data: ArrayBuffer, manager: LoadingManager, files: readonly File[]): Promise<Object3D> {
  if (files.some(f => /\.tga$/i.test(f.name))) {
    const { TGALoader } = await import('three/examples/jsm/loaders/TGALoader.js')
    manager.addHandler(/\.tga$/i, new TGALoader(manager))
  }
  switch (extension) {
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js')
      const text = new TextDecoder().decode(data), loader = new OBJLoader(manager), library = files.find(f => /\.mtl$/i.test(f.name))
      if (library) {
        const { MTLLoader } = await import('three/examples/jsm/loaders/MTLLoader.js')
        const materials = new MTLLoader(manager).parse(await library.text(), '')
        materials.preload()
        loader.setMaterials(materials)
      }
      const root = loader.parse(text)
      // Without normals in the file the loader makes flat ones: the engine makes better ones.
      if (!/^vn\s/m.test(text)) root.traverse(object => { if (object instanceof Mesh) (object.geometry as BufferGeometry).deleteAttribute('normal') })
      return root
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js')
      const geometry: BufferGeometry = new STLLoader(manager).parse(data)
      geometry.deleteAttribute('normal')                   // an STL has one per facet only
      return new Mesh(geometry)
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js')
      // The loader makes the colours linear and then rounds them to 8 bits again, which turns dark ones black. So it gets
      // to leave them as they are, and they are made linear here.
      const managed = ColorManagement.enabled
      let geometry: BufferGeometry
      ColorManagement.enabled = false
      try { geometry = new PLYLoader(manager).parse(data) } finally { ColorManagement.enabled = managed }
      const painted = geometry.getAttribute('color')
      if (painted) {
        const linear = new Float32Array(painted.count * 3), c = new Color()
        for (let i = 0; i < painted.count; i++) c.setRGB(painted.getX(i), painted.getY(i), painted.getZ(i), SRGBColorSpace).toArray(linear, i * 3)
        geometry.setAttribute('color', new BufferAttribute(linear, 3))
      }
      return geometry.getIndex() ? new Mesh(geometry) : new Group()      // without faces it is a cloud of points
    }
    case 'glb':
    case 'gltf': {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/libs/meshopt_decoder.module.js'),
      ])
      const loader = new GLTFLoader(manager)
      loader.setMeshoptDecoder(MeshoptDecoder)
      return (await loader.parseAsync(data, '')).scene
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
      return new FBXLoader(manager).parse(data, '')
    }
  }
}
