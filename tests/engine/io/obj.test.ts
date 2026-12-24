import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { exportResultObj, parseObj, writeSourceObj } from '../../../src/engine/io/obj'
import { blob, blobSmall, cube, spikes } from '../../../src/engine/testmeshes'

/** How many directed edges lack their opposite: 0 for a closed mesh whose faces agree on their direction. */
function openSides(faces: number[][]): number {
  const sides = new Set(faces.flatMap(f => f.map((v, i) => `${v} ${f[(i + 1) % f.length]}`)))
  return [...sides].filter(s => !sides.has(s.split(' ').reverse().join(' '))).length
}

function triangles(indices: Uint32Array): number[][] {
  return Array.from({ length: indices.length / 3 }, (_, t) => [...indices.subarray(t * 3, t * 3 + 3)])
}

function volume(p: Float32Array, indices: Uint32Array): number {
  let sum = 0
  for (const [a, b, c] of triangles(indices).map(t => t.map(v => v * 3))) {
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2])
      + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return sum / 6
}

describe('parseObj', () => {
  it('reads polygons, negative ids, texture and normal ids, continued lines and several objects', () => {
    const text = readFileSync(new URL('../../fixtures/mixed.obj', import.meta.url), 'utf8')
    for (const t of [text, text.replace(/\n/g, '\r\n')]) {
      const mesh = parseObj(t, 'mixed')
      expect(mesh.name).toBe('mixed')
      expect(mesh.positions.length).toBe(8 * 3)
      expect([...mesh.positions.subarray(6, 12)]).toEqual([1, 1, -1, -1, 1, -1])
      expect(mesh.indices.length).toBe(12 * 3)
      expect(openSides(triangles(mesh.indices))).toBe(0)
      expect(volume(mesh.positions, mesh.indices)).toBeCloseTo(8)
    }
  })

  it('cuts a polygon into a fan', () => {
    const mesh = parseObj('v 0 0 0\nv 2 0 0\nv 3 1 0\nv 1 2 0\nv -1 1 0\nf 1 2 3 4 5')
    expect([...mesh.indices]).toEqual([0, 1, 2, 0, 2, 3, 0, 3, 4])
  })

  it('leaves out triangles that use a vertex twice', () => {
    expect([...parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 2 3\nf 1 1 1').indices]).toEqual([0, 1, 2])
  })

  it('counts negative ids from the vertices read so far', () => {
    const mesh = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\nv 0 0 1\nf -4 -3 -1')
    expect([...mesh.indices]).toEqual([0, 1, 2, 0, 1, 3])
  })

  it('gives an empty mesh for a file without faces', () => {
    expect(parseObj('').indices.length).toBe(0)
    expect(parseObj('# nothing\n\n').positions.length).toBe(0)
  })

  it('names the line of a mistake', () => {
    expect(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 4')).toThrow('line 4')
    expect(() => parseObj('v 0 0 0\nf 0 1 1')).toThrow('line 2')
    expect(() => parseObj('v 0 0 0\nf -2 1 1')).toThrow('line 2')
    expect(() => parseObj('\nv 0 zero 0')).toThrow('line 2')
    expect(() => parseObj('v 0 0')).toThrow('line 1')
    expect(() => parseObj('v 0 0 0\nv 1 0 0\nf 1 2')).toThrow('line 3')
    expect(() => parseObj('v 0 0 0\nf /1 1 1')).toThrow('line 2')
  })
})

describe('writeSourceObj', () => {
  it.each([blobSmall(), cube(), spikes()])('gives $name back unchanged', source => {
    const back = parseObj(writeSourceObj(source), source.name)
    expect(back.positions).toEqual(source.positions)
    expect(back.indices).toEqual(source.indices)
  })

  it('and parseObj handle the 81,920 triangles of the full blob', () => {
    const source = blob()
    const text = writeSourceObj(source)
    const t0 = performance.now()
    const back = parseObj(text)
    const ms = performance.now() - t0
    expect(back.positions).toEqual(source.positions)
    expect(back.indices).toEqual(source.indices)
    expect(ms).toBeLessThan(2000)
  })
})

describe('exportResultObj', () => {
  const points = new Float32Array([0, 0, 0, 1, 0, 0.1, -2.5, 1e-7, 3])

  it('writes a vertex per point, as short as the number allows, and no faces for a result without quads', () => {
    const text = exportResultObj({ points }, 'one')
    expect(text).toBe('o one\nv 0 0 0\nv 1 0 0.1\nv -2.5 1e-7 3\n')
    expect(exportResultObj({ points, quads: new Uint32Array(0) }, 'one')).toBe(text)
    expect(exportResultObj({ points: new Float32Array(0) })).toBe('o cloud\n')
  })

  it('writes a face of four per quad, counted from 1, in the order of the quad', () => {
    const six = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0])
    const text = exportResultObj({ points: six, quads: new Uint32Array([0, 1, 2, 3, 1, 4, 5, 2]) }, 'two')
    expect(text).toBe('o two\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 2 0 0\nv 2 1 0\nf 1 2 3 4\nf 2 5 6 3\n')
    // Read back: every row is there, also one that no quad uses, and each quad comes as its two triangles.
    const lone = exportResultObj({ points: new Float32Array([...six, 9, 9, 9]), quads: new Uint32Array([0, 1, 2, 3]) })
    const back = parseObj(lone)
    expect(back.positions).toHaveLength(7 * 3)
    expect([...back.indices]).toEqual([0, 1, 2, 0, 2, 3])
  })
})
