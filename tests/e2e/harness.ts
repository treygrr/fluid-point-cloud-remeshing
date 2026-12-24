// The browser test harness: starts the app with Vite, drives it in the installed Google Chrome (headless, a fresh
// profile) through window.__app (src/ui/testHooks.ts), and fails a test on any error the page reports.
// It knows the hooks and the worker protocol, never the app's markup, except that there is a canvas.
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright-core'
import { createServer, type ViteDevServer } from 'vite'
import type { PaintKind, Params, SourceInfo, Stats, Stroke, Vec3 } from '../../src/engine/types'
import type { TestHooks } from '../../src/ui/testHooks'
import type { FromWorker } from '../../src/worker/protocol'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const OUT = fileURLToPath(new URL('./out/', import.meta.url))
const FIRST_PORT = 5282                     // the next free one is taken when it is in use

export type PageState = ReturnType<TestHooks['state']>
export type PageHit = NonNullable<ReturnType<TestHooks['pick']>>
export type ShownPaint = NonNullable<ReturnType<NonNullable<TestHooks['paintShown']>>>
export type PagePointEdit = NonNullable<ReturnType<NonNullable<TestHooks['point']>>>
export type PointDrawn = ReturnType<NonNullable<TestHooks['pointDrawn']>>
/** A snapshot message as it arrived from the worker. */
export interface SeenSnapshot { id: number; pass: number; final: boolean; points: number }
/** A place on the page, in the pixels that the mouse is moved in. */
export interface PagePoint { x: number; y: number }
/** A snapshot that the page holds, brought over to the test. `digest` covers all six of its arrays: two snapshots
 *  have the same one only when they are equal bit for bit (as digest() of src/engine/invariants.ts). */
export interface HeldSnapshot { points: Float32Array; kinds: Uint8Array; quads: Uint32Array; digest: string }

/** The rows of `points`, xyz each, as texts: two rows have the same text only when they are equal bit for bit. */
export function rowsOf(points: Float32Array): string[] {
  const rows: string[] = []
  for (let i = 0; i < points.length; i += 3) rows.push(points.subarray(i, i + 3).join())
  return rows
}

export interface App {
  url: string
  /** Opens the app in a new page, waits until it is ready, runs `test`, and closes the page. Fails when `test` does,
   *  or when the page reported an error at any time; a screenshot of a failure goes to tests/e2e/out. */
  open(name: string, test: (page: AppPage) => Promise<void>): Promise<void>
  stop(): Promise<void>
}

/** `root` is for trying the harness out on another page than the app (harness.e2e.ts). */
export async function startApp(root = ROOT): Promise<App> {
  let server: ViteDevServer | null = null
  let browser: Browser | null = null
  const stop = async (): Promise<void> => {
    await Promise.allSettled([browser?.close(), server?.close()])
    browser = server = null
  }
  try {
    // In-process: Vite refuses a second dev server for one project when it is started from the command line.
    server = await createServer({
      root,
      logLevel: 'error',
      // Its own cache, and every import found beforehand: a dependency found late would reload the page in a test.
      // E2E_ID gives a run a cache to itself, so that two runs at the same time do not write into one.
      cacheDir: fileURLToPath(new URL(
        `../../node_modules/.vite-e2e${process.env.E2E_ID ? `-${process.env.E2E_ID}` : ''}${root === ROOT ? '' : '-fixture'}`,
        import.meta.url)),
      optimizeDeps: { entries: ['index.html', 'src/**/*.{ts,vue}'] },
      // No watching: a file saved by someone during a test does not touch the page.
      server: { host: '127.0.0.1', port: FIRST_PORT, strictPort: false, hmr: false, watch: null, open: false },
    })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('Vite did not give an address.')
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    const running = browser
    return { url, stop, open: (name, test) => openPage(running, url, name, test) }
  } catch (error) {
    await stop()
    throw error
  }
}

