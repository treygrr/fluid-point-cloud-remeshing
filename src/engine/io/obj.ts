// OBJ in and out (docs/DESIGN.md, section 4).
import type { Snapshot, SourceInput } from '../types'

const TAB = 9, LF = 10, CR = 13, SPACE = 32, HASH = 35, SLASH = 47, BACKSLASH = 92, V = 118, F = 102

/** A typed array that grows. */
class Growing<T extends Float32Array | Uint32Array> {
  length = 0
  constructor(private data: T, private readonly make: (size: number) => T) {}
  push(a: number, b: number, c: number): void {
    if (this.length + 3 > this.data.length) {
      const larger = this.make(this.data.length * 2)
      larger.set(this.data)
      this.data = larger
    }
    this.data[this.length++] = a
    this.data[this.length++] = b
    this.data[this.length++] = c
  }
  done(): T {
    return this.data.slice(0, this.length) as T
  }
}

/** Reads the vertices and faces of an OBJ file; everything else is ignored. All objects and groups become one mesh,
 *  polygons are cut into a fan of triangles, and triangles that use a vertex twice are left out. Vertices are kept as
 *  they are in the file: not welded, and unused ones stay. Throws, with the line number, on a broken vertex or face. */
export function parseObj(text: string, name = 'model'): SourceInput {
  const positions = new Growing(new Float32Array(3 * 1024), n => new Float32Array(n))
  const indices = new Growing(new Uint32Array(3 * 1024), n => new Uint32Array(n))
  const end = text.length
  let at = 0, line = 1

  // Moves to the next word of the statement; false at its end. A backslash at the end of a line continues it.
  const nextWord = (): boolean => {
    while (at < end) {
      const c = text.charCodeAt(at)
      if (c === SPACE || c === TAB || c === CR) at++
      else if (c === BACKSLASH) {
        let to = at + 1
        while (to < end && text.charCodeAt(to) === CR) to++
        if (to < end && text.charCodeAt(to) !== LF) return true
        at = to + 1
        line++
      } else return c !== LF && c !== HASH
    }
    return false
  }
  const wordEnd = (): number => {
    let to = at
    while (to < end) {
      const c = text.charCodeAt(to)
      if (c === SPACE || c === TAB || c === CR || c === LF || c === HASH || c === BACKSLASH) break
      to++
    }
    return Math.max(to, at + 1)
  }
  const fail = (what: string): never => {
    throw new Error(`OBJ line ${line}: ${what}`)
  }
  const coordinate = (): number => {
    if (!nextWord()) return fail('a vertex needs three coordinates.')
    const to = wordEnd()
    const value = Number(text.slice(at, to))
    if (!Number.isFinite(value)) fail(`"${text.slice(at, to)}" is not a coordinate.`)
    at = to
    return value
  }
  // The vertex id of a face corner such as 7, 7/1, 7//3 or -1/-1/-1.
  const corner = (): number => {
    const to = wordEnd()
    let slash = at
    while (slash < to && text.charCodeAt(slash) !== SLASH) slash++
    const n = slash > at ? Number(text.slice(at, slash)) : NaN
    const count = positions.length / 3
    const id = n < 0 ? count + n : n - 1
    if (!Number.isInteger(n) || id < 0 || id >= count) {
      fail(`"${text.slice(at, to)}" does not name a vertex (${count} so far).`)
    }
    at = to
    return id
  }

  while (at < end) {
    if (nextWord()) {
      const to = wordEnd()
      const keyword = to - at === 1 ? text.charCodeAt(at) : 0
      at = to
      if (keyword === V) {
        const x = coordinate(), y = coordinate(), z = coordinate()
        positions.push(x, y, z)
      } else if (keyword === F) {
        let corners = 0, first = 0, previous = 0
        while (nextWord()) {
          const id = corner()
          if (corners === 0) first = id
          else if (corners > 1 && first !== previous && previous !== id && id !== first) {
            indices.push(first, previous, id)
          }
          previous = id
          corners++
        }
        if (corners < 3) fail('a face needs at least three corners.')
      }
      // The rest of the statement. A continued line of an ignored statement is ignored with it.
      while (nextWord()) at = wordEnd()
    }
    while (at < end && text.charCodeAt(at) !== LF) at++
    at++
    line++
  }
  return { name, positions: positions.done(), indices: indices.done() }
}

/** The shortest decimal number that gives back the same 32-bit float: 0.1, not 0.10000000149011612. */
function float(x: number): string {
  for (let digits = 6; digits < 9; digits++) {
    const short = Number(x.toPrecision(digits))
    if (Math.fround(short) === x) return String(short)
  }
  return String(Number(x.toPrecision(9)))
}

function write(name: string, positions: Float32Array, faces: Uint32Array, corners: number): string {
  const lines: string[] = [`o ${name.replace(/\s+/g, ' ').trim() || 'model'}`]
  for (let i = 0; i < positions.length; i += 3) {
    lines.push(`v ${float(positions[i])} ${float(positions[i + 1])} ${float(positions[i + 2])}`)
  }
  for (let i = 0; i < faces.length; i += corners) {
    let face = 'f'
    for (let k = 0; k < corners; k++) face += ` ${faces[i + k] + 1}`
    lines.push(face)
  }
  return lines.join('\n') + '\n'
}

/** A triangle mesh as OBJ, for fixtures and tests. parseObj gives back the same arrays. */
export function writeSourceObj(input: SourceInput): string {
  return write(input.name, input.positions, input.indices, 3)
}

/** The result as OBJ: a vertex per row, and a face of four per quad, wound as the model. A result without quads, as
 *  a cancelled run leaves it, is the cloud: its points as vertices and no faces. */
export function exportResultObj(mesh: Pick<Snapshot, 'points'> & Partial<Pick<Snapshot, 'quads'>>, name = 'cloud'): string {
  return write(name, mesh.points, mesh.quads ?? new Uint32Array(0), 4)
}
