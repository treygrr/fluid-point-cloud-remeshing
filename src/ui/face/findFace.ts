// Looks for a face on the model: pictures of it from all around go to the landmarker, and one from straight in front of
// the face that was found gives its outlines.
import type { SourceInfo, SourceInput, Vec3 } from '../../engine/types'
import type { FaceAnswer, FaceRequest } from '../../worker/face.worker'
import type { Coat } from '../viewport/painted'
import { FRAME, earLoop, outlinesOf } from './outlines'
import type { FaceLoop } from './outlines'
import { Shots } from './shots'
import type { Look, Places } from './shots'

const FACE = {
  AROUND: 8,             // pictures around the model, for each way that may be up
  TALL: 1.35,            // a model this many times as high as it is wide may be a whole figure: its top is looked at too
  TOPS: [0.34, 0.17],    // of its height
  STRAIGHT: 0.92,        // seen this straight on (the cosine) it is found: no more pictures
  FILLS: 1.75,           // times the height of the face: how much a picture of it alone shows
  EAR_FILLS: 1.3,        // times the height of the face: how much a picture of an ear shows,
  EAR_BEHIND: 0.12,      // and how far behind the side of the face its middle is
  SIZE: [0.55, 1.8],     // the height of the face in the second picture, against that in the first: else it was no face
} as const

/** The landmarker in its worker. */
class Finder {
  private readonly worker = new Worker(new URL('../../worker/face.worker.ts', import.meta.url), { type: 'module' })
  private next = 1

  ask(picture: ImageBitmap): Promise<Float32Array | null> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.worker.onmessage = (event: MessageEvent<FaceAnswer>) => {
        if (event.data.id !== id) return
        if (event.data.error) reject(new Error(event.data.error))
        else resolve(event.data.points)
      }
      this.worker.onerror = event => reject(new Error(event.message || 'the face finder could not start'))
      this.worker.postMessage({ id, picture } satisfies FaceRequest, [picture])
    })
  }

  dispose(): void { this.worker.terminate() }
}

const less = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

/** How a face lies on the model, from the points of it in a picture. */
function poseOf(places: Places, marks: Float32Array): { look: Look; height: number } | null {
  const [top, chin, right, left] = [FRAME.top, FRAME.chin, FRAME.right, FRAME.left].map(i => places.near(marks[i * 3] * places.size, marks[i * 3 + 1] * places.size, 40))
  if (!top || !chin || !right || !left) return null
  const up = unit(less(top, chin)), front = unit(cross(less(left, right), up)), height = Math.hypot(...less(top, chin))
  const at = [0, 1, 2].map(k => (top[k] + chin[k] + right[k] + left[k]) / 4) as Vec3
  return height > 0 ? { look: { at, front, up, width: FACE.FILLS * height }, height } : null
}

/** The outlines of the face of the model, or null if it has none. `mirror`: the plane that both its sides are the same at. */
export async function findFace(
  mesh: SourceInput, coat: Coat | null, info: SourceInfo, mirror: { axis: number; at: number } | null, stopped: () => boolean,
): Promise<FaceLoop[] | null> {
  const shots = new Shots(mesh, coat), finder = new Finder()
  try {
    const min = info.bboxMin, max = info.bboxMax, middle = [0, 1, 2].map(k => (min[k] + max[k]) / 2) as Vec3
    let best: { look: Look; height: number; straight: number } | null = null
    search: for (const [up, east, north] of [[1, 0, 2], [2, 0, 1]]) {
      const high = max[up] - min[up], wide = Math.max(max[east] - min[east], max[north] - min[north])
      const views: { at: Vec3; width: number }[] = [{ at: middle, width: 1.08 * info.diagonal }]
      if (high > FACE.TALL * wide) for (const part of FACE.TOPS) { const at = [...middle] as Vec3; at[up] = max[up] - (part * high) / 2; views.push({ at, width: 1.15 * part * high }) }
      for (const view of views) {
        for (let k = 0; k < FACE.AROUND; k++) {
          const turn = (k / FACE.AROUND) * 2 * Math.PI, front: Vec3 = [0, 0, 0], above: Vec3 = [0, 0, 0]
          front[north] = (up === 1 ? 1 : -1) * Math.cos(turn); front[east] = Math.sin(turn); above[up] = 1
          const look: Look = { ...view, front, up: above }, marks = await finder.ask(await shots.picture(look))
          if (stopped()) return null
          const pose = marks && poseOf(shots.places(look), marks)
          if (!pose) continue
          const straight = dot(pose.look.front, front)
          if (straight > 0.3 && (!best || straight > best.straight)) best = { ...pose, straight }
          if (straight > FACE.STRAIGHT) break search
        }
      }
      if (best) break
    }
    if (!best) return null
    // From straight in front of it, twice: the second picture is taken where the first one says that the front is.
    for (let round = 0; ; round++) {
      const look = best.look
      if (mirror) { look.front[mirror.axis] = 0; look.up[mirror.axis] = 0; look.at[mirror.axis] = mirror.at }
      const marks = await finder.ask(await shots.picture(look))
      if (stopped() || !marks) return null
      const places = shots.places(look), pose = poseOf(places, marks)
      if (!pose || pose.height < FACE.SIZE[0] * best.height || pose.height > FACE.SIZE[1] * best.height) return null
      if (round === 1) {
        const loops = outlinesOf(places, marks), { front, up } = look, left = unit(cross(up, front)), width = FACE.EAR_FILLS * pose.height
        // The ears, from the sides: a little behind where the face ends.
        const ears = ([[FRAME.right, -1], [FRAME.left, 1]] as const).map(([mark, side]) => {
          const p = places.near(marks[mark * 3] * places.size, marks[mark * 3 + 1] * places.size, 40)
          if (!p) return null
          const at = p.map((x, k) => x - FACE.EAR_BEHIND * pose.height * front[k]) as Vec3, out = left.map(x => side * x) as Vec3
          return earLoop(shots.places({ at, front: out, up, width }), out, pose.height, width, side > 0 ? -1 : 1)
        })
        if (ears[0] && ears[1]) loops.push({ name: 'Right Ear', part: 'ears', twin: 'Left Ear', points: ears[0] }, { name: 'Left Ear', part: 'ears', twin: 'Right Ear', points: ears[1] })
        return loops.length > 0 ? loops : null
      }
      best = { ...pose, straight: 1 }
    }
  } finally {
    shots.dispose()
    finder.dispose()
  }
}