async function openPage(
  browser: Browser, url: string, name: string, test: (page: AppPage) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', m => {
    if (m.type() === 'error') errors.push(`console: ${m.text()} (${m.location().url})`)
  })
  page.on('pageerror', e => errors.push(`page: ${e.stack ?? e.message}`))
  page.on('crash', () => errors.push('page: crashed'))
  await page.addInitScript(recordSnapshots)
  const app = new AppPage(page)
  let failure: unknown = null
  try {
    await page.goto(url)
    await app.ready()
    await test(app)
    await app.settle()                      // errors of the last frame
  } catch (error) {
    failure = error
  }
  if (failure !== null || errors.length) await app.screenshot(`${name}-failed`).catch(() => {})
  await context.close()
  if (errors.length) {
    const first = failure === null ? '' : `${failure instanceof Error ? failure.message : String(failure)}\n`
    throw new Error(`${first}The page reported errors:\n${errors.join('\n')}`, { cause: failure ?? undefined })
  }
  if (failure !== null) throw failure
}

declare global {
  interface Window { __seenSnapshots?: SeenSnapshot[] }
}

/** Runs in the page before the app: writes down every snapshot message that a worker sends. */
function recordSnapshots(): void {
  const seen: SeenSnapshot[] = window.__seenSnapshots = []
  window.Worker = class extends Worker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options)
      this.addEventListener('message', (event: MessageEvent<FromWorker>) => {
        const m = event.data
        if (m?.type === 'snapshot') seen.push({ id: m.id, pass: m.pass, final: m.final, points: m.stats.points })
      })
    }
  }
}

export class AppPage {
  constructor(readonly page: Page) {}

  async ready(timeout = 30_000): Promise<void> {
    await this.page.waitForFunction(() => window.__app !== undefined, undefined, { timeout }).catch(() => {
      throw new Error(`window.__app did not appear within ${timeout / 1000} s.`)
    })
    await this.page.evaluate(() => window.__app!.ready())
  }

  loadSample(name: string): Promise<SourceInfo> {
    return this.page.evaluate(async n => ({ ...await window.__app!.loadSample(n) }), name)
  }

  setParams(partial: Partial<Params>): Promise<void> {
    return this.page.evaluate(p => window.__app!.setParams(p), partial)
  }

  /** Runs with the settings and strokes as they are, and gives the final stats. */
  run(): Promise<Stats> {
    return this.page.evaluate(async () => ({ ...await window.__app!.run() }))
  }

  state(): Promise<PageState> {
    return this.page.evaluate(() => ({ ...window.__app!.state() }))
  }

  /** Asks for the state again and again until it is as wanted. */
  async waitFor(wanted: (state: PageState) => boolean, what: string, timeout = 30_000): Promise<PageState> {
    const end = Date.now() + timeout
    for (;;) {
      const state = await this.state()
      if (wanted(state)) return state
      if (Date.now() > end) {
        throw new Error(`Waited ${timeout / 1000} s for ${what}; the state is ${JSON.stringify(state)}`)
      }
      await this.page.waitForTimeout(50)
    }
  }

  /** The snapshots that have arrived from workers since the page was opened. */
  snapshots(): Promise<SeenSnapshot[]> {
    return this.page.evaluate(() => window.__seenSnapshots ?? [])
  }

  /** Does `act` and waits for the run that it starts by itself to end: gives the final stats of that run. Fails when
   *  no run comes of it. Call it while no run is going. */
  async runAfter(act: () => Promise<unknown>, what: string, timeout = 60_000): Promise<Stats> {
    const before = (await this.snapshots()).at(-1)?.id ?? 0        // a later run has a higher id
    await act()
    const end = Date.now() + timeout
    for (;;) {
      const { state, last } = await this.page.evaluate(() => ({
        state: { ...window.__app!.state() }, last: window.__seenSnapshots?.at(-1),
      }))
      if (state.status === 'error') throw new Error(`${what} failed: ${state.error}`)
      if (state.status === 'done' && state.stats && last?.final && last.id > before) return state.stats
      if (Date.now() > end) {
        throw new Error(`Waited ${timeout / 1000} s for ${what}; the state is ${JSON.stringify(state)}`)
      }
      await this.page.waitForTimeout(50)
    }
  }

  /** Where a point of the model is on the page, in the pixels that the mouse is moved in. */
  project(point: Vec3): Promise<PagePoint> {
    return this.page.evaluate(p => window.__app!.project(p), point)
  }

  /** The surface of the model under a place on the page. */
  pick(x: number, y: number): Promise<PageHit | null> {
    return this.page.evaluate(([px, py]) => window.__app!.pick(px, py), [x, y] as const)
  }

  // ---- The mouse -------------------------------------------------------------------------------------------------

