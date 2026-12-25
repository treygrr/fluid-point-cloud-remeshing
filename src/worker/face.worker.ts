// Finds the points of a face in a picture: MediaPipe's face landmarker (Apache 2.0), which runs here on the user's
// machine. Its files come from this app's own server.
//
// The library reports how it is used to its maker. This worker reaches no other server than the app's own, so nothing of
// that gets out.
import { FaceLandmarker } from '@mediapipe/tasks-vision'
import loader from '@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.js?url'
import binary from '@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.wasm?url'
import model from './face_landmarker.task?url'

export interface FaceRequest { id: number; picture: ImageBitmap }
/** xyz per point, x and y from 0 to 1 over the picture from its top left; null when no face is seen. */
export interface FaceAnswer { id: number; points: Float32Array | null; error?: string }

const reach = self.fetch.bind(self)
self.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), self.location.href)
  return url.origin === self.location.origin ? reach(input, init) : Promise.reject(new TypeError('Only the server of this app is asked.'))
}

let made: Promise<FaceLandmarker> | null = null
const landmarker = (): Promise<FaceLandmarker> => made ??= FaceLandmarker.createFromOptions(
  { wasmLoaderPath: loader, wasmBinaryPath: binary },
  { baseOptions: { modelAssetPath: model, delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1, minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.4 },
)

self.onmessage = async (event: MessageEvent<FaceRequest>) => {
  const { id, picture } = event.data
  let answer: FaceAnswer
  try {
    const face = (await landmarker()).detect(picture).faceLandmarks[0]
    answer = { id, points: face ? Float32Array.from(face.flatMap(p => [p.x, p.y, p.z])) : null }
  } catch (reason) {
    answer = { id, points: null, error: reason instanceof Error ? reason.message : String(reason) }
  }
  picture.close()
  self.postMessage(answer)
}
