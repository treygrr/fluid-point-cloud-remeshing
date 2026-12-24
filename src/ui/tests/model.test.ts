// UI logic that needs no browser: reading model files, and the parameters on their way to and from storage.
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, PARAM_META } from '../../engine/defaults'
import { cube } from '../../engine/testmeshes'
import type { SourceInput } from '../../engine/types'
import { loadModelFiles } from '../io/loadFile'
import { mergeMeshes, weldSoup } from '../io/mergeMeshes'
import { PARAM_GROUPS, clampNumber, mergeParams, metaOf, paramDisabled, parseParams, readStored } from '../params'
import type { AnyMeta } from '../params'

function volume({ positions: p, indices }: { positions: Float32Array; indices: Uint32Array }): number {
  let sum = 0
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => [...p.subarray(indices[t + k] * 3, indices[t + k] * 3 + 3)])
    sum += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
  }
  return sum / 6
}
function geometryOf(input: SourceInput): BufferGeometry {
  return new BufferGeometry().setAttribute('position', new BufferAttribute(input.positions, 3))
    .setIndex(new BufferAttribute(input.indices, 1))
}
function objOf({ positions: p, indices }: SourceInput): string {
  let text = 'o thing\n'
  for (let i = 0; i < p.length; i += 3) text += `v ${p[i]} ${p[i + 1]} ${p[i + 2]}\n`
  for (let i = 0; i < indices.length; i += 3) text += `f ${indices[i] + 1} ${indices[i + 1] + 1} ${indices[i + 2] + 1}\n`
  return text
}

describe('reading models', () => {
  it('merges all meshes with their transforms, also a mirrored one, and welds them', () => {
    const input = cube(4), root = new Group(), child = new Group()
    const a = new Mesh(geometryOf(input).toNonIndexed()), b = new Mesh(geometryOf(input))
    b.scale.set(-2, 1, 1)
    child.position.set(10, 0, 0)
    child.add(b)
    root.add(a, child)
    const merged = mergeMeshes(root)!
    expect(merged.indices.length).toBe(input.indices.length * 2)
    expect(merged.positions.length).toBe(input.positions.length * 2)
    expect(volume(merged)).toBeCloseTo(8 + 16, 4)          // both the right way out
    expect(Math.max(...merged.positions)).toBeCloseTo(12)
  })

  it('leaves out broken triangles', () => {
    expect(weldSoup(new Float32Array(9))).toBeNull()
    const soup = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, NaN, 0, 0, 1, 0, 0, 0, 1, 0])
    expect(weldSoup(soup)?.indices.length).toBe(3)
  })

  it('reads an OBJ, and says what is wrong with other files', async () => {
    const input = cube(5)
    const read = await loadModelFiles([new File([objOf(input)], 'a.OBJ')])
    expect(read.name).toBe('a.OBJ')
    expect(read.indices.length).toBe(input.indices.length)
    expect(read.positions.length).toBe(input.positions.length)
    await expect(loadModelFiles([])).rejects.toThrow('There is no file here.')
    await expect(loadModelFiles([new File(['hi'], 'a.txt')])).rejects.toThrow('not a model file')
    await expect(loadModelFiles([new File(['# empty'], 'a.obj')])).rejects.toThrow('holds no mesh')
    await expect(loadModelFiles([new File(['garbage'], 'a.glb')])).rejects.toThrow('could not be read')
    const gltf = JSON.stringify({
      asset: { version: '2.0' }, buffers: [{ uri: 'parts/a.bin', byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
    })
    await expect(loadModelFiles([new File([gltf], 'a.gltf')])).rejects.toThrow('Drop both together')
  })
})