  /** A drag with the left button of a real mouse, from one place to the other in small steps. `keys` are held from
   *  before the press until after the release. */
  async drag(from: PagePoint, to: PagePoint, keys: readonly string[] = [], steps = 12): Promise<void> {
    const { mouse, keyboard } = this.page
    await mouse.move(from.x, from.y)
    for (const key of keys) await keyboard.down(key)
    await mouse.down()
    await mouse.move(to.x, to.y, { steps })
    await mouse.up()
    for (const key of keys) await keyboard.up(key)
  }

  /** A press and a release of the left button at one place. */
  async click(at: PagePoint): Promise<void> {
    await this.page.mouse.move(at.x, at.y)
    await this.page.mouse.down()
    await this.page.mouse.up()
  }

  /** Moves the mouse to the corner of the canvas, where no model is: nothing of a tool is drawn under it. */
  async pointerAway(): Promise<void> {
    const box = await this.canvasBox()
    await this.page.mouse.move(box.x + 4, box.y + 4)
  }

  // ---- Brushes and paint -----------------------------------------------------------------------------------------

  /** Takes a brush in the hand; null puts it down. */
  setTool(tool: PaintKind | 'density-lower' | null): Promise<void> {
    return this.page.evaluate(t => window.__app!.setTool!(t), tool)
  }

  /** The kind of the brush in the hand; '' for none. */
  activeTool(): Promise<string> {
    return this.page.evaluate(() => window.__app!.activeTool!())
  }

  setBrush(partial: { radius?: number; strength?: number }): Promise<void> {
    return this.page.evaluate(p => window.__app!.setBrush!(p), partial)
  }

  strokes(): Promise<Stroke[]> {
    return this.page.evaluate(() => window.__app!.strokes!().map(stroke => ({ ...stroke, points: [...stroke.points] })))
  }

  undo(): Promise<void> {
    return this.page.evaluate(() => window.__app!.undo!())
  }

  redo(): Promise<void> {
    return this.page.evaluate(() => window.__app!.redo!())
  }

  /** What the overlay shows, once the paint of the strokes as they are is drawn; null when it shows nothing. */
  paintShown(): Promise<ShownPaint | null> {
    return this.page.evaluate(async () => {
      await window.__app!.paintSettled!()
      return window.__app!.paintShown!()
    })
  }

  // ---- Symmetry and the point edit --------------------------------------------------------------------------------

  setSymmetry(partial: { x?: boolean; y?: boolean; z?: boolean }): Promise<void> {
    return this.page.evaluate(p => window.__app!.setSymmetry!(p), partial)
  }

  symmetry(): Promise<{ x: boolean; y: boolean; z: boolean }> {
    return this.page.evaluate(() => window.__app!.symmetry!())
  }

  /** The vertices that can be selected, once they are read; null outside the point edit before it was ever used. */
  vertices(): Promise<{ count: number; modelVertices: number } | null> {
    return this.page.evaluate(async () => {
      await window.__app!.pointSettled!()
      return window.__app!.vertices!()
    })
  }

  /** The selected vertex with its values as the engine reads them from the strokes as they are; null for none. */
  point(): Promise<PagePointEdit | null> {
    return this.page.evaluate(async () => {
      await window.__app!.pointSettled!()
      return window.__app!.point!()
    })
  }

  /** What the viewport has drawn for the point edit and the symmetry, once it is drawn. */
  pointDrawn(): Promise<PointDrawn> {
    return this.page.evaluate(async () => {
      await window.__app!.pointSettled!()
      return window.__app!.pointDrawn!()
    })
  }

  /** The paint shown at the vertex of the overlay that is nearest to a point of the model, once it is drawn. */
  paintAt(point: Vec3): Promise<number | null> {
    return this.page.evaluate(async p => {
      await window.__app!.paintSettled!()
      return window.__app!.paintAt!(p)
    }, point)
  }

  /** The colour that is drawn at a place of the page, as [r, g, b] 0 to 255, once the paint is drawn. */
  pixel(at: PagePoint): Promise<[number, number, number]> {
    return this.page.evaluate(async ([x, y]) => {
      await window.__app!.paintSettled!()
      return window.__app!.pixel!(x, y)
    }, [at.x, at.y] as const)
  }

