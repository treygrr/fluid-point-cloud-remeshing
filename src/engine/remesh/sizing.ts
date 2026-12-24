// Share and spacing of a run (docs/DESIGN.md, section 2.7). The share is the part of the candidates that the cloud
// takes at a place: the density of the run, raised towards all of them or lowered towards none by density paint. The
// side of a cube follows from it: the candidates' own spacing there, over the square root of the share, so that as
// many cubes fit as there are. Nothing limits how fast the side may change, and nothing is rescaled.
//
// The density of a candidate is what is painted on F there, or the value that is set on the candidate itself.
import { K, pointsFor, type BuildSizing } from './contract'
import { valueAt } from './pins'

export const buildSizing: BuildSizing = (source, field, candidates, paint, density, pins) => {
  const count = candidates.count, own = candidates.spacing
  // The share as it can be met: no more than all of the candidates, no less than one of them.
  const q = Math.min(1, Math.max(density / 100, 1 / Math.max(1, count)))
  // A share painted down to nothing still has a size: that of a sixteenth of the unpainted share.
  const least = q * K.SHARE_FLOOR, cap = K.SIZE_CAP * source.diagonal

  // Merged areas (2.14): a cube there is at least as wide as the brush was, and there are as many as that leaves room
  // for. A density that is set on the candidate itself is meant for it alone, and stays.
  const { merge } = paint, merged = merge.some(width => width > 0)

  const share = new Float32Array(count), base = new Float32Array(count)
  let plain = 0, painted = 0
  for (let v = 0; v < count; v++) {
    const paintHere = Math.min(1, Math.max(-1, valueAt(candidates, paint.density, pins?.density, v)))
    let s = paintHere === 0 ? q : paintHere > 0 ? q + paintHere * (1 - q) : q * (1 + paintHere)
    const width = merged && !(pins && pins.density[v] === pins.density[v]) ? Math.min(cap, valueAt(candidates, merge, undefined, v)) : 0
    if (width > own[v] / Math.sqrt(Math.max(s, least))) {
      s = Math.min(s, (own[v] / width) ** 2)
      share[v] = s
      base[v] = width
      painted += s
      continue
    }
    share[v] = s
    base[v] = Math.min(own[v] / Math.sqrt(Math.max(s, least)), cap)
    if (paintHere === 0) plain++
    else painted += Math.max(s, least)
  }
  // The places that the spacing asks for: the sum of the shares. Without density paint that is the number of points
  // the cloud has, to the point.
  const fit = plain === count ? pointsFor(count, density) : Math.max(1, Math.round(plain * q + painted))

  // A vertex of F has the size of the candidate nearest to it along the surface. Further from it than candidates lie
  // apart there, it is in a gap that has none, and the size is that of a gap.
  const spacing = new Float32Array(field.vertexCount), { nearest, along } = candidates
  for (let x = 0; x < field.vertexCount; x++) {
    const v = nearest[x]
    spacing[x] = along[x] <= K.OWN_REACH * own[v] ? base[v] : K.GAP_SIZE * base[v]
    if (merge[x] > 0) spacing[x] = Math.max(spacing[x], Math.min(cap, merge[x]))
  }

  return { share, base, spacing, fit }
}