describe('parameters', () => {
  it('every field has a control, once', () => {
    const shown = PARAM_GROUPS.flatMap(g => g.keys)
    expect([...shown].sort()).toEqual(Object.keys(PARAM_META).sort())
    expect(PARAM_GROUPS.every(g => g.keys.length > 0)).toBe(true)
  })

  it('every default lies within the limits of its control', () => {
    for (const key of Object.keys(PARAM_META) as (keyof typeof PARAM_META)[]) {
      const meta = metaOf(key), value = DEFAULT_PARAMS[key] as unknown
      if (meta.kind === 'number') expect(clampNumber(value as number, meta), key).toBe(value)
      else if (meta.kind === 'enum') expect(meta.options.map(o => o.value), key).toContain(value)
      else expect(typeof value, key).toBe('boolean')
    }
  })

  it('the cloud starts at 30% of the vertices and goes up to all of them', () => {
    expect(DEFAULT_PARAMS.density).toBe(30)
    expect(PARAM_META.density.max).toBe(100)
  })

  it('lists Fill Long Gaps with Long From beside it, under Long Gaps', () => {
    const gaps = PARAM_GROUPS.find(g => g.title === 'Long Gaps')
    expect(gaps?.keys).toEqual(['fillGaps', 'gapLength'])
    expect(metaOf('fillGaps')).toMatchObject({ kind: 'toggle', label: 'Fill Long Gaps' })
    expect(metaOf('gapLength')).toMatchObject({ kind: 'number', label: 'Long From', min: 2, max: 50, unit: '× edge' })
    expect(DEFAULT_PARAMS).toMatchObject({ fillGaps: true, gapLength: 4 })
  })

  it('greys Long From while Fill Long Gaps is off, and nothing else', () => {
    const on = mergeParams(DEFAULT_PARAMS, { fillGaps: true }), off = mergeParams(DEFAULT_PARAMS, { fillGaps: false })
    expect(paramDisabled('gapLength', on)).toBe(false)
    expect(paramDisabled('gapLength', off)).toBe(true)
    for (const key of ['density', 'fillGaps'] as const) {
      expect(paramDisabled(key, on), key).toBe(false)
      expect(paramDisabled(key, off), key).toBe(false)
    }
    expect(off.gapLength).toBe(on.gapLength)             // greyed, not changed
  })

  it('a change is laid over what there is, and the result is a copy', () => {
    const before = { ...DEFAULT_PARAMS }
    const next = mergeParams(DEFAULT_PARAMS, { density: 55 })
    expect(next).toEqual({ ...DEFAULT_PARAMS, density: 55 })
    expect(DEFAULT_PARAMS).toEqual(before)
    expect(mergeParams(next, {})).not.toBe(next)
  })

  it('survives damaged storage', () => {
    expect(parseParams(null)).toEqual(DEFAULT_PARAMS)
    expect(parseParams('{')).toEqual(DEFAULT_PARAMS)
    expect(parseParams('null')).toEqual(DEFAULT_PARAMS)
    expect(parseParams('[1, 2]')).toEqual(DEFAULT_PARAMS)
    expect(parseParams(JSON.stringify({ density: 999 }))).toEqual({ ...DEFAULT_PARAMS, density: 100 })
    expect(parseParams(JSON.stringify({ density: 'many' }))).toEqual(DEFAULT_PARAMS)
    expect(parseParams(JSON.stringify({ density: null }))).toEqual(DEFAULT_PARAMS)
    expect(parseParams(JSON.stringify({ fillGaps: false, gapLength: 1 })))
      .toEqual({ ...DEFAULT_PARAMS, fillGaps: false, gapLength: 2 })
    expect(parseParams(JSON.stringify({ fillGaps: 'no' }))).toEqual(DEFAULT_PARAMS)
  })

  it('leaves unknown keys in storage behind', () => {
    const text = JSON.stringify({ ...DEFAULT_PARAMS, density: 50, oldSwitch: true })
    expect(parseParams(text)).toStrictEqual({ ...DEFAULT_PARAMS, density: 50 })
  })

  it('reads every kind of field, and only values that fit it', () => {
    const meta: Record<string, AnyMeta> = {
      size: { kind: 'number', label: 'Size', help: '', min: 1, max: 10, step: 1, log: false, integer: true, unit: '' },
      mode: { kind: 'enum', label: 'Mode', help: '', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      on: { kind: 'toggle', label: 'On', help: '' },
    }
    expect(readStored(JSON.stringify({ size: 3.4, mode: 'b', on: true, other: 1 }), meta)).toEqual({ size: 3, mode: 'b', on: true })
    expect(readStored(JSON.stringify({ size: '3', mode: 'c', on: 'yes' }), meta)).toEqual({})
    expect(readStored(JSON.stringify({ size: 99, on: false }), meta)).toEqual({ size: 10, on: false })
    expect(readStored(JSON.stringify({ size: Infinity, mode: 1 }), meta)).toEqual({})
    expect(readStored('not json', meta)).toEqual({})
  })
})