  /** One of the snapshots that the page holds: `start` is snapshot 0 of the run that is shown, `result` the last
   *  final one with quads, `mesh` what is drawn. */
  async snapshot(which: 'start' | 'result' | 'mesh'): Promise<HeldSnapshot | null> {
    const held = await this.page.evaluate(w => {
      const mesh = window.__app![w]!()
      if (!mesh) return null
      let h = 0x811c9dc5
      for (const array of [mesh.points, mesh.normals, mesh.sizes, mesh.axes, mesh.kinds, mesh.quads]) {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
        for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193)
        h = Math.imul(h ^ (array.length & 0xff), 0x01000193)
      }
      return {
        points: [...mesh.points], kinds: [...mesh.kinds], quads: [...mesh.quads],
        digest: (h >>> 0).toString(16).padStart(8, '0'),
      }
    }, which)
    return held && {
      points: new Float32Array(held.points), kinds: new Uint8Array(held.kinds), quads: new Uint32Array(held.quads),
      digest: held.digest,
    }
  }

  // ---- The canvas ------------------------------------------------------------------------------------------------

  /** Where the largest canvas is on the page. */
  async canvasBox(): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await this.page.evaluate(() => {
      const boxes = [...document.querySelectorAll('canvas')].map(c => c.getBoundingClientRect())
        .sort((a, b) => b.width * b.height - a.width * a.height)
      const b = boxes[0]
      return b && b.width >= 10 && b.height >= 10 ? { x: b.x, y: b.y, width: b.width, height: b.height } : null
    })
    if (!box) throw new Error('There is no canvas on the page.')
    return box
  }

  /** Drops a file on the middle of the page, with the events a real drag from the desktop gives. */
  dropFile(fileName: string, content: string): Promise<void> {
    return this.page.evaluate(([name, text]) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([text], name))
      const x = innerWidth / 2, y = innerHeight / 2
      for (const type of ['dragenter', 'dragover', 'drop']) {
        // Looked up anew each time: the app may show a layer over the page while something is dragged.
        const target = document.elementFromPoint(x, y) ?? document.body
        target.dispatchEvent(new DragEvent(type, {
          dataTransfer, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true,
        }))
      }
    }, [fileName, content] as const)
  }

  /** Waits until what has changed is on the screen. */
  settle(): Promise<void> {
    return this.page.evaluate(() => new Promise<void>(done => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))
    }))
  }

  /** Writes tests/e2e/out/<name>.png and gives its path. */
  async screenshot(name: string): Promise<string> {
    mkdirSync(OUT, { recursive: true })
    const path = `${OUT}${name}.png`
    await this.page.screenshot({ path })
    return path
  }

  /** How varied the middle of the largest canvas is on the screen. `spread` is the standard deviation of the
   *  brightness, 0 to 127; `share` is the part of the pixels that differ from the most frequent colour. The outer
   *  fifth on each side is left out, because panels and tool bars may lie over it. */
  async canvasSpread(): Promise<{ spread: number; share: number }> {
    await this.settle()
    const b = await this.canvasBox()
    const clip = { x: b.x + b.width / 5, y: b.y + b.height / 5, width: b.width * 0.6, height: b.height * 0.6 }
    const png = (await this.page.screenshot({ clip })).toString('base64')
    return this.page.evaluate(async data => {
      const image = new Image()
      image.src = `data:image/png;base64,${data}`
      await image.decode()
      const canvas = new OffscreenCanvas(image.width, image.height)
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const p = context.getImageData(0, 0, image.width, image.height).data, n = p.length / 4
      const colours = new Map<number, number>()
      let sum = 0, squares = 0
      for (let i = 0; i < p.length; i += 4) {
        const light = 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]
        sum += light; squares += light * light
        const colour = (p[i] >> 3) * 1024 + (p[i + 1] >> 3) * 32 + (p[i + 2] >> 3)
        colours.set(colour, (colours.get(colour) ?? 0) + 1)
      }
      return { spread: Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)), share: 1 - Math.max(...colours.values()) / n }
    }, png)
  }

  /** Throws when the canvas stays one flat colour. */
  async expectCanvasNotBlank(timeout = 5000): Promise<void> {
    const end = Date.now() + timeout
    for (;;) {
      const { spread, share } = await this.canvasSpread()
      if (spread > 4 && share > 0.02) return
      if (Date.now() > end) {
        throw new Error(`The canvas is blank: spread ${spread.toFixed(2)}, share ${(share * 100).toFixed(1)}%.`)
      }
    }
  }
}
