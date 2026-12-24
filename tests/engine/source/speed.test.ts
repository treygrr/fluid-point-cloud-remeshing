import { expect, it } from 'vitest'
import { prepareSource, SurfaceHit } from '../../../src/engine/source'
import { blob } from '../../../src/engine/testmeshes'
import { seeded } from './helpers'

it('prepares the 80,000-triangle blob in under 1.5 s and answers 200,000 closest point queries per second', () => {
  const first = prepareSource(blob()), second = prepareSource(blob())
  const s = second, random = seeded(9), n = 200_000, points = new Float64Array(n * 3), hit = new SurfaceHit()
  for (let i = 0; i < n; i++) {                         // in random order, up to 5% of the diagonal off the surface
    const v = Math.floor(random() * s.vertexCount), off = (random() - 0.5) * 0.1 * s.diagonal
    for (let k = 0; k < 3; k++) points[i * 3 + k] = s.positions[v * 3 + k] + off * s.vertexNormals[v * 3 + k]
  }
  const rate = (query: (x: number, y: number, z: number, i: number) => void): number => {
    const t = performance.now()
    for (let i = 0; i < n; i++) query(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], i)
    return Math.round((n / (performance.now() - t)) * 1000)
  }
  // The best of three: other programs may be running.
  const plain = Math.max(...[1, 2, 3].map(() => rate((x, y, z) => { s.closest(x, y, z, hit) })))
  const normals = new Float32Array(n * 3)               // those of the surface below each point
  rate((x, y, z, i) => {
    s.closest(x, y, z, hit)
    normals[i * 3] = hit.nx; normals[i * 3 + 1] = hit.ny; normals[i * 3 + 2] = hit.nz
  })
  const agreeing = rate((x, y, z, i) => s.closestFacing(x, y, z, normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2], hit))
  const t = performance.now()
  s.samples(60000)
  console.log(JSON.stringify({
    prepareFirstMs: Math.round(first.info.prepareMs), prepareSecondMs: Math.round(second.info.prepareMs),
    closestPerSecond: plain, closestFacingAgreeingPerSecond: agreeing, samples60000Ms: Math.round(performance.now() - t),
  }))
  expect(first.info.prepareMs).toBeLessThan(1500)
  expect(plain).toBeGreaterThan(200_000)
})
