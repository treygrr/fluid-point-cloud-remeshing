// Reads a dropped or picked model file in the page: OBJ, STL, PLY, GLB, GLTF and FBX.
import { Group, LoadingManager, Mesh } from 'three'
import type { BufferGeometry, Object3D } from 'three'
import type { SourceInput } from '../../engine/types'
import { mergeMeshes } from './mergeMeshes'

export const MODEL_EXTENSIONS = ['obj', 'stl', 'ply', 'glb', 'gltf', 'fbx'] as const
type Extension = (typeof MODEL_EXTENSIONS)[number]

const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

function extensionOf(name: string): Extension | null {
  const extension = name.toLowerCase().split('.').pop() ?? ''
  return MODEL_EXTENSIONS.find(known => known === extension) ?? null
}

/** The first model among `files`; the others can be parts of it, such as the .bin of a .gltf. Throws an Error with a
 *  message for the user. */
export async function loadModelFiles(files: readonly File[]): Promise<SourceInput> {
  const file = files.find(f => extensionOf(f.name))
  const extension = file && extensionOf(file.name)
  if (!file || !extension) {
    const what = files.length > 0 ? `"${files[0].name}" is not a model file this app can read.` : 'There is no file here.'
    throw new Error(`${what} It reads OBJ, STL, PLY, GLB, GLTF and FBX.`)
  }

  const urls: string[] = []
  const missing: string[] = []
  const manager = new LoadingManager()
  manager.setURLModifier(url => {
    if (/^(data|blob):/.test(url)) return url
    const name = decodeURIComponent(url).split(/[\\/]/).pop() ?? ''
    const part = files.find(f => f.name === name)
    if (part) {
      const partUrl = URL.createObjectURL(part)
      urls.push(partUrl)
      return partUrl
    }
    // Pictures do not matter here, and nothing is fetched from elsewhere.
    if (/\.(bin|glb|buffer)$/i.test(name)) { missing.push(name); return 'data:application/octet-stream;base64,' }
    return BLANK_IMAGE
  })

  let root: Object3D
  try {
    root = await parse(extension, await file.arrayBuffer(), manager)
  } catch (error) {
    if (missing.length > 0) {
      throw new Error(`"${file.name}" needs the file "${missing[0]}". Drop both together.`)
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`"${file.name}" could not be read: ${reason}`)
  } finally {
    for (const url of urls) URL.revokeObjectURL(url)
  }
  const mesh = mergeMeshes(root)
  if (!mesh) throw new Error(`"${file.name}" holds no mesh: there is not a single triangle in it.`)
  return { name: file.name, ...mesh }
}

/** The loaders are fetched when they are first needed. */
async function parse(extension: Extension, data: ArrayBuffer, manager: LoadingManager): Promise<Object3D> {
  switch (extension) {
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js')
      return new OBJLoader(manager).parse(new TextDecoder().decode(data))
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js')
      return new Mesh(new STLLoader(manager).parse(data))
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js')
      const geometry: BufferGeometry = new PLYLoader(manager).parse(data)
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
