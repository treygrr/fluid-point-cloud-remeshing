// What the panels say, without a browser: the brushes and their lines, the results in their groups with units and
// warnings, and that the panels ask the store only for what the design names.
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ZERO_STATS } from '../../engine/defaults'
import type { PaintKind, SourceInfo, Stats, Stroke } from '../../engine/types'
import { count, milliseconds, percent, ratio } from '../format'
import {
  BRUSHES, BRUSH_RADIUS, BRUSH_STRENGTH, MIRRORS, MIRROR_CLOUD_HELP, NO_BRUSH_LINE, POINT_LINES, POINT_MODE_LINE,
  TAKE_AWAY_KEYS, brushLine,
  brushOf, setCounts, strokeCounts,
} from '../panels/brushes'
import { NONE, meshStats, modelLines, resultSections } from '../panels/results'
import { BRUSH_LIMITS } from '../store'
import { BRUSHES as TOOL_BRUSHES } from '../tools/brush'
import { PAINT_COLOURS } from '../viewport/paintOverlay'
import type { ResultLine, ResultSection } from '../panels/results'

/** A finished run of the tube with its gaps filled, in round figures. */
const DONE: Stats = {
  points: 15130, distMax: 0.0000004, passes: 31, ms: 3270, stopped: 'settled',
  candidates: 50432, filled: 40704, typicalEdge: 0.612, held: 12, restMove: 0.43, travelMean: 0.834, travelMax: 2.61,
  onVertex: 0.032,
  vertices: 15251, added: 121, dropped: 3, quads: 15249, regular: 0.9213, sineMean: 0.9434, weak: 0.021, folded: 0,
  splitParts: 0,
  msFields: 812, msPlan: 640, msSettle: 1310, msJoin: 455,
}
/** The same run while its passes still come in: the cloud moves, and there is no mesh yet. */
const STREAMING: Stats = {
  ...DONE, passes: 9, ms: 1500, restMove: 12, vertices: 0, added: 0, dropped: 0, quads: 0, regular: 0, sineMean: 0,
  weak: 0, folded: 0, splitParts: 0, msJoin: 0,
}
const SOURCE: SourceInfo = {
  name: 'tube', triangles: 19456, vertices: 9728, bboxMin: [0, 0, 0], bboxMax: [1, 1, 6], diagonal: 6.16, area: 24.5,
  closed: true, boundaryEdges: 0, components: 1, prepareMs: 41,
}

const section = (sections: ResultSection[], title: string): ResultSection => {
  const found = sections.find(s => s.title === title)
  if (!found) throw new Error(`There is no group ${title}.`)
  return found
}
const line = (sections: ResultSection[], title: string, label: string): ResultLine => {
  const found = section(sections, title).lines.find(l => l.label === label)
  if (!found) throw new Error(`There is no line ${label} under ${title}.`)
  return found
}
const warned = (sections: ResultSection[]): string[] =>
  sections.flatMap(s => s.lines.filter(l => l.warn).map(l => l.label))

