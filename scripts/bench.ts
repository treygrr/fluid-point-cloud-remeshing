// The command-line sweep: every sample at every density, with every figure of its stats, then the items of
// docs/DESIGN.md, section 5, that can be judged from a sweep, each as PASS or FAIL. The same goes to bench/out as
// Markdown and JSON.
//
//   npm run bench -- [model names] [--densities 1,10,30,60,100] [--no-speed]
//
// Without names it takes the nine samples, the small models of the design's sweep, and the tube with nothing filled
// into its long gaps (at 30% only: it is judged there). The run at 30% is made a second time at the end, to see that
// the result is the same. On the blob the speed is measured first, each run on a session that has seen nothing but
// the model: here the limits are the design's own, so run it on a machine that does nothing else.
//
// The exit code is 1 when a run throws; an item that does not hold is printed as FAIL and does not change it.
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { makeParams } from '../src/engine/defaults'
import {
  checkSweep, modelFacts, recordRun, SPEED, timeRun, type InvariantResult, type SpeedRun, type SweepRun,
} from '../src/engine/invariants'
import { createSession } from '../src/engine/pipeline'
import { prepareSource, SurfaceHit } from '../src/engine/source'
import { blobSmall, cube, plate, SAMPLE_NAMES, TEST_MESHES, tube } from '../src/engine/testmeshes'
import type { Guides, Params, SourceInfo, SourceInput, Stats, Stroke } from '../src/engine/types'

interface Model { make: () => SourceInput; params?: Partial<Params>; densities?: number[] }
const MODELS: Record<string, Model> = {
  ...Object.fromEntries(SAMPLE_NAMES.map(name => [name, { make: TEST_MESHES[name] }])),
  blobSmall: { make: blobSmall },
  'cube(8)': { make: () => cube(8) },
  'plate(12)': { make: () => plate(12) },
  'tube(8)': { make: () => tube(8) },
  'tube, not filled': { make: tube, params: { fillGaps: false }, densities: [30] },
}
/** The run that is made twice, and the densities at which the blob is timed: two for the design's limits, two to know. */
const REPEATED = 30, TIMED = [30, 100, 60, 90]

interface ModelReport {
  model: string
  source?: SourceInfo
  runs: SweepRun[]
  speed?: SpeedRun[]
  invariants: InvariantResult[]
  error?: string
}

function readArguments(): { models: string[]; densities: number[]; speed: boolean } {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { densities: { type: 'string', default: '1,10,30,60,100' }, 'no-speed': { type: 'boolean', default: false } },
  })
  for (const name of positionals) {
    if (!(name in MODELS)) throw new Error(`There is no model "${name}". There are: ${Object.keys(MODELS).join(', ')}.`)
  }
  const densities = values.densities.split(',').map(Number)
  if (densities.some(d => !(d > 0))) throw new Error('--densities takes numbers above 0, with commas between them.')
  return { models: positionals.length ? [...new Set(positionals)] : Object.keys(MODELS), densities, speed: !values['no-speed'] }
}

/** A stroke of each brush across the model, every point on its surface: what the page asks the paint of while the
 *  last stroke is drawn. */
function strokesOn(input: SourceInput): Guides {
  const source = prepareSource(input), hit = new SurfaceHit(), reach = source.diagonal / 3
  const stroke = (kind: Stroke['kind'], from: number[], to: number[]): Stroke => {
    const points: number[] = []
    for (let k = 0; k <= 24; k++) {
      source.closest(...(from.map((x, c) => (x + ((to[c] - x) * k) / 24) * reach) as [number, number, number]), hit)
      points.push(hit.x, hit.y, hit.z)
    }
    return { id: kind, kind, points, radius: 10, amount: 1 }
  }
  return {
    strokes: [
      stroke('magnetism', [0, 1, 0], [0.6, 0.8, 0.2]), stroke('direction', [1, 0, 0], [0.8, 0.6, 0.2]),
      stroke('density', [0, 0, 1], [0.6, 0.2, 0.8]),
    ],
  }
}

/** Whole runs of the model, each on a session of its own that has made nothing yet; at 100% paint is asked for after
 *  every event. */
