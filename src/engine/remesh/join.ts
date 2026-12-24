// Join (docs/DESIGN.md, section 2.11): from the cubes at rest to quads only. First the triangle mesh whose vertices
// are the rows of the cloud, then its triangles in pairs. Every stage of the two is passed on by name, so that the
// run can report it and stop between two of them.
import type { Join } from './contract'
import { pair } from './pair'
import { triangulate } from './triangulate'

export const join: Join = function* (ctx, cloud, prior) {
  const work = yield* triangulate(ctx, cloud)
  return yield* pair(ctx, cloud, work, prior)
}
