// Which views the viewport shows, and where: one alone, or several side by side, as deep as they are split.
export type ViewName = 'base' | 'fluid' | 'mesh' | 'baked'
export const VIEWS: readonly { view: ViewName; label: string; help: string; empty: string }[] = [
  { view: 'base', label: 'Base', help: 'The model as it was opened.', empty: '' },
  { view: 'fluid', label: 'Fluid', help: 'The bubbles on the model.', empty: 'Nothing here yet. Press Simulate.' },
  { view: 'mesh', label: 'Retopologized', help: 'The new mesh of quads.', empty: 'Nothing here yet. Press Rebuild Mesh once the fluid is at rest.' },
  { view: 'baked', label: 'Baked', help: 'The new mesh with the baked maps.', empty: 'Nothing here yet. Press Bake Maps once the mesh is rebuilt.' },
]
export const labelOf = (view: ViewName): string => VIEWS.find(v => v.view === view)!.label

/** `row`: a on the left and b on the right; `column`: a above b. `share`: how much of the room a has. */
export type Layout = { view: ViewName } | { way: 'row' | 'column'; share: number; a: Layout; b: Layout }
export type Zone = 'middle' | 'left' | 'right' | 'top' | 'bottom'
/** Parts of the viewport, from 0 to 1. */
export interface Box { x: number; y: number; w: number; h: number }
export interface Pane extends Box { view: ViewName }
/** The line between two parts of a split. `path`: a and b on the way to the split; `room`: where the split is. */
export interface Divider extends Box { path: string; way: 'row' | 'column'; room: Box }

const FULL: Box = { x: 0, y: 0, w: 1, h: 1 }
const LEAST = 0.12

export const GRID: Layout = {
  way: 'column', share: 0.5,
  a: { way: 'row', share: 0.5, a: { view: 'base' }, b: { view: 'fluid' } }, b: { way: 'row', share: 0.5, a: { view: 'mesh' }, b: { view: 'baked' } },
}

export function panesOf(layout: Layout, box: Box = FULL): Pane[] {
  if ('view' in layout) return [{ ...box, view: layout.view }]
  const [a, b] = halves(layout, box)
  return [...panesOf(layout.a, a), ...panesOf(layout.b, b)]
}

export function dividersOf(layout: Layout, box: Box = FULL, path = ''): Divider[] {
  if ('view' in layout) return []
  const [a, b] = halves(layout, box), row = layout.way === 'row'
  return [
    { path, way: layout.way, room: box, ...(row ? { x: b.x, y: box.y, w: 0, h: box.h } : { x: box.x, y: b.y, w: box.w, h: 0 }) },
    ...dividersOf(layout.a, a, `${path}a`), ...dividersOf(layout.b, b, `${path}b`),
  ]
}

function halves({ way, share }: { way: 'row' | 'column'; share: number }, { x, y, w, h }: Box): [Box, Box] {
  return way === 'row'
    ? [{ x, y, w: w * share, h }, { x: x + w * share, y, w: w * (1 - share), h }]
    : [{ x, y, w, h: h * share }, { x, y: y + h * share, w, h: h * (1 - share) }]
}

/** Without a view: what was beside it takes its room. Null when it was the only one. */
export function without(layout: Layout, view: ViewName): Layout | null {
  if ('view' in layout) return layout.view === view ? null : layout
  const a = without(layout.a, view), b = without(layout.b, view)
  return a && b ? { ...layout, a, b } : a ?? b
}

const replaced = (layout: Layout, change: (view: ViewName) => Layout): Layout =>
  'view' in layout ? change(layout.view) : { ...layout, a: replaced(layout.a, change), b: replaced(layout.b, change) }

/** Puts a view into a pane, or beside it. One that is shown already moves, or changes places with the other. */
export function docked(layout: Layout, view: ViewName, target: ViewName, zone: Zone): Layout {
  if (view === target) return layout
  if (zone === 'middle') return replaced(layout, v => ({ view: v === target ? view : v === view ? target : v }))
  const rest = without(layout, view) ?? layout, first = zone === 'left' || zone === 'top'
  const way = zone === 'left' || zone === 'right' ? 'row' : 'column'
  return replaced(rest, v => (v !== target ? { view: v } : { way, share: 0.5, a: { view: first ? view : v }, b: { view: first ? v : view } }))
}

export function shared(layout: Layout, path: string, share: number): Layout {
  if ('view' in layout) return layout
  if (path === '') return { ...layout, share: Math.min(1 - LEAST, Math.max(LEAST, share)) }
  const side = path[0] as 'a' | 'b'
  return { ...layout, [side]: shared(layout[side], path.slice(1), share) }
}

/** What was stored, if it is a layout: every view at most once. */
export function readLayout(value: unknown): Layout | null {
  const seen = new Set<string>()
  const read = (v: unknown): Layout | null => {
    if (typeof v !== 'object' || v === null) return null
    const { view, way, share, a, b } = v as Record<string, unknown>
    if (view !== undefined) {
      if (seen.has(String(view)) || !VIEWS.some(known => known.view === view)) return null
      seen.add(String(view))
      return { view: view as ViewName }
    }
    const first = read(a), second = read(b)
    if (!first || !second || (way !== 'row' && way !== 'column') || typeof share !== 'number' || !(share > 0 && share < 1)) return null
    return { way, share, a: first, b: second }
  }
  return read(value)
}
