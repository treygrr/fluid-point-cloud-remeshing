// npm run bench: simulates the fluid on the sample models and rebuilds each, and prints what came out.
// npm run bench -- torus:30 blob:10   runs only those, each at that density.
import { makeParams } from '../src/engine/defaults'
import { modelFacts, sameSurface, surfaceFacts } from '../src/engine/invariants'
import { createSession } from '../src/engine/pipeline'
import { prepareSource } from '../src/engine/source'
import * as meshes from '../src/engine/testmeshes'
import type { SourceInput, Stats } from '../src/engine/types'

const DEFAULT = ['torus:30', 'blob:30', 'cube:20', 'capsule:10', 'tube:30', 'spikes:10']
const asked = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT
const percent = (share: number): string => `${(100 * share).toFixed(1)}%`

console.log('model@density   spheres rounds  added   left | linked bonded  whole | vertices  quads regular  sine   weak folded  off %D | surface | fluid ms rebuild ms')
for (const item of asked) {
  const [name, density = '30'] = item.split(':')
  const make = (meshes as unknown as Record<string, (() => SourceInput) | undefined>)[name]
  if (typeof make !== 'function') { console.log(`${item}: no such sample`); continue }
  const model = modelFacts(prepareSource(make())).surface
  const session = createSession()
  await session.loadSource(make())
  let stats: Stats | null = null
  for await (const event of session.run(makeParams({ density: Number(density) }))) if (event.kind === 'snapshot') stats = event.stats
  if (!stats) continue
  const built = await session.rebuild()
  const s = built.stats, facts = surfaceFacts(built.mesh.quads, 4, built.mesh.points.length / 3)
  console.log([
    `${name}@${density}`.padEnd(14), String(s.spheres).padStart(8), String(s.rounds).padStart(6), String(s.added).padStart(6),
    String(s.dropped).padStart(6), '|', percent(s.connected).padStart(6), percent(s.bonded).padStart(6), percent(s.whole).padStart(6), '|',
    String(s.vertices).padStart(8), String(s.quads).padStart(6), percent(s.regular).padStart(7), s.sineMean.toFixed(3).padStart(5),
    percent(s.weak).padStart(6), String(s.folded).padStart(6), s.distMax.toFixed(3).padStart(7), '|',
    (sameSurface(facts, model) ? 'same' : 'OTHER').padStart(7), '|', s.msFluid.toFixed(0).padStart(8), s.msRebuild.toFixed(0).padStart(10),
  ].join(' '))
}
