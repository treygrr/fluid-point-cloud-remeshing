# Project scaffold: architecture only

Taken on 2026-12-23 from `../dynamic-mean-split-topology`, where it was built and is running. This document
describes the frame that project stands in, so that a new algorithm can be dropped into the same frame.

**In:** the stack, the folder layout, the three layers and what each may depend on, the shared contracts, how a
model travels to the engine and how results stream back, how the engine is put together from steps, and how
everything is tested.

**Out, on purpose:** the algorithm of that project (its cage, hierarchy, split rules, templates, relaxing, guides),
and its views and tools (panels, viewport drawing, brushes, the test bench screen). Where one of those plugs into
the frame, only the socket is described.

Where a type below says `yours`, the new algorithm defines it.

## 1. Stack

Node 26. Everything is TypeScript; there is no server.

| Package | Version | Used for |
|---|---|---|
| `vue` | ^3.5.48 | the app |
| `pinia` | ^4.1.1 | app state |
| `three` | ^0.188.0 | viewport and file loaders. **Not imported by the engine** |
| `three-mesh-bvh` | ^0.10.1 | picking on the displayed model, in the UI only |
| `vite` | ^8.4.5 | dev server and build |
| `@vitejs/plugin-vue` | ^6.1.2 | |
| `typescript` | ^6.0.3 | strict |
| `vue-tsc` | ^3.4.4 | typecheck, including `.vue` files |
| `vitest` | ^5.1.2 | unit tests and the runner for browser tests |
| `playwright-core` | ^1.66.1 | drives the installed Google Chrome; downloads no browser |
| `tsx` | ^4.23.16 | runs the command-line sweep |
| `@types/node`, `@types/three` | ^26.6.12, ^0.188.0 | |

npm scripts:

| Script | Command | What |
|---|---|---|
| `dev` | `vite` | the app, with hot reload |
| `build` | `npm run typecheck && vite build` | |
| `typecheck` | `vue-tsc --noEmit` | |
| `test` | `vitest run` | engine and UI-logic tests, in Node |
| `test:e2e` | `vitest run --config vitest.e2e.config.ts` | the app in headless Chrome |
| `bench` | `tsx scripts/bench.ts` | the engine on the sample inputs, as tables |

## 2. Layout

```
docs/DESIGN.md              the design: the algorithm, the contract, and "what must hold" as numbered items
index.html
src/
  main.ts                   creates the app and Pinia, imports the tool registrations
  App.vue                   the shell: where the panels and the viewport sit
  engine/                   the algorithm. Plain TypeScript: no Vue, no three.js, no DOM
    types.ts                the public contract (section 4)
    defaults.ts             default parameters, and the metadata the settings panel is generated from
    pipeline.ts             createSession(): the one entry point
    testmeshes.ts           sample inputs made by formula, deterministic
    invariants.ts           "what must hold", as functions over run results; no Node APIs
    source/                 preparing the input once per model: cleaning, spatial index, samples
    <algorithm>/            the steps, and contract.ts: what the steps share (section 6)
    io/                     file formats the engine itself reads and writes (OBJ)
  worker/
    protocol.ts             the messages (section 4)
    engine.worker.ts        owns a Session, speaks the protocol
    client.ts               the page's side: promises for requests, callbacks for the stream
  ui/
    store.ts                Pinia: source info, params, current result and stats, status, progress
    params.ts               groups the parameter metadata for the settings panel; reads and writes local storage
    testHooks.ts            the hooks interface the browser tests drive the app through
    installTestHooks.ts
    io/                     reading dropped files with the three.js loaders, merging into one input
    panels/tabs.ts          registry for side-panel tabs
    tools/registry.ts       registry for viewport tools
    viewport/               (views: not part of this scaffold)
    tests/                  tests of UI logic that need no browser
tests/
  engine/                   one folder per engine folder, plus design.test.ts (the numbered items of the design)
  e2e/harness.ts            starts the app and a browser for a test
  e2e/*.e2e.ts              browser specs
  fixtures/
scripts/bench.ts            the command-line sweep
bench/out/, tests/e2e/out/  generated; not kept in git
```

## 3. Three layers, one direction

```
ui  ──────────►  worker/client  ──(messages)──►  worker/engine.worker  ──────────►  engine
 │                                                                                    ▲
 └──────────── types only (engine/types.ts, engine/defaults.ts) ──────────────────────┘
```

- **Engine** depends on nothing but itself. It runs in the Web Worker in the app and in Node in tests and in the
  sweep, unchanged. This is what makes it testable without a browser.
- **Worker** is a thin adapter: it holds one `Session` and turns messages into calls and events into messages.
- **UI** never calls the algorithm. It imports the engine's *types*, its defaults and metadata, the sample inputs
  and `invariants.ts`, and talks to the worker through `client.ts`.

