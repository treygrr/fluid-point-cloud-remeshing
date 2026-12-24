# Fluid spheres: the method

This branch (`fluid-spheres`) is the app stripped back to one thing: import a model, simulate a fluid on it at a lower
vertex density, and rebuild the model from the fluid as a mesh of quads. The brushes, seams, symmetry, point edit and
the incremental run of the branch `symmetric-cloud-and-point-squares` are not here, and neither is the long design
document of that method: it is in that branch.

## 1. What the app does

1. **Import.** Open…, drop a file, or Samples. OBJ, STL, PLY, GLB, GLTF, FBX.
2. **Density.** The share of the model's vertices that become spheres (0.1 to 100 percent, 30 at the start). With Fill
   Long Gaps on, long edges and long faces first get vertices of their own, so that a long flat face has spheres too.
3. **Simulate.** The spheres start on vertices of the model and are connected into a film, sphere by sphere.
4. **Rebuild Mesh.** The film becomes a mesh of quads only, with the surface of the model.
5. **Export OBJ.** The rebuilt mesh; before it is rebuilt, the spheres as points.

## 2. The fluid

A fluid point is a **sphere that holds a square**. The middle of the sphere lies on the surface of the model. The square
lies in the surface under it, with the side `h`, and its four corners are the **anchors** of the sphere: they lie on
the sphere, which therefore has the radius `h / √2`. `h` follows from the density, so that about as many squares fit
on the model as spheres were asked for.

The square is a future face of the mesh, and the anchors are its future vertices.

### 2.1 Start (`seed.ts`)

Every sphere starts exactly on a vertex of the model (or one filled into a long gap). Which vertices: those of rank
below the number of spheres, in an order that spreads any number of them evenly (`rank.ts`). So a higher density keeps
every sphere of a lower one. At the start every sphere is **loose** (orange in the viewport).

How a square is turned is read from a field of directions on the model (`cross.ts`): along the hard edges, and away
from them the way the model bends most. How large it is follows from the density (`sizing.ts`).

**At the size of the squares** (`even.ts`). Both fields are laid on the model's own triangles. On a sculpted model
those are far smaller than the squares of a low density, and both fields are rough at the size of a square: squares
side by side are told to turn differently and to be of different sizes, and no film of them can be even. So before
a run the squares even each other out: each takes the mean of those near it a number of times, and keeps a small
part of what it had. A square on a clean hard line keeps its direction. The sizes are evened much further than the
directions: wherever the size changes, rows of connected squares must end. Then all sizes are scaled by one number,
so that the squares together have the area of the model (`squareScale` in `pipeline.ts`). This is done again for
every density.

### 2.2 Holds (`tension.ts`, `buildHolds`)

On a hard edge the film is held, as a wet film is held on a sharp rim. A hold is a place for anchors: it does not move.

The hard lines are read at the size of the squares too (`linescale.ts`). On a sculpted model a hard line is ragged at
the size of the triangles: it turns at every other vertex, and is thousands of pieces of an edge or two.

- Lines that hang together and span less than two sides are not held: squares of this size cannot keep them.
- A piece of at least half a side is a clean line: a hold on both of its ends, and holds between them at even steps of
  about one side.
- Shorter pieces are a ragged line: going along it, a vertex gets a hold when no hold stands within a side of it.

### 2.3 The connected film (`bonds.ts`)

The film is made of spheres that are **connected**. A square has four sides, and each side has one of three things
on it: another sphere, an end of the model (a hard line or a border), or nothing yet. What is connected stays
connected.

**Growing** (`Growth`). The film starts at one sphere (the one nearest a hold, if the model has hard lines) and grows
a ring at a time. For every side with nothing on it, it looks at the place one side further on the surface:

- the model ends before it: the side is at an end of the model;
- a sphere of the film is there already: the two are connected, if each lies on a free side of the other;
- a sphere of the film is too near beside it: no room, the side stays free, and a row of squares ends here;
- otherwise a sphere comes into the film there: the nearest loose sphere flows in, and if none is within three
  sides, one is made for the place, starting on the vertex of the model nearest to it. It is connected at once to
  every sphere of the film that lies on one of its sides.

So a gap wide enough for a sphere gets one, and a spot too narrow for one gets none. Between the two a square is
stretched or squeezed a little instead of a row ending. When the film has grown as far as it can from one start and
loose spheres are left where it has not come (another part of the model, or beyond a hard line), it starts again
there.

**Surface tension** (`tension`). Each sphere goes a part of the way to where the spheres on its sides want it: a
side away from each, along its own square. A hold wants a sphere half a side away along both axes, so that an anchor
lies on the hold. While the film grows, only the spheres of the last rings are moved; once it has grown over the
model, all of them are, for a number of rounds, and every few rounds the free sides are tried again.

**Thinning.** Two spheres of the film that lie in one place without being connected are one too many: the one that
less is connected to goes. Loose spheres that no place was left for go when the film has set.

**Anchors** (`anchorsOf`). The spheres that are connected around a corner have one anchor there between them, on
the surface of the model or on the hold that it is near.

The number of spheres is therefore not exactly the number asked for: the film decides it. Results says how many
were added for gaps and how many were left out. The constants are `G` at the top of `bonds.ts`.

## 3. The rebuild (`rebuild.ts`)

1. **Weld.** Anchors that surface tension has brought together become one vertex; every hold is a vertex.
2. **Faces.** Every square whose four anchors became four vertices is asked for as a face.
3. **Join** (`triangulate.ts`, `pair.ts`). The vertices are put into the model's own surface as a triangle mesh, and the
   triangles are paired into quads, the squares first. This step cannot change the surface: the result has the parts,
   handles, borders and winding of the model, whatever the film looks like. Where a row of squares ends, or the
   film has a flaw, it makes quads of its own.

The result is quads only. Results reports how much of it is the film as it was: Anchors bonded, Squares kept, Regular.

## 4. What the spheres are connected to

The viewport draws a bar between two spheres that are connected (Show, Connections), and a sphere with a side that
has nothing on it is pink. These are the connections of the film itself (`linksOf` in `bonds.ts`), not something
found afterwards. Results says how many spheres are fully connected. Under a brush the connections stay as they are
and the bars go with the spheres.

Where the spheres are connected on all sides the rebuilt mesh is the grid of their squares. A pink sphere is where a
row of squares ends, and that is where the irregular vertices of the mesh are. A mesh of quads cannot end one row
alone: the rebuild pairs such ends with each other, and re-cuts the squares between two of them. That is why Squares
kept is lower than Fully connected.

## 5. The brushes (`brush.ts`)

When the film is at rest its spheres can be moved by hand, in the viewport. Brushing changes the fluid only; the mesh
is rebuilt from the fluid as it is.

- **Move** (G). The spheres under the brush are taken hold of when the stroke begins, the nearer its middle the
  firmer (`(1 - r²/R²)²`), and slide along the surface of the model as the pointer goes. The film within two radii
  that is not held firmly follows by surface tension, a round per move and a few when the stroke ends. The
  connections do not change: the film goes along as a sheet.
- **Relax** (R, or Shift with Move). Surface tension acts on the spheres under the brush and on no others.
- **Relax Passes** (a setting, default 4). When the simulation is complete, the whole film is relaxed that many
  times before its anchors are read: a pass is what the Relax brush does at its whole strength, on every sphere at
  once. It happens once, when the simulation completes, not after a stroke. 0 leaves the film as it came to rest.
- Size (`[` and `]`) is on the screen, in pixels; Strength is the part of the way the spheres go.
- Every stroke can be taken back and done again (Ctrl/Cmd+Z, with Shift to redo), 30 strokes deep.
- Next to the fluid, with Alt, and with the other buttons the pointer turns the view as always. Esc puts the brush down.
- A mesh that was rebuilt before a stroke is rebuilt again by itself after it. With a brush chosen the bubbles are
  shown on the mesh.