describe('the brush panel', () => {
  it('has the brushes, two of them for density, each in its colour and with its key', () => {
    expect(BRUSHES.map(b => [b.id, b.label, b.color, b.key])).toEqual([
      ['density', 'Higher Density', '#35c46a', 'd'],
      ['density-lower', 'Lower Density', '#ff5470', 's'],
      ['merge', 'Merge Points', '#ffd23f', 'g'],
      ['magnetism', 'Magnetism', '#4aa3ff', 'm'],
      ['direction', 'Direction', '#c77dff', 'f'],
    ])
    for (const brush of BRUSHES) expect(brushOf(brush.id)).toBe(brush)
    expect(brushOf(null)).toBeNull()
  })

  it('is the brush of the bar, of the store and of the paint on the model: one name, key, colour and set of limits', () => {
    expect(Object.keys(TOOL_BRUSHES)).toEqual(BRUSHES.map(b => b.id))
    for (const brush of BRUSHES) {
      const tool = TOOL_BRUSHES[brush.id]
      expect([tool.kind, tool.label, tool.shortcut, tool.colour]).toEqual([brush.kind, brush.label, brush.key, brush.color])
      // The paint that a brush lays is in the colour of its button.
      expect(`#${PAINT_COLOURS[brush.kind][tool.lowers ? 'taken' : 'added'].toString(16).padStart(6, '0')}`).toBe(brush.color)
    }
    for (const [control, limits] of [[BRUSH_RADIUS, BRUSH_LIMITS.radius], [BRUSH_STRENGTH, BRUSH_LIMITS.strength]] as const) {
      expect([control.min, control.max, control.initial]).toEqual([limits.min, limits.max, limits.default])
      expect(control.step).toBeGreaterThan(0)
      expect(control.step).toBeLessThanOrEqual(limits.min)
    }
  })

  it('says in one line what the selected brush does, and how to take away', () => {
    expect(TAKE_AWAY_KEYS).toBe('Ctrl, Cmd or Alt')
    for (const brush of BRUSHES) {
      const text = brushLine(brush.id)
      expect(text, brush.kind).toBe(brush.line)
      expect(text, brush.kind).toContain(`Hold ${TAKE_AWAY_KEYS} to `)
      expect(text, brush.kind).not.toContain('\n')
      expect(text.length, brush.kind).toBeLessThanOrEqual(200)
    }
    expect(brushLine('density')).toMatch(/^Paints more points/)
    expect(brushLine('density-lower')).toMatch(/^Paints fewer points/)
    expect(brushLine('direction')).toContain('rows run the way of the stroke')
    expect(brushLine('direction')).toContain('erase painted direction')
    const lines = new Set([...BRUSHES.map(b => b.line), NO_BRUSH_LINE])
    expect(lines.size).toBe(6)
  })

  it('says plainly that taking magnetism away erases', () => {
    const text = brushLine('magnetism')
    expect(text).toContain('sticky')
    expect(text).toContain('to take away: that erases painted magnetism')
    expect(text).toContain('next to nothing')
  })

  it('says that without a brush the mouse turns the view', () => {
    expect(brushLine(null)).toBe(NO_BRUSH_LINE)
    expect(NO_BRUSH_LINE).toContain('the mouse turns the view')
  })

  it('offers the radius from 0.1 to 25 percent and the strength from 0.05 to 1, starting at 4 and 0.5', () => {
    expect(BRUSH_RADIUS).toMatchObject({ min: 0.1, max: 25, initial: 4 })
    expect(BRUSH_STRENGTH).toMatchObject({ min: 0.05, max: 1, initial: 0.5 })
  })

  it('counts the strokes of each brush', () => {
    const stroke = (kind: PaintKind, id: string): Stroke => ({ id, kind, points: [0, 0, 0], radius: 4, amount: 0.5 })
    expect(strokeCounts([])).toEqual({ density: 0, 'density-lower': 0, merge: 0, magnetism: 0, direction: 0 })
    expect(strokeCounts([stroke('density', 'a'), stroke('direction', 'b'), stroke('density', 'c')]))
      .toEqual({ density: 2, 'density-lower': 0, merge: 0, magnetism: 0, direction: 1 })
  })

  it('counts what is set on single vertices apart from the strokes', () => {
    const stroke = (kind: PaintKind, id: string, single = false): Stroke =>
      ({ id, kind, points: [0, 0, 0], radius: single ? 0 : 4, amount: 0.5, ...(single ? { single } : {}) })
    const all = [stroke('density', 'a'), stroke('density', 'b', true), stroke('magnetism', 'c', true), stroke('density', 'd', true)]
    expect(strokeCounts(all)).toEqual({ density: 1, 'density-lower': 0, merge: 0, magnetism: 0, direction: 0 })
    expect(setCounts(all)).toEqual({ density: 2, 'density-lower': 0, merge: 0, magnetism: 1, direction: 0 })
  })

  it('offers the radius on a slider that has room for the narrow brushes', () => {
    expect(BRUSH_RADIUS.step).toBeLessThanOrEqual(0.1)
    const text = readFileSync(fileURLToPath(new URL('../panels/BrushPanel.vue', import.meta.url)), 'utf8')
    expect(text).toMatch(/label="Radius"[^>]*\blog\b/)
  })

  it('has a switch for each mirror, and says where its plane is', () => {
    expect(MIRRORS.map(mirror => [mirror.axis, mirror.label])).toEqual([['x', 'X'], ['y', 'Y'], ['z', 'Z']])
    for (const mirror of MIRRORS) expect(mirror.help).toContain('through the middle of the model')
    const text = readFileSync(fileURLToPath(new URL('../panels/BrushPanel.vue', import.meta.url)), 'utf8')
    expect(text).toContain(':data-symmetry="mirror.axis"')
    expect(text).toContain(':aria-pressed="store.symmetry[mirror.axis]"')
    expect(text).toContain('store.setSymmetry(')
  })

  it('has a switch that makes the cloud itself symmetric, beside the mirrors', () => {
    const text = readFileSync(fileURLToPath(new URL('../panels/BrushPanel.vue', import.meta.url)), 'utf8')
    expect(text).toContain('data-symmetry="cloud"')
    expect(text).toContain(':aria-pressed="store.mirrorCloud"')
    expect(text).toContain('store.setMirrorCloud(!store.mirrorCloud)')
    expect(MIRROR_CLOUD_HELP).toContain('cloud itself symmetric')
    expect(MIRROR_CLOUD_HELP).toContain('mirror images')
  })

  it('says with the point edit in the hand that a click selects a point of the cloud', () => {
    expect(brushLine(null, true)).toBe(POINT_MODE_LINE)
    expect(POINT_MODE_LINE).toContain('selects a point of the cloud')
    expect(brushLine('density', true)).toBe(brushOf('density')!.line)
    expect(brushLine(null, false)).toBe(NO_BRUSH_LINE)
  })
})