async function timeRuns(input: SourceInput): Promise<SpeedRun[]> {
  const runs: SpeedRun[] = [], strokes = strokesOn(input)
  for (const density of TIMED) {
    const session = createSession()
    try {
      await session.loadSource(input)
      runs.push(await timeRun(session, makeParams({ density }), { strokes: [] }, density === SPEED.stretchAt ? strokes : undefined))
    } finally {
      session.dispose()
    }
  }
  return runs
}

async function sweep(name: string, densities: number[], speed: boolean): Promise<ModelReport> {
  const report: ModelReport = { model: name, runs: [], invariants: [] }, model = MODELS[name], input = model.make()
  const session = createSession(), broken: { density: number; message: string }[] = [], source = prepareSource(input)
  const record = (density: number): Promise<SweepRun> => {
    const params = makeParams({ ...model.params, density })
    return recordRun(params, session.run(params, { strokes: [] }), source)
  }
  const all = model.densities ?? densities
  let at = all[0]
  try {
    report.source = await session.loadSource(input)
    if (speed && report.source.name === SPEED.name && report.source.triangles >= SPEED.triangles) report.speed = await timeRuns(input)
    for (const density of all) {
      at = density
      report.runs.push(await record(density))
    }
    const twice = report.runs.find(run => run.params.density === REPEATED) ?? report.runs[0]
    at = twice.params.density
    twice.repeatDigest = (await record(at)).digest
  } catch (error) {
    report.error = error instanceof Error ? error.stack ?? error.message : String(error)
    broken.push({ density: at, message: error instanceof Error ? error.message : String(error) })
  } finally {
    session.dispose()
  }
  if (report.source) {
    report.invariants = checkSweep({ source: report.source, runs: report.runs, broken, model: modelFacts(source), speed: report.speed })
  }
  return report
}

// ---- What is printed ---------------------------------------------------------------------------------------------

const count = (n: number): string => n.toLocaleString('en-US')
const percent = (share: number, digits = 1): string => `${(share * 100).toFixed(digits)}%`
const ms = (time: number): string => String(Math.round(time))

/** Every figure of the stats, in three tables: the cloud, the mesh, the run. */
const TABLES: [title: string, columns: [head: string, cell: (run: SweepRun) => string][]][] = [
  ['The cloud', [
    ['Density', ({ params }) => `${params.density}%`],
    ['Points', ({ stats }) => count(stats.points)],
    ['Candidates', ({ stats }) => count(stats.candidates)],
    ['Filled', ({ stats }) => count(stats.filled)],
    ['Typical edge', ({ stats }) => `${stats.typicalEdge.toFixed(3)}%`],
    ['Held', ({ stats }) => count(stats.held)],
    ['On its vertex', ({ stats }) => percent(stats.onVertex, 2)],
    ['Travel, mean', ({ stats }) => stats.travelMean.toFixed(2)],
    ['Travel, most', ({ stats }) => stats.travelMax.toFixed(2)],
    ['In a square lattice', ({ lattice }) => (lattice === null ? '-' : percent(lattice))],
    ['Off the model', ({ distMax }) => `${distMax.toPrecision(2)}%`],
  ]],
  ['The mesh', [
    ['Density', ({ params }) => `${params.density}%`],
    ['Quads', ({ stats }) => count(stats.quads)],
    ['Vertices', ({ stats }) => count(stats.vertices)],
    ['Added', ({ stats }) => `${count(stats.added)} (${percent(stats.vertices ? stats.added / stats.vertices : 0, 2)})`],
    ['Four edges', ({ stats }) => percent(stats.regular)],
    ['Mean least sine', ({ stats }) => stats.sineMean.toFixed(3)],
    ['Weak', ({ stats }) => percent(stats.weak)],
    ['Folded', ({ stats }) => count(stats.folded)],
    ['Dropped', ({ stats }) => count(stats.dropped)],
    ['Split parts', ({ stats }) => count(stats.splitParts)],
    ['Volume', ({ mesh }) => (mesh ? mesh.volume.toPrecision(5) : '-')],
  ]],
  ['The run', [
    ['Density', ({ params }) => `${params.density}%`],
    ['Ended', ({ stats }) => stats.stopped],
    ['Rounds', ({ stats }) => String(stats.passes)],
    ['Last move', ({ stats }) => `${stats.restMove.toFixed(2)}%`],
    ['Fields, ms', ({ stats }) => ms(stats.msFields)],
    ['Plan, ms', ({ stats }) => ms(stats.msPlan)],
    ['Settle, ms', ({ stats }) => ms(stats.msSettle)],
    ['Join, ms', ({ stats }) => ms(stats.msJoin)],
    ['All, ms', ({ stats }) => ms(stats.ms)],
    ['Result', ({ digest }) => digest],
  ]],
]
const MARKS = { pass: 'PASS', fail: 'FAIL', skipped: 'skip' } as const