Because the protocol is plain messages with ids, the worker could be replaced by a socket to a server without
touching the UI or the engine.

## 4. Contracts

Three files are shared by everyone and change **only by adding**: `src/engine/types.ts`,
`src/engine/defaults.ts`, `src/worker/protocol.ts`. They are written first, before any module.

### 4.1 `src/engine/types.ts`

```ts
export type Vec3 = [number, number, number]

export interface Params { /* yours: every setting of the algorithm, plain data */ }
export interface Guides { /* yours: what the user drew or marked on the input; plain data */ }

export interface SourceInput { name: string; positions: Float32Array; indices: Uint32Array }

export interface SourceInfo {
  name: string
  triangles: number; vertices: number
  bboxMin: Vec3; bboxMax: Vec3
  diagonal: number; area: number
  closed: boolean; boundaryEdges: number; components: number
  prepareMs: number
  /* yours: anything the UI shows about the input, as typed arrays or numbers */
}

export interface Snapshot { /* yours: the result as typed arrays, ready to draw. Nothing but plain data */ }
export interface Stats    { /* yours: the measured figures of a result, plus passes, ms and why the run ended */ }

export type RunEvent =
  | { kind: 'progress'; stage: string; fraction: number }
  | { kind: 'snapshot'; pass: number; final: boolean; mesh: Snapshot; stats: Stats }

export interface Session {
  loadSource(input: SourceInput, onProgress?: (stage: string, fraction: number) => void): Promise<SourceInfo>
  run(params: Params, guides: Guides, signal?: { cancelled: boolean }): AsyncGenerator<RunEvent>
  current(): { mesh: Snapshot; stats: Stats } | null
  exportObj(): string
  dispose(): void
  /* yours: one method per interactive edit of the current result. It returns only what changed (a patch) */
}
// src/engine/pipeline.ts
export function createSession(): Session
```

What matters in this shape:

- `run` is an **async generator**. It yields a snapshot after every pass and a last one with `final: true`. That is
  the whole streaming mechanism; the worker only forwards what is yielded.
- Cancelling is a **flag the caller owns** (`signal.cancelled`), checked by the engine between passes.
- A `Session` keeps the prepared input between runs, so changing a setting does not prepare the model again.

### 4.2 `src/engine/defaults.ts`

```ts
export const DEFAULT_PARAMS: Params
export function makeParams(partial?: Partial<Params>): Params     // an independent copy with the partial laid over

export interface NumberMeta { kind: 'number'; label: string; help: string; min: number; max: number; step: number;
                              log: boolean; integer: boolean; unit: string }
export interface EnumMeta<T extends string> { kind: 'enum'; label: string; help: string;
                                              options: { value: T; label: string }[] }
export interface ToggleMeta { kind: 'toggle'; label: string; help: string }
export type ParamMeta = { [K in keyof Params]: /* NumberMeta | EnumMeta | ToggleMeta by the field's type */ }
export const PARAM_META: ParamMeta
```

`ParamMeta` is a mapped type over `Params`, so adding a setting without its metadata does not compile. The
settings panel is generated from `PARAM_META`: a new setting appears in the app without any view code.

### 4.3 `src/worker/protocol.ts`

`id` pairs a reply with its request.

```ts
export type ToWorker =
  | { type: 'loadSource'; id: number; input: SourceInput }
  | { type: 'run'; id: number; params: Params; guides: Guides }
  | { type: 'cancel'; id: number }
  | { type: 'exportObj'; id: number }
  /* yours: one message per interactive edit */

export type FromWorker =
  | { type: 'sourceReady'; id: number; info: SourceInfo }
  | { type: 'progress'; id: number; stage: string; fraction: number }
  | { type: 'snapshot'; id: number; pass: number; final: boolean; mesh: Snapshot; stats: Stats }
  | { type: 'obj'; id: number; text: string }
  | { type: 'error'; id: number; message: string }
  /* yours: one patch message per interactive edit, carrying only what changed and, optionally, fresh stats */
```

### 4.4 Test hooks

The browser tests drive the app through one object on `window`, not through its markup, so the views can change
without breaking them. It is always installed.

```ts
export interface TestHooks {
  ready(): Promise<void>
  loadSample(name: string): Promise<SourceInfo>
  setParams(partial: Partial<Params>): void
  run(): Promise<Stats>                          // resolves with the final stats
  state(): { status: 'empty' | 'loading' | 'running' | 'done' | 'error'; source: SourceInfo | null;
             stats: Stats | null; passes: number; error: string | null }
  project(point: Vec3): { x: number; y: number }                       // model point to page pixels
  pick(x: number, y: number): { point: Vec3; normal: Vec3; distance: number } | null
  /* optional additions by whoever needs them, each marked optional */
}
declare global { interface Window { __app?: TestHooks } }
```

