// Which cube goes to which place (docs/DESIGN.md, section 2.9, "Matching"). The places on lines and corners choose
// first, then the places on faces; each time the cubes within one size of a place are looked at, then within 1.4,
// then within 2. In every look the nearest pairs are taken first, and then every place that is still empty looks for
// a chain of cubes that can each move over by one place, so that one more cube finds room. Taking the nearest alone
// leaves cubes and places over that lie side by side.
import { K, KIND, type Cloud } from './contract'
import { PointGrid } from './grid'
import type { Places } from './places'

/** Gives every place its cube: fills places.cubes (a held cube has its place already) and returns for every cube the
 *  place it goes to, -1 for none. A cube and a place go together only if they lie on the same side of the model, no
 *  further apart than two sizes of the place; a corner may also take the cube that starts on its vertex. The cloud is
 *  not changed. */
export function matchPlaces(places: Places, cloud: Cloud): Int32Array {
  const looks = matching(places, cloud)
  for (;;) {
    const look = looks.next()
    if (look.done) return look.value
  }
}

/** A long search for chains gives way to other work after it has gone along this many edges. */
const STRETCH = 24000000

/** matchPlaces() in steps: it yields before every look but the first, and now and then in a look that takes long, so
 *  that a run can let other work in. */
export function* matching(places: Places, cloud: Cloud): Generator<void, Int32Array> {
  const cubes = cloud.count, total = places.count, taker = places.cubes
  const placeOf = new Int32Array(cubes).fill(-1)
  let open = 0
  for (let g = 0; g < total; g++) {
    if (taker[g] >= 0) placeOf[taker[g]] = g
    else open++
  }
  if (open === 0) return placeOf

  const sizes = places.sizes.slice(0, total).sort()
  const middle = total > 0 && sizes[total >> 1] > 0 ? sizes[total >> 1] : 1
  const grid = new PointGrid()

  // The edges of a look: place g may take the cubes to[start[g] .. start[g + 1] - 1], which lie `far` sizes from it,
  // the nearest first.
  const start = new Uint32Array(total + 1)
  let to = new Int32Array(1024), far = new Float64Array(1024), edges = 0
  // The cubes around the place in hand, before they are sorted.
  let found = new Int32Array(64), away = new Float64Array(64), count = 0

  // What the search for a chain keeps: per cube the search that saw it last and the place it was reached from, the
  // places still to look at, the cubes seen, and the cubes from which no search will ever find a free one.
  const seen = new Int32Array(cubes).fill(-1), from = new Int32Array(cubes)
  const queue = new Int32Array(total), reached = new Int32Array(cubes), dead = new Uint8Array(cubes)
  let search = 0

  let g = 0, onLines = true, reach = 0
  const p = places.positions, at = cloud.positions, n = cloud.normals
  const gather = (i: number): void => {
    if (cloud.kinds[i] === KIND.HELD) return
    // A cube that a place of the other class has is not for this one.
    if (placeOf[i] >= 0 && (places.kinds[placeOf[i]] !== KIND.FREE) !== onLines) return
    const o = i * 3, q = g * 3
    const distance = Math.hypot(at[o] - p[q], at[o + 1] - p[q + 1], at[o + 2] - p[q + 2])
    if (distance > reach) return
    // A cube that starts on the vertex of a corner is on that corner whatever its normal says: the normal of a
    // pointed corner leans on none of its faces enough to be on their side.
    if (!places.faces(g, n[o], n[o + 1], n[o + 2]) && cloud.origins[i] !== places.vertices[g]) return
    if (count === found.length) {
      const more = new Int32Array(count * 2), further = new Float64Array(count * 2)
      more.set(found); further.set(away)
      found = more; away = further
    }
    found[count] = i
    away[count++] = distance / places.sizes[g]
  }

  for (const lines of [true, false]) {
    onLines = lines
    for (const look of K.LOOKS) {
      if (!lines || look !== K.LOOKS[0]) yield
      // 1. The edges, place after place, each place's sorted by how far the cube is and then by its row.
      grid.build(at, cubes, look * middle)
      edges = 0
      for (g = 0; g < total; g++) {
        start[g] = edges
        const kind = places.kinds[g]
        if (kind === KIND.HELD || (kind !== KIND.FREE) !== onLines || !(places.sizes[g] > 0)) continue
        count = 0
        reach = look * places.sizes[g]
        grid.around(p[g * 3], p[g * 3 + 1], p[g * 3 + 2], reach, gather)
        for (let k = 1; k < count; k++) {
          const cube = found[k], d = away[k]
          let j = k - 1
          for (; j >= 0 && (away[j] > d || (away[j] === d && found[j] > cube)); j--) {
            found[j + 1] = found[j]; away[j + 1] = away[j]
          }
          found[j + 1] = cube; away[j + 1] = d
        }
        if (edges + count > to.length) {
          const room = Math.max(to.length * 2, edges + count)
          const more = new Int32Array(room), further = new Float64Array(room)
          more.set(to.subarray(0, edges)); further.set(far.subarray(0, edges))
          to = more; far = further
        }
        to.set(found.subarray(0, count), edges)
        far.set(away.subarray(0, count), edges)
        edges += count
      }
      start[total] = edges

      // 2. Greedy: of the pairs of an empty place and a free cube the nearest first, then the lower place, then the
      // lower cube. Edges are numbered in that order of place and cube.
      let pairs = 0
      for (g = 0; g < total; g++) {
        if (taker[g] >= 0) continue
        for (let e = start[g]; e < start[g + 1]; e++) if (placeOf[to[e]] < 0) pairs++
      }
      const order = new Uint32Array(pairs), owner = new Int32Array(pairs), edgeOf = new Uint32Array(pairs)
      pairs = 0
      for (g = 0; g < total; g++) {
        if (taker[g] >= 0) continue
        for (let e = start[g]; e < start[g + 1]; e++) {
          if (placeOf[to[e]] >= 0) continue
          owner[pairs] = g
          edgeOf[pairs] = e
          order[pairs] = pairs++
        }
      }
      order.sort((a, b) => far[edgeOf[a]] - far[edgeOf[b]] || a - b)
      for (let k = 0; k < pairs; k++) {
        const place = owner[order[k]], cube = to[edgeOf[order[k]]]
        if (taker[place] < 0 && placeOf[cube] < 0) { taker[place] = cube; placeOf[cube] = place }
      }

      // 3. Augmenting: breadth first from every place that is still empty, along its edges in their order. A free
      // cube ends the search; a cube that has a place leads on to that place. The chain found is turned over: every
      // cube on it moves to the place it was reached from. A search that ends without a free cube has seen cubes
      // that no later search of this look can get any further with, so they are left out from then on.
      dead.fill(0)
      let gone = 0
      for (let empty = 0; empty < total; empty++) {
        if (taker[empty] >= 0 || start[empty] === start[empty + 1]) continue
        if (gone >= STRETCH) { gone = 0; yield }
        let head = 0, tail = 0, end = -1, marked = 0
        search++
        queue[tail++] = empty
        while (head < tail && end < 0) {
          const place = queue[head++]
          gone += start[place + 1] - start[place]
          for (let e = start[place]; e < start[place + 1]; e++) {
            const cube = to[e]
            if (seen[cube] === search || dead[cube]) continue
            seen[cube] = search
            from[cube] = place
            reached[marked++] = cube
            if (placeOf[cube] < 0) { end = cube; break }
            queue[tail++] = placeOf[cube]
          }
        }
        if (end < 0) {
          for (let k = 0; k < marked; k++) dead[reached[k]] = 1
          continue
        }
        for (let cube = end; ;) {
          const place = from[cube], before = taker[place]
          taker[place] = cube
          placeOf[cube] = place
          if (place === empty) break
          cube = before
        }
      }
    }
  }
  return placeOf
}