describe('the point edit panel', () => {
  const text = readFileSync(fileURLToPath(new URL('../panels/PointPanel.vue', import.meta.url)), 'utf8')

  it('says what each value means for the one point, in the words of the method', () => {
    expect(POINT_LINES.off).toContain('one point of the cloud, a square on the model')
    expect(POINT_LINES.none).toContain('Click a square')
    expect(POINT_LINES.none).toContain('kept on the vertex that it starts on')
    expect(POINT_LINES.noCloud).toContain('run, then click a square')
    expect(POINT_LINES.density).toContain('this point always starts on its vertex and stays on it')
    expect(POINT_LINES.magnetism).toContain('stays on the vertex that it starts on')
    expect(POINT_LINES.direction).toContain('rows')
  })

  it('names the tool for what it selects, and says of the selected point which vertex it starts on', () => {
    expect(text).toContain('Select a Point')
    expect(text).not.toContain('Select a Vertex')
    expect(text).toContain('starts on vertex {{ count(store.point.vertex + 1) }}')
    expect(text).toContain('data-point="mirrored"')
    expect(text).toContain('POINT_LINES.noCloud')
  })

  it('has a slider, a field, a reset and a light for each of the three values, and an angle for the direction', () => {
    for (const hook of ['data-point="tool"', 'data-point="vertex"', 'data-point="starts"', 'data-role="point-line"']) {
      expect(text, hook).toContain(hook)
    }
    for (const hook of ['data-point-show', 'data-point-slider', 'data-point-value', 'data-point-reset', 'data-point-set']) {
      expect(text, hook).toContain(hook)
    }
    expect(text).toContain("field: 'angle'")
    // Its rows are the three kinds of paint, in the colours of their brushes; density is one value, up and down.
    expect(text).toContain("import { BRUSHES as TOOLS } from '../tools/brush'")
    expect(text).toContain("kind: 'density', label: 'Density'")
    for (const kind of ['magnetism', 'direction']) expect(text).toContain(`TOOLS.${kind}.label`)
    expect(text).toContain('TOOLS[row.kind].colour')
  })

  it('shows a value while it is dragged and sets it when it is let go: one step for one drag', () => {
    expect(text).toMatch(/type="range"[^>]*@input="onSlide\(row, \$event\)"[^>]*@change="commit\(row\)"/)
    // The slide shows, the release sets: in that order in the file, each in its own function.
    const at = ['function onSlide', 'store.draftPoint(', 'function commit', 'store.setPoint(', 'function onType']
      .map(part => text.indexOf(part))
    expect(at.every(index => index >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    for (const member of ['draftPoint', 'setPoint', 'resetPoint', 'showPointKind', 'pointValues', 'pointStarts', 'pointAngle']) {
      expect(text, member).toContain(`store.${member}`)
    }
  })
})

describe('the results panel', () => {
  it('has the groups Cloud, Mesh and Run with their lines', () => {
    const sections = resultSections(DONE, DONE, false)
    expect(sections.map(s => s.title)).toEqual(['Cloud', 'Mesh', 'Run'])
    expect(section(sections, 'Cloud').lines.map(l => l.label)).toEqual([
      'Points', 'Candidates', 'Filled into gaps', 'Held', 'On its vertex', 'Travel', 'Travel, furthest',
      'Off the surface',
    ])
    expect(section(sections, 'Mesh').lines.map(l => l.label)).toEqual([
      'Quads', 'Vertices', 'Added', 'Dropped', 'Regular', 'Squareness', 'Weak', 'Folded', 'Split parts',
    ])
    expect(section(sections, 'Run').lines.map(l => l.label)).toEqual([
      'Ended', 'Passes', 'Simulated', 'Last move', 'Time', 'Preparing', 'Planning rows', 'Settling',
      'Joining into quads',
    ])
  })

  it('shows every field of Stats: a change of any one changes a line', () => {
    const shown = (stats: Stats): string =>
      JSON.stringify([resultSections(stats, stats, false), modelLines(SOURCE, stats)])
    const before = shown(DONE)
    expect(Object.keys(DONE).sort()).toEqual(Object.keys(ZERO_STATS).sort())
    for (const key of Object.keys(ZERO_STATS) as (keyof Stats)[]) {
      const changed = key === 'stopped' ? { ...DONE, stopped: 'maxPasses' as const }
        : { ...DONE, [key]: (DONE[key] as number) * 0.5 + 0.25 }
      expect(shown(changed), key).not.toBe(before)
    }
  })

  it('gives every figure its unit', () => {
    const sections = resultSections(DONE, DONE, false)
    const value = (title: string, label: string): string => line(sections, title, label).value
    expect(value('Cloud', 'Points')).toBe('15,130')
    expect(value('Cloud', 'Candidates')).toBe('50,432')
    expect(value('Cloud', 'Filled into gaps')).toBe('40,704')
    expect(value('Cloud', 'Held')).toBe('12')
    expect(value('Cloud', 'On its vertex')).toBe('3.2 %')
    expect(value('Cloud', 'Travel')).toBe('0.83 sides')
    expect(value('Cloud', 'Travel, furthest')).toBe('2.61 sides')
    expect(value('Cloud', 'Off the surface')).toBe('< 0.00001 % of size')
    expect(value('Mesh', 'Quads')).toBe('15,249')
    expect(value('Mesh', 'Vertices')).toBe('15,251')
    expect(value('Mesh', 'Added')).toBe('121 (0.8 %)')
    expect(value('Mesh', 'Dropped')).toBe('3')
    expect(value('Mesh', 'Regular')).toBe('92.1 %')
    expect(value('Mesh', 'Squareness')).toBe('0.943')
    expect(value('Mesh', 'Weak')).toBe('2.1 %')
    expect(value('Mesh', 'Folded')).toBe('0')
    expect(value('Mesh', 'Split parts')).toBe('0')
    expect(value('Run', 'Ended')).toBe('At rest')
    expect(value('Run', 'Passes')).toBe('31')
    expect(value('Run', 'Last move')).toBe('0.430 % of a side')
    expect(value('Run', 'Time')).toBe('3.27 s')
    expect(value('Run', 'Preparing')).toBe('812 ms')
    expect(value('Run', 'Planning rows')).toBe('640 ms')
    expect(value('Run', 'Settling')).toBe('1.31 s')
    expect(value('Run', 'Joining into quads')).toBe('455 ms')
    const model = modelLines(SOURCE, DONE)
    expect(model.map(l => `${l.label}: ${l.value}`)).toEqual([
      'Triangles: 19,456', 'Vertices: 9,728', 'Size (diagonal): 6.16', 'Surface area: 24.5',
      'Typical edge: 0.612 % of size', 'Open edges: None, closed', 'Parts: 1', 'Prepared in: 41.0 ms',
    ])
  })

  it('warns of folded quads, of split parts and of a run that did not settle, and of nothing else', () => {
    expect(warned(resultSections(DONE, DONE, false))).toEqual([])
    expect(warned(resultSections(ZERO_STATS, null, false))).toEqual([])
    const folded = { ...DONE, folded: 2 }, split = { ...DONE, splitParts: 1 }
    expect(warned(resultSections(folded, folded, false))).toEqual(['Folded'])
    expect(warned(resultSections(split, split, false))).toEqual(['Split parts'])
    const limit: Stats = { ...DONE, stopped: 'maxPasses' }
    expect(warned(resultSections(limit, limit, false))).toEqual(['Ended'])
    expect(line(resultSections(limit, limit, false), 'Run', 'Ended').value).toBe('Pass limit reached')
    const cancelled: Stats = { ...STREAMING, stopped: 'cancelled' }
    expect(warned(resultSections(cancelled, null, false))).toEqual(['Ended'])
    expect(line(resultSections(cancelled, null, false), 'Run', 'Ended').value).toBe('Cancelled')
    const all: Stats = { ...DONE, folded: 1, splitParts: 3, stopped: 'maxPasses' }
    expect(warned(resultSections(all, all, false))).toEqual(['Folded', 'Split parts', 'Ended'])
  })

  it('does not say how a run ended while it runs', () => {
    const sections = resultSections({ ...STREAMING, stopped: 'maxPasses' }, null, true)
    expect(line(sections, 'Run', 'Ended')).toMatchObject({ value: NONE, warn: false })
    expect(line(sections, 'Run', 'Passes').value).toBe('9')
    expect(warned(sections)).toEqual([])
  })

  it('shows the same lines with a dash before there is a result', () => {
    const empty = resultSections(null, null, false), full = resultSections(DONE, DONE, false)
    expect(empty.map(s => s.lines.map(l => l.label))).toEqual(full.map(s => s.lines.map(l => l.label)))
    for (const item of empty.flatMap(s => s.lines)) expect(item, item.label).toMatchObject({ value: NONE, warn: false })
    for (const item of modelLines(null, null)) expect(item.value, item.label).toBe(NONE)
    expect(modelLines(SOURCE, null).find(l => l.label === 'Typical edge')?.value).toBe(NONE)
  })

  it('keeps the mesh of the last result while a new run streams, and says so', () => {
    const earlier: Stats = { ...DONE, quads: 9000, folded: 4 }
    expect(meshStats(STREAMING, earlier)).toBe(earlier)
    const streaming = resultSections(STREAMING, earlier, true)
    expect(section(streaming, 'Mesh').note).toBe('of the last result')
    expect(line(streaming, 'Mesh', 'Quads').value).toBe('9,000')
    expect(line(streaming, 'Mesh', 'Folded')).toMatchObject({ value: '4', warn: true })
    expect(line(streaming, 'Cloud', 'Points').value).toBe('15,130')       // the cloud is that of the new run
    expect(line(streaming, 'Run', 'Passes').value).toBe('9')

    expect(meshStats(DONE, earlier)).toBe(DONE)                           // the new run has quads of its own
    const done = resultSections(DONE, DONE, false)
    expect(section(done, 'Mesh').note).toBeUndefined()
    expect(line(done, 'Mesh', 'Quads').value).toBe('15,249')

    const first = resultSections(STREAMING, null, true)                   // the first run of a model: no mesh yet
    expect(section(first, 'Mesh').note).toBeUndefined()
    for (const item of section(first, 'Mesh').lines) expect(item.value, item.label).toBe(NONE)
  })
})

describe('numbers', () => {
  it('writes shares in percent', () => {
    expect(percent(0)).toBe('0 %')
    expect(percent(1)).toBe('100 %')
    expect(percent(0.9213)).toBe('92.1 %')
    expect(percent(0.0003)).toBe('< 0.1 %')
    expect(percent(0.9999)).toBe('> 99.9 %')
    expect(percent(NaN)).toBe('n/a')
  })

  it('writes small figures with the decimals asked for', () => {
    expect(ratio(0)).toBe('0')
    expect(ratio(0.834)).toBe('0.83')
    expect(ratio(0.9434, 3)).toBe('0.943')
    expect(ratio(Infinity)).toBe('n/a')
    expect(count(12289)).toBe('12,289')
    expect(milliseconds(2400)).toBe('2.40 s')
  })
})

describe('the panels and the store', () => {
  // What the design names for the store (SPEC 3.7), and what the store had before it.
  const NAMED = [
    'start', 'result', 'resultStats', 'tool', 'brushTool', 'clearBrush', 'brush', 'setTool', 'setBrush', 'addStroke', 'undo', 'redo', 'canUndo',
    'canRedo', 'clearStrokes', 'paintSurface', 'paintValues', 'paintSettled',
    // Symmetry and the point edit (DESIGN 3.7).
    'symmetry', 'setSymmetry', 'mirror', 'mirrorCloud', 'setMirrorCloud', 'pointMode', 'pointKind', 'point',
    'pointValues', 'pointAngle', 'pointStarts', 'pointMirrored',
    'draftPoint', 'setPoint', 'resetPoint', 'showPointKind',
  ]
  const BEFORE = [
    'source', 'sourceMesh', 'status', 'error', 'progress', 'snapshot', 'stats', 'params', 'autoRun', 'strokes',
    'setParams', 'resetParams', 'setStrokes', 'run', 'runQuietly', 'cancel', 'loadFiles', 'loadSample', 'exportObj',
    'dismissError',
  ]
  const ui = fileURLToPath(new URL('../', import.meta.url))
  const files = [
    ...readdirSync(`${ui}panels`).map(name => `${ui}panels/${name}`), `${ui}TopBar.vue`, `${ui}../App.vue`,
  ]

  it('the panels ask the store only for what the design names', () => {
    const allowed = new Set([...NAMED, ...BEFORE])
    let uses = 0
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const [, member] of text.matchAll(/\bstore\.(\w+)/g)) {
        uses++
        expect(allowed.has(member), `${file} reads store.${member}`).toBe(true)
      }
      // The view store has one member, and the store module is asked for nothing else.
      for (const [, names] of text.matchAll(/import \{([^}]+)\} from '[./]*\/store'/g)) {
        for (const name of names.split(',').map(n => n.trim())) {
          expect(['useAppStore', 'useViewStore'], `${file} imports ${name}`).toContain(name)
        }
      }
    }
    expect(uses).toBeGreaterThan(20)
  })

  it('the brush panel selects, sets, steps and clears through the store', () => {
    const text = readFileSync(`${ui}panels/BrushPanel.vue`, 'utf8')
    for (const member of ['setTool', 'brush', 'setBrush', 'undo', 'redo', 'canUndo', 'canRedo', 'clearStrokes', 'brushTool', 'clearBrush']) {
      expect(text, member).toMatch(new RegExp(`\\bstore\\.${member}\\b`))
    }
  })

  it('the view switches are those of the original mesh, of the fluid mesh, and of what lies over both', () => {
    const text = readFileSync(`${ui}panels/ViewPanel.vue`, 'utf8')
    const keys = [...text.matchAll(/key: '(\w+)', label: '([^']+)'/g)].map(m => [m[1], m[2]])
    expect(keys).toEqual([
      ['source', 'Faces'], ['sourceEdges', 'Edges'], ['sourceSmooth', 'Smooth'],
      ['quads', 'Faces'], ['edges', 'Edges'], ['smooth', 'Smooth'], ['kept', 'Last Result'], ['cloud', 'Cubes'],
      ['cubesWhenDone', 'Cubes When Done'], ['paint', 'Paint'], ['seams', 'Seams and Flow'], ['mirror', 'Mirror Planes'],
    ])
    expect(text).toMatch(/title: 'Original Mesh', all: 'original'/)
    expect(text).toMatch(/title: 'Fluid Mesh', all: 'fluid'/)
    // They drop down from the bar of the viewport.
    expect(readFileSync(`${ui}panels/ViewMenu.vue`, 'utf8')).toContain('<ViewPanel />')
    expect(readFileSync(`${ui}viewport/ViewportPane.vue`, 'utf8')).toContain('<ViewMenu />')
  })
})