`project` and `pick` exist so that a test can aim a real mouse drag at a point on the model.

## 5. How data moves

**Loading.** A dropped file is read in the page by the three.js loaders (`src/ui/io`), every mesh in it is merged
with its transform applied into one `SourceInput`, and its buffers are *transferred* to the worker, not copied.
The worker answers `sourceReady` with the `SourceInfo`.

**Running.** The page sends `run`. The worker iterates `session.run(...)` and posts each event as it is yielded.
After every event it gives the event loop a turn (`setTimeout(0)`), which is what lets a `cancel` message arrive
in the middle of a run.

**The worker's rules** (`engine.worker.ts`):

- Requests are answered one after another, in the order they came (one promise chain).
- A new `run` or `loadSource` cancels the run in flight.
- Every `run` is answered by a final snapshot or by an `error`, also when it was cancelled. The client never waits
  for ever.
- A snapshot is copied in the worker and the copy is transferred, because the session goes on using its own
  buffers.
- An exception anywhere becomes an `error` message with the text; the UI shows it as a sentence.

**The worker's logic is a plain function**, `serveSession(session, post)`, which returns the message handler. The
file only wires it to `self` when it finds itself inside a worker. Tests call it in Node with a fake session.

**The client** (`client.ts`): `class EngineClient { constructor(port?: WorkerPort) }` with `loadSource`, `run`
(with `onProgress` and `onSnapshot` handlers, resolving with the final stats or `null` when superseded),
`cancel`, `exportObj`, `dispose`. `WorkerPort` is the four members of `Worker` that it uses, so tests pass a fake.

**The store** (`store.ts`): holds source info, params, the current snapshot and stats, status and progress. A
change of params starts a new run after a short pause (250 ms) and cancels the one in flight; a switch turns
that off and a Run button always works. Params are kept in local storage; reading them back copies only known
keys, so settings saved by an older build cannot inject stale fields.

**Interactive edits** (a brush, a drag) follow one pattern: a small message, at most one in flight, and a patch
back that names only what changed. The UI applies the patch to the shown result in place.

## 6. Inside the engine

```
createSession()
  loadSource  ─►  source/   prepare once per model: clean, index, sample
  run         ─►  build a run context, then a loop of passes that calls only the steps' signatures
                  each pass: ... steps ... ─► yield { kind: 'snapshot', pass, final: false, mesh, stats }
                  at the end:               ─► yield { kind: 'snapshot', final: true, ... }
```

- **`source/`** is everything that depends only on the input and not on the settings of a run: welding and
  cleaning what real files contain, a spatial index for nearest-point and ray queries, evenly spread samples from
  a seeded generator, and the facts in `SourceInfo`. It is prepared once and kept in the session.
- **`<algorithm>/contract.ts`** is the engine's *internal* contract: the **run context** every step receives (the
  prepared source, the params, unit conversions, per-run tables) and the **signature of every step**, each with a
  comment that says exactly what the step must and must not do. Shared per-element state that several steps read
  and write lives here as one table, not in each step.
- **`pipeline.ts`** contains the loop and nothing else: it calls the steps through those signatures, shares what
  is costly between steps of one pass, checks `signal.cancelled` between passes, and fills `Stats`.
- **Stubs first.** Before any step is written, every step file exports its real signature with the simplest
  honest body, marked STUB, and the pipeline already runs end to end on them. Each step is then replaced
  independently, and the project is green at every moment.

## 7. Testing

| Kind | Where | Runs in | What it is for |
|---|---|---|---|
| Unit | `tests/engine/<folder>/*.test.ts` | Node | each engine module on the sample inputs, with measured speeds asserted |
| Design | `tests/engine/design.test.ts` | Node | every numbered item of "what must hold" in the design, through `createSession`, as a user would run it |
| UI logic | `src/ui/tests/*.test.ts` | Node | the worker's message handling with a fake session, the client with a fake port, params storage |
| Browser | `tests/e2e/*.e2e.ts` | headless Chrome | the real app: loading, running, streaming, real pointer drags |
| Sweep | `npm run bench` | Node | tables of results over a list of settings, and pass or fail per invariant |

**Sample inputs** (`src/engine/testmeshes.ts`) are made by formula from a seeded generator: no files, the same
on every machine, at any size. Each has a small variant for fast tests.

**Invariants** (`src/engine/invariants.ts`) turn "what must hold" into functions over run results. It uses no
Node APIs, so the command-line sweep and the app both import it and show the same marks.

**The browser harness** (`tests/e2e/harness.ts`):

