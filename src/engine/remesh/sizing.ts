// The spacing of a run: the side of a square. It follows from the density: one size for all squares, such that as
// many of them cover the model as the cloud has spheres. It is a target: the plan then makes the squares smaller and
// larger from it (planSizes in plangrid.ts), so that the rows of squares do not have to end.
import { K, pointsFor, type BuildSizing } from './contract'

export const buildSizing: BuildSizing = (source, field, candidates, density) => {
  const count = candidates.count, own = candidates.spacing
  const side = Math.min(Math.sqrt(source.area / pointsFor(count, density)), K.SIZE_CAP * source.diagonal)
  const base = new Float32Array(count).fill(side)

  // Further from a candidate than candidates lie apart there, a vertex of F is in a gap that has none, and the size
  // is that of a gap.
  const spacing = new Float32Array(field.vertexCount), { nearest, along } = candidates
  for (let x = 0; x < field.vertexCount; x++) spacing[x] = along[x] <= K.OWN_REACH * own[nearest[x]] ? side : K.GAP_SIZE * side
  return { base, spacing }
}
