// Models that are not a plain closed surface: what a run must still get through (docs/DESIGN.md, section 5, item 1).
// Each is given as a file would give it, and is meant to go through prepareSource: its welding is what joins the two
// cubes and stands the fin on its face.
import { cube } from '../../../src/engine/testmeshes'
import type { SourceInput } from '../../../src/engine/types'

function input(name: string, positions: number[], indices: number[]): SourceInput {
  return { name, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

function shifted(mesh: SourceInput, dx: number, dy: number, dz: number): SourceInput {
  return { name: mesh.name, positions: mesh.positions.map((x, i) => x + [dx, dy, dz][i % 3]), indices: mesh.indices }
}

function merged(name: string, a: SourceInput, b: SourceInput): SourceInput {
  const positions = new Float32Array(a.positions.length + b.positions.length)
  positions.set(a.positions)
  positions.set(b.positions, a.positions.length)
  const indices = new Uint32Array(a.indices.length + b.indices.length)
  indices.set(a.indices)
  indices.set(b.indices.map(v => v + a.positions.length / 3), a.indices.length)
  return { name, positions, indices }
}

/** An open sheet of `across` by `up` cells of side `cell`, from `origin`, spanned by the unit steps `u` and `v`. */
function sheet(across: number, up: number, cell: number, origin: number[], u: number[], v: number[]): SourceInput {
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i <= across; i++) {
    for (let j = 0; j <= up; j++) {
      for (let k = 0; k < 3; k++) positions.push(origin[k] + cell * (i * u[k] + j * v[k]))
    }
  }
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < up; j++) {
      const a = i * (up + 1) + j, b = (i + 1) * (up + 1) + j
      indices.push(a, b, b + 1, a, b + 1, a + 1)
    }
  }
  return input('sheet', positions, indices)
}

/** Two cubes that touch along one edge: that edge has four triangles on each of its parts. */
export function twoCubesOnAnEdge(detail = 6): SourceInput {
  const one = cube(detail)
  return merged('two cubes on an edge', one, shifted(one, 2, 2, 0))
}

/** Two cubes that touch in one corner: that vertex has two fans. */
export function twoCubesOnAVertex(detail = 6): SourceInput {
  const one = cube(detail)
  return merged('two cubes on a vertex', one, shifted(one, 2, 2, 2))
}

/** A cube with an open sheet standing on its top face, along a line of its edges: those edges have three triangles. */
export function finOnACube(detail = 6): SourceInput {
  return merged('fin on a cube', cube(detail), sheet(detail, detail / 2, 2 / detail, [-1, 0, 1], [1, 0, 0], [0, 0, 1]))
}

/** A strip of `around` by `rows` cells, closed with a half twist: it has one side and one border. */
export function moebius(around = 40, rows = 4): SourceInput {
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i < around; i++) {
    for (let j = 0; j <= rows; j++) {
      const a = (2 * Math.PI * i) / around, s = (j / rows - 0.5) * 0.6, r = 1 + s * Math.cos(a / 2)
      positions.push(r * Math.cos(a), r * Math.sin(a), s * Math.sin(a / 2))
    }
  }
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = i < around - 1 ? (i + 1) * (rows + 1) + j : rows - j
      const c = i < around - 1 ? b + 1 : b - 1
      indices.push(a, b, c, a, c, a + 1)
    }
  }
  return input('moebius', positions, indices)
}

export function oneTriangle(): SourceInput {
  return input('one triangle', [0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2])
}

/** Three triangles in a row: an open part with an odd number of faces. */
export function stripOfThree(): SourceInput {
  return input('strip of three', [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 2, 0, 0], [0, 1, 2, 1, 3, 2, 1, 4, 3])
}

export function tetrahedron(): SourceInput {
  return input('tetrahedron', [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2])
}

/** All of them by name, in a fixed order. */
export const AWKWARD: Record<string, () => SourceInput> = {
  twoCubesOnAnEdge, twoCubesOnAVertex, finOnACube, moebius, oneTriangle, stripOfThree, tetrahedron,
}