```ts
export async function startApp(root?: string): Promise<App>
export interface App { url: string; open(name: string, test: (page: AppPage) => Promise<void>): Promise<void>;
                       stop(): Promise<void> }
export class AppPage {
  ready(); loadSample(name); setParams(partial); run(); state()
  waitFor(wanted, what, timeout?)      // polls state()
  snapshots()                          // every snapshot message the page received, for streaming tests
  dropFile(fileName, content)          // a real drop event carrying a File
  settle(); screenshot(name)           // into tests/e2e/out
  canvasSpread(); expectCanvasNotBlank()
}
```

- It starts Vite **in-process** on a free port and launches the installed Chrome with
  `chromium.launch({ channel: 'chrome', headless: true })`. No launch arguments are needed for WebGL on this
  machine.
- `open` fails the test on **any console error or page error**, at any time, and saves a screenshot of a failure.
- The harness has a test of its own (`harness.e2e.ts`, against `tests/fixtures/page`), so that "fails on a page
  error" and "notices a blank canvas" are themselves checked.

## 8. Configuration files

`tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"], "types": ["vite/client", "node"],
    "strict": true, "noEmit": true, "isolatedModules": true, "verbatimModuleSyntax": true,
    "noFallthroughCasesInSwitch": true, "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true, "skipLibCheck": true, "jsx": "preserve"
  },
  "include": ["src", "tests", "scripts", "*.config.ts"]
}
```

`vite.config.ts`

```ts
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
})
```

`vitest.config.ts`

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node', include: ['tests/engine/**/*.test.ts', 'src/ui/tests/**/*.test.ts'], testTimeout: 60_000,
    maxWorkers: '40%',             // some tests measure time: they need a processor to themselves
  },
})
```

`vitest.e2e.config.ts`

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node', include: ['tests/e2e/**/*.e2e.ts'],
    testTimeout: 180_000, hookTimeout: 120_000, fileParallelism: false,
  },
})
```

`.gitignore`: `node_modules`, `dist`, `tests/e2e/out`, `bench/out`, `*.log`, `.DS_Store`.

`package.json` has `"type": "module"` and `"private": true`.

## 9. Conventions

- **Engine code is deterministic.** No `Math.random`, nothing that depends on time; `performance.now` only for
  timing figures. The same input gives the same output, which is what makes tests and sweeps comparable.
- **Units.** Inside the engine everything is in model units. What the user sees is relative to the model (percent
  of its size or area), so a setting means the same on a model of any scale. Conversion happens once, in the run
  context.
- **Typed arrays in hot loops**, no object per element. Query results are written into a hit object the caller
  made once.
- **Plain data across the worker boundary**: typed arrays and numbers, transferred where they are large.
- **Strict TypeScript**, no `any` except at a library boundary.
- **Tests are not weakened to pass.** A requirement that cannot be met stays as a failing test with the measured
  numbers until someone decides what to do about it.

## 10. The order to build in

This is the order the source project was built in, with several engineers working at once from step 3 on.

1. **Design.** `docs/DESIGN.md`: the algorithm, the contract types, and "what must hold" as numbered, measurable
   items.
2. **Scaffold.** Config files, the three contract files, sample inputs with their tests, a stand-in
   `createSession` that returns something trivial but honest, a page that mounts. Typecheck, tests and build pass.
3. **Foundation, in parallel, on disjoint files.** Input preparation (`source/`); the algorithm's core data
   structure; the app shell with worker, client, store and loading; the browser harness with the sweep.
4. **Gate.** Everything run together; a thin real pipeline that proves the pieces fit.
5. **Internal contract and stubs** (section 6), with the pipeline in its final shape.
6. **Steps, views and tools, in parallel, on disjoint files.**
7. **Integration.** The design's items as tests; the app driven in a real browser.
8. **Independent review**, then fixes.

## 11. Learned the hard way

- **Keep three.js out of the engine.** When it left, the worker's bundle fell from 173 kB to 59 kB.
- **Vite 8 refuses a second dev server for one project** unless it is started with `--bypass-lock` and its own
  `cacheDir`. The harness's in-process server avoids the problem; a script that shells out to `vite` hits it.
- **A general-purpose spatial index was too slow** for the engine's closest-point queries (about 75,000 a second
  against 320,000 for a typed-array one written for the purpose), and could not filter by normal.
- **Files arrive dirty.** STL is triangle soup; loaders weld only exactly equal vertices. Cleaning belongs in the
  engine's `source/`, with a tolerance relative to the model's size.
- **Timing tests fail under load.** Hence `maxWorkers: '40%'`.
- **A shared file edited by two people at once** needs a rule: read it again right before each edit, and change
  only your own lines. Better: give each a file.
- **Change the design mid-build in one place.** A decision taken after work has started goes at the top of the
  design document, stated as settled, and the leftovers of the old design are removed as a step of their own
  before anything else builds on them.
