// One order of the candidates (docs/DESIGN.md, section 2.3): a cloud of n points is the candidates of rank below n.
// So a higher density keeps every point of a lower one, and the points of any density are spread evenly over the
// candidates: a third of them with no two neighbours among them, a third of those again, and so on down a ladder.
//
// Only the graph of the candidates and their row numbers are read: no position, no length, no normal. The same model
// at any size and in any place gets the same order.
import { graphOf, type Graph } from './candidates'
import type { BuildRank } from './contract'
import { scramble } from './seed'

const NEVER = 0xffffffff

/** A large set of vertices no two of which are neighbours, grown one vertex at a time: of the free vertices the one
 *  that has lost the most neighbours comes next, then the one that lost its first the earliest, then the lowest
 *  scrambled number. Every vertex ends up in the set or beside a member of it. */
function independent(graph: Graph, count: number): { member: Uint8Array; size: number } {
  const { adjStart, adj } = graph
  const FREE = 0, PICKED = 1, SHUT = 2
  const state = new Uint8Array(count)
  const lost = new Int32Array(count)                       // free neighbours less neighbours: 0 or below
  const touched = new Uint32Array(count).fill(NEVER)       // when it first lost a neighbour
  const tie = new Uint32Array(count)
  for (let v = 0; v < count; v++) tie[v] = scramble(v)

  // A heap of all vertices, the next one on top; `where` is the place of each in it. No two have the same key.
  const heap = new Int32Array(count), where = new Int32Array(count)
  let size = 0
  const before = (a: number, b: number): boolean =>
    lost[a] !== lost[b] ? lost[a] < lost[b] : touched[a] !== touched[b] ? touched[a] < touched[b] : tie[a] < tie[b]
  const up = (at: number): void => {
    const v = heap[at]
    while (at > 0) {
      const above = (at - 1) >> 1
      if (!before(v, heap[above])) break
      heap[at] = heap[above]; where[heap[at]] = at
      at = above
    }
    heap[at] = v; where[v] = at
  }
  const down = (at: number): void => {
    const v = heap[at]
    for (;;) {
      let child = 2 * at + 1
      if (child >= size) break
      if (child + 1 < size && before(heap[child + 1], heap[child])) child++
      if (!before(heap[child], v)) break
      heap[at] = heap[child]; where[heap[at]] = at
      at = child
    }
    heap[at] = v; where[v] = at
  }
  for (let v = 0; v < count; v++) { heap[size] = v; up(size++) }

  const member = new Uint8Array(count)
  let clock = 0, members = 0
  while (size > 0) {
    const v = heap[0], last = heap[--size]
    if (size > 0) { heap[0] = last; down(0) }
    if (state[v] !== FREE) continue
    state[v] = PICKED
    member[v] = 1
    members++
    for (let i = adjStart[v]; i < adjStart[v + 1]; i++) {
      const u = adj[i]
      if (state[u] !== FREE) continue
      state[u] = SHUT
      for (let j = adjStart[u]; j < adjStart[u + 1]; j++) {
        const x = adj[j]
        if (state[x] !== FREE) continue
        lost[x]--
        if (touched[x] === NEVER) touched[x] = clock++
        up(where[x])
      }
    }
  }
  return { member, size: members }
}

/** Takes vertices away one by one, the most crowded first, until `target` are left; those in `kept` stay. Crowded is
 *  `near` for every vertex still there one step away plus `far` for every one exactly two steps away; of two equally
 *  crowded the higher scrambled number goes first. Returns the ones taken away in their order, and which are gone. */
