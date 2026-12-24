// The viewport finds the surface under the pointer with three-mesh-bvh, in the page only: the engine has a search
// tree of its own (src/engine/source/bvh.ts) and never imports three.js.
import { readdirSync, readFileSync } from 'node:fs'
import { BufferAttribute, BufferGeometry, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { expect, it } from 'vitest'
import { cube } from '../../engine/testmeshes'

it('three-mesh-bvh builds under Node and finds the closest point', () => {
  const { positions, indices } = cube()
  const before = indices.slice()
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setIndex(new BufferAttribute(indices, 1))
  const bvh = new MeshBVH(geometry, { indirect: true })
  const hit = bvh.closestPointToPoint(new Vector3(3, 0.21, -0.4))
  expect(hit?.distance).toBeCloseTo(2, 6)
  expect(hit?.point.x).toBeCloseTo(1, 6)
  expect(hit?.point.y).toBeCloseTo(0.21, 6)
  // With `indirect` the triangle order stays as it was, so hit.faceIndex is an index into the source's triangles.
  expect(indices).toEqual(before)
})

it('the engine and the worker import neither three.js, nor Vue, nor the UI', () => {
  const offenders: string[] = []
  const walk = (folder: URL): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), folder)
      if (entry.isDirectory()) walk(url)
      else if (/\.ts$/.test(entry.name)) {
        const text = readFileSync(url, 'utf8')
        for (const [, from] of text.matchAll(/^\s*(?:import|export)\b[^'"]*from\s+['"]([^'"]+)['"]/gm)) {
          if (/^(three|vue|pinia)(\/|$)/.test(from) || /(^|\/)ui(\/|$)/.test(from)) offenders.push(`${entry.name}: ${from}`)
        }
      }
    }
  }
  walk(new URL('../../engine/', import.meta.url))
  walk(new URL('../../worker/', import.meta.url))
  expect(offenders).toEqual([])
})