The page finds the sphere under the pointer itself (`viewport/picking.ts`: ray against the spheres), and sends the
engine the strokes (`Session.brush`, `Session.history`).

## 6. Code

| Where | What |
| --- | --- |
| `src/engine/pipeline.ts` | `createSession()`: `loadSource`, `run` (the simulation, streamed), `rebuild`, `exportObj` |
| `src/engine/remesh/bonds.ts` | the connected film: growing, surface tension, thinning, the anchors, the connections |
| `src/engine/remesh/tension.ts` | holds, putting a sphere on the surface, what is kept per sphere |
| `src/engine/remesh/rebuild.ts` | weld and rebuild |
| `src/engine/remesh/brush.ts` | Move and Relax on the film at rest, and what a stroke keeps for undo |
| `src/engine/remesh/context.ts` | the tables of a model, made once and kept: surface, candidates, rank, lines, directions |
| `src/engine/remesh/even.ts`, `linescale.ts` | directions, sizes and hard lines at the size of the squares, per run |
| `src/engine/remesh/triangulate.ts`, `pair.ts` | the join |
| `src/engine/source/` | reading and cleaning a model, closest points |
| `src/worker/` | the engine in a Web Worker |
| `src/ui/` | the page: `store.ts`, `viewport/` (three.js; `spheres.ts` draws spheres, squares and anchors; `brushInput.ts` is the pointer as a brush), `panels/` |

Comments in the files that were kept from the earlier method still name sections of its design document ("2.11"
and so on): those sections are in the branch `symmetric-cloud-and-point-squares`.

`npm run dev` starts the page. `npm run bench` simulates and rebuilds the sample models and prints the figures.
`npm test` runs the tests that are left: of reading a model, the tables and the grid. The simulation and the rebuild
have no tests of their own yet.

## 7. Where it stands

Measured with `npm run bench` (regular = inner vertices with four edges; connected = spheres with something on all
four sides). "Before" is the simulation that this one replaced, in which spheres were pulled to whole sides from
whatever was near and nothing was connected.

| Sample | Density | Regular | Before | Connected |
| --- | --- | --- | --- | --- |
| cube | 20% | 99.6% | 99.6% | 100% |
| tube | 30% | 99.2% | 98.1% | 97% |
| capsule | 10% | 94.2% | 90.5% | 98% |
| blob | 30% | 93.4% | 89.1% | 98% |
| spikes | 10% | 91.2% | 82.9% | 96% |
| torus | 30% | 90.7% | 89.9% | 96% |

Every one is quads only, has the surface of the model, and no quad folded over. These are with the 4 relax passes of
the default, which change little.

A sculpted pair of shoes of two million triangles at 2%: 79% regular (before: 77%), 87% of the spheres fully
connected, 20,500 quads, none folded; fields 12 s the first time, the fluid 3 s, the rebuild 3 s. Soles, sides and
toes are even grids; the film breaks along the seams of the model and around the laces.

What limits it:

- **Rows must end.** On a surface that is not flat, squares of one size cannot all stay in rows: the inside of a
  torus is shorter than the outside. Each end of a row costs a few irregular vertices. Squares are stretched or
  squeezed before a row ends (from 0.7 to 1.5 of a side), which is why there are fewer of them than before.
- **Sizes.** How large the squares are follows the model's own vertices, evened out. With one size for all squares
  the shoes come to 82%; with the sizes not evened beyond the directions, to 74%. On the torus it is the other way:
  its own vertices lie as a grid would, and following them exactly gives 93%.
- **Seams and thin parts.** Where the model has creases that squares of this size cannot follow, or parts thinner
  than two squares, the film cannot stay connected.