function thin(
  graph: Graph, count: number, target: number, kept: Uint8Array | null, near: number, far: number,
): { order: Uint32Array; gone: Uint8Array } {
  const { adjStart, adj } = graph
  const weight = new Int32Array(count), tie = new Uint32Array(count), gone = new Uint8Array(count)
  // The vertices that one walk from a vertex has seen carry its stamp.
  const seen = new Uint32Array(count)
  let stamp = 0
  for (let s = 0; s < count; s++) {
    tie[s] = scramble(s)
    weight[s] = near * (adjStart[s + 1] - adjStart[s])
    if (far === 0) continue
    seen[s] = ++stamp
    for (let i = adjStart[s]; i < adjStart[s + 1]; i++) seen[adj[i]] = stamp
    for (let i = adjStart[s]; i < adjStart[s + 1]; i++) {
      const u = adj[i]
      for (let j = adjStart[u]; j < adjStart[u + 1]; j++) {
        if (seen[adj[j]] !== stamp) { seen[adj[j]] = stamp; weight[s] += far }
      }
    }
  }

  // A heap of the vertices that may go, the most crowded on top; `where` is the place of each in it, -1 for none.
  const heap = new Int32Array(count), where = new Int32Array(count).fill(-1)
  let size = 0
  const before = (a: number, b: number): boolean =>
    weight[a] > weight[b] || (weight[a] === weight[b] && tie[a] > tie[b])
  const up = (at: number): void => {
    const v = heap[at]
    while (at > 0) {
      const above = (at - 1) >> 1
      if (!before(v, heap[above])) break
      heap[at] = heap[above]; where[heap[at]] = at
      at = above
    }
    heap[at] = v; where[v] = at
  }
  const down = (at: number): void => {
    const v = heap[at]
    for (;;) {
      let child = 2 * at + 1
      if (child >= size) break
      if (child + 1 < size && before(heap[child + 1], heap[child])) child++
      if (!before(heap[child], v)) break
      heap[at] = heap[child]; where[heap[at]] = at
      at = child
    }
    heap[at] = v; where[v] = at
  }
  /** A vertex still there has one neighbour less: it sinks in the heap. */
  const lower = (v: number, by: number): void => {
    weight[v] -= by
    if (where[v] >= 0) down(where[v])
  }
  for (let s = 0; s < count; s++) if (!kept || kept[s] === 0) { heap[size] = s; up(size++) }

  const order = new Uint32Array(Math.max(0, count - target))
  let left = count, taken = 0
  while (left > target && size > 0) {
    const s = heap[0], last = heap[--size]
    where[s] = -1
    if (size > 0) { heap[0] = last; down(0) }
    gone[s] = 1
    order[taken++] = s
    left--
    seen[s] = ++stamp
    for (let i = adjStart[s]; i < adjStart[s + 1]; i++) {
      const u = adj[i]
      seen[u] = stamp
      if (gone[u] === 0) lower(u, near)
    }
    if (far === 0) continue
    for (let i = adjStart[s]; i < adjStart[s + 1]; i++) {
      const u = adj[i]
      for (let j = adjStart[u]; j < adjStart[u + 1]; j++) {
        const x = adj[j]
        if (seen[x] === stamp) continue
        seen[x] = stamp
        if (gone[x] === 0) lower(x, far)
      }
    }
  }
  return { order: order.subarray(0, taken), gone }
}

/** The graph with every row in rising order: as it is when it is so already. */
function inOrder(graph: Graph, count: number): Graph {
  const { adjStart, adj } = graph
  let sorted = true
  for (let v = 0; v < count && sorted; v++) {
    for (let i = adjStart[v] + 1; i < adjStart[v + 1]; i++) if (adj[i - 1] >= adj[i]) { sorted = false; break }
  }
  if (sorted) return graph
  const a = new Uint32Array(adj.length), b = new Uint32Array(adj.length)
  let pairs = 0
  for (let v = 0; v < count; v++) {
    for (let i = adjStart[v]; i < adjStart[v + 1]; i++) { a[pairs] = v; b[pairs++] = adj[i] }
  }
  return graphOf(count, a, b, pairs)
}

export const buildRank: BuildRank = candidates => {
  const total = candidates.count, rank = new Uint32Array(total)
  // The candidates in the order they leave, the last to leave last: that one has rank 0.
  const leaving = new Uint32Array(total)
  let left = 0

  // A rung of the ladder: its graph, and the candidate that each of its vertices is. Vertices are numbered in rising
  // candidate row.
  let graph = inOrder(candidates, total), count = total
  let rows = new Uint32Array(total)
  for (let v = 0; v < total; v++) rows[v] = v

  while (count > 0) {
    const set = count > 8 ? independent(graph, count) : null
    if (!set || set.size === count) {
      // The last few, or vertices without a neighbour among them: the most crowded first, then the one that is left.
      const { order, gone } = thin(graph, count, 1, null, 1, 0)
      for (let k = 0; k < order.length; k++) leaving[left++] = rows[order[k]]
      for (let s = 0; s < count; s++) if (gone[s] === 0) leaving[left++] = rows[s]
      break
    }
    const { order } = thin(graph, count, set.size, set.member, 1024, 1)
    for (let k = 0; k < order.length; k++) leaving[left++] = rows[order[k]]

    // The next rung: the members. Every other vertex belongs to its member neighbour of lowest number, and two
    // members are neighbours when an edge joins what belongs to them.
    const { adjStart, adj } = graph, { member } = set
    const owner = new Int32Array(count), members = new Uint32Array(set.size)
    for (let s = 0, k = 0; s < count; s++) if (member[s] === 1) { owner[s] = k; members[k++] = rows[s] }
    for (let s = 0; s < count; s++) {
      if (member[s] === 1) continue
      for (let i = adjStart[s]; i < adjStart[s + 1]; i++) if (member[adj[i]] === 1) { owner[s] = owner[adj[i]]; break }
    }
    const a = new Uint32Array(adj.length >> 1), b = new Uint32Array(adj.length >> 1)
    let pairs = 0
    for (let s = 0; s < count; s++) {
      for (let i = adjStart[s]; i < adjStart[s + 1]; i++) {
        const t = adj[i]
        if (t > s && owner[s] !== owner[t]) { a[pairs] = owner[s]; b[pairs++] = owner[t] }
      }
    }
    graph = graphOf(set.size, a, b, pairs)
    rows = members
    count = set.size
  }

  for (let k = 0; k < total; k++) rank[leaving[k]] = total - 1 - k
  return rank
}