function table(head: string[], rows: string[][]): string[] {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)))
  const row = (cells: string[]): string => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`
  return [row(head), `|${widths.map(w => '-'.repeat(w + 2)).join('|')}|`, ...rows.map(row), '']
}

function markdown(report: ModelReport): string {
  const { source } = report
  const lines = [`### ${report.model}${source ? ` (${count(source.triangles)} triangles, ${count(source.vertices)} vertices, ${
    source.closed ? 'closed' : 'open'}, prepared in ${ms(source.prepareMs)} ms)` : ''}`, '']
  if (report.speed) {
    const parts = (s: Stats): string => `fields ${ms(s.msFields)}, plan ${ms(s.msPlan)}, settle ${ms(s.msSettle)}, join ${ms(s.msJoin)}`
    lines.push('Speed, each run on a model seen for the first time:', '', ...table(
      ['Density', 'Points', 'Whole run, ms', 'Limit, ms', 'Its parts, ms', 'Longest wait for an event, ms', 'After', 'Paint answered within, ms'],
      report.speed.map(run => [
        `${run.density}%`, count(run.stats.points), ms(run.stats.ms), String(SPEED.runMs[run.density] ?? '-'), parts(run.stats),
        ms(run.stretch), run.stretchAfter, run.paintWait === null ? '-' : ms(run.paintWait),
      ])))
  }
  if (report.runs.length) {
    for (const [title, columns] of TABLES) {
      lines.push(`${title}:`, '', ...table(columns.map(([head]) => head), report.runs.map(run => columns.map(([, cell]) => cell(run)))))
    }
  }
  for (const r of report.invariants) lines.push(`- ${MARKS[r.status]} #${r.id} ${r.title}: ${r.detail}`)
  if (report.error) lines.push('', '```', report.error, '```')
  return lines.join('\n') + '\n'
}

/** Every item against every model: what holds where. */
function summary(reports: ModelReport[]): string {
  const ids = [...new Set(reports.flatMap(r => r.invariants.map(i => i.id)))]
  const rows = reports.map(report => [
    report.model, ...ids.map(id => MARKS[report.invariants.find(i => i.id === id)?.status ?? 'skipped']),
  ])
  return ['### Every item on every model', '', ...table(['Model', ...ids.map(id => `#${id}`)], rows)].join('\n')
}

async function main(): Promise<void> {
  const { models, densities, speed } = readArguments()
  const title = `## Sweep\n\nIn Node ${process.versions.node}. Density in percent of the candidates (the model's vertices and `
    + 'the filled ones), travel in sides of a cube, distances off the model and the typical edge in percent of its '
    + 'diagonal, the last move in percent of a side.\n'
  console.log(title)
  const reports: ModelReport[] = []
  for (const model of models) {
    const report = await sweep(model, densities, speed)
    reports.push(report)
    console.log(markdown(report))
  }
  const all = reports.flatMap(r => r.invariants), broken = reports.filter(r => r.error)
  const number = (status: InvariantResult['status']): number => all.filter(r => r.status === status).length
  const failed = reports.flatMap(r => r.invariants.filter(i => i.status === 'fail').map(i => `#${i.id} on ${r.model}`))
  const total = `${summary(reports)}\nItems: ${number('pass')} pass, ${number('fail')} fail, ${number('skipped')} skipped.${
    failed.length ? ` Failed: ${failed.join(', ')}.` : ''}${broken.length ? ` Broke off: ${broken.map(r => r.model).join(', ')}.` : ''}\n`
  console.log(total)

  const out = new URL('../bench/out/', import.meta.url)
  mkdirSync(out, { recursive: true })
  writeFileSync(new URL('sweep.md', out), [title, ...reports.map(markdown), total].join('\n'))
  writeFileSync(new URL('sweep.json', out), JSON.stringify({ densities, reports }, null, 2))
  console.log(`Written: ${fileURLToPath(new URL('sweep', out))}.md and .json`)
  if (broken.length) process.exitCode = 1
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
