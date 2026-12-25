# Fluid spheres: the method

This is the app stripped back to one thing: import a model, simulate a fluid on it at a lower
vertex density, and rebuild the model from the fluid as a mesh of quads. The paint brushes, seams, point edit and
the incremental run of the branch `symmetric-cloud-and-point-squares` are not here, and neither is the long design
document of that method: it is in that branch.

## 1. What the app does

Five steps, one after the other (`src/ui/steps.ts`). Each has its own settings and one button that leads on.

1. **Open.** Open a Model…, drop a file, or a sample. OBJ, STL, PLY, GLB, GLTF, FBX. For an opened file the page asks
   whether symmetry is wanted: section 7.
2. **Fluid.** The density is the share of the model's vertices that become spheres (0.1 to 100 percent, 30 at the start).
   With Fill Long Gaps on, long edges and long faces first get vertices of their own, so that a long flat face has
   spheres too. Simulate plans the squares for the whole model; then the spheres, which start on vertices of the model, flow
   into the planned places and are connected into a film. At rest they can be moved with the brushes: section 5.
3. **Face Topology.** A face is looked for. If there is one, loops are laid around its eyes, nose, mouth and ears; if not,
   the page asks whether to lay some by hand. Apply Loops simulates again along them, and makes the strokes again.
4. **Mesh.** The film becomes a mesh of quads only, with the surface of the model. Export OBJ.
5. **Bake.** The normals, distance, occlusion and textures of the original on the new mesh: section 6.

Going back to a step takes away what the later ones made (`store.enter`), and a dialog says first what that is
(`store.goTo`). The fluid from before the loops is kept in the engine (`Session.setAside`, `bringBack`), so going back from the
face to the fluid gives those very spheres and their strokes. The fluid from before the last Apply Loops is kept too: Cancel
gives that one back. Strokes are kept as the events of the pointer, and `Session.replay` makes them again on a new fluid: they
land where they were made, on other spheres.

An error is a message and no state: what was there before it can be gone on with (`failed` in the store). A file takes the place
of the model only once it could be read (`modelToken`), so one that is no model changes nothing, whatever is going on.

## 2. The fluid

A fluid point is a **sphere that holds a square**. The middle of the sphere lies on the surface of the model. The square
lies in the surface under it, with the side `h`, and its four corners are the **anchors** of the sphere: they lie on
the sphere, which therefore has the radius `h / √2`. `h` follows from the density, so that about as many squares fit
on the model as spheres were asked for. The density is a target: the plan decides the number.

The square is a future face of the mesh, and the anchors are its future vertices.

### 2.1 Start (`seed.ts`)

Every sphere starts exactly on a vertex of the model (or one filled into a long gap). Which vertices: those of rank
below the number of spheres, in an order that spreads any number of them evenly (`rank.ts`). So a higher density keeps
every sphere of a lower one. At the start every sphere is **loose** (orange in the viewport).

How a square is turned is read from a field of directions on the model (`cross.ts`): along the hard edges, and away
from them the way the model bends most. How large it is follows from the density (`sizing.ts`).

### 2.2 The plan (`plan.ts`)

If spheres are put one after the other, each where there is room, rows of squares run into each other, and every such
place costs irregular vertices. So all squares are laid before the first sphere is put, as one lattice over the model:

1. **Plan mesh** (`triangulate.ts`). A mesh of the surface with about three vertices per square, and edges along the
   clean hard lines (`linescale.ts`).
2. **Directions** (`planfield.ts`). One per triangle, meant up to quarter turns, as smooth as they can be at the size of
   a square. Rows can only end at a vertex that the directions turn around: three or five squares meet there. Two of
   those that turn opposite ways and lie near together (`PF.PAIR`, 8 squares) cancel out and are taken away.
3. **Sizes** (`planSizes`). From 0.6 to 1.7 of the asked side, following how the directions spread.
4. **Lattice** (`plangrid.ts`). Two numbers, u and v, at every corner of the plan mesh. Where the lattice meets itself
   again it fits on itself, turned by quarter turns and moved by whole squares. Those whole numbers are found last:
   a direct solver (`frontal.ts`) works off everything else and says what each choice costs.
5. **Places** (`places.ts`). Every unit square of the lattice is a place for a sphere. What lies on its four sides is
   found by following the lattice over the surface, not by what is near. Squares that meet in a corner share a **knot**.

If the squares do not close everywhere, lattices a little finer and coarser are tried (`PLAN.SIZES`, up to a tenth), and
the first that closes is taken, or the one with the fewest flaws. Squares that end on a border of the model, or on the cut of a
half, may end up to `PLAN.TO_CUT` sides from it and are drawn to it: with less, holes were left along the middle.

After the rebuild, quads that are folded over are smoothed out with the vertices around them (`unfold.ts`). The New Mesh
figures count what is left, on both halves, and the edges with one quad (`open`) or more than two (`crowded`); the Overview
warns where a closed model gets an open mesh.

Steps 2 to 4 are after AutoRemesher (MIT, see `THIRD_PARTY.md`).

**Rough models.** If the hard lines take up more than two vertices per square (`PLAN.CROWDED`), the model is made of
facets rather than having hard edges, and no lines are held.

**Without a lattice** (`netplan.ts`). The solver keeps a table with a row and a column for every number that has to be
whole, and every handle and hole of the model adds some. With more than 2,500 (`PG.MOST`; the shoes have 822) no
lattice is laid: vertices spread over the surface are joined into quads, and every quad is a place. That works for
any surface and needs little memory, but the squares are far less regular.

### 2.3 The film (`bonds.ts`, `tension.ts`)

**Growing.** The film grows over the plan ring by ring, on every part of the model at once. Into each place flows the
nearest loose sphere, off its vertex; if none is within three sides, one is made for the place, starting on the vertex
of the model nearest to it. Spheres that no place was left for go.

**Surface tension.** Every sphere keeps where its neighbours and its anchors are when the film is at rest as planned
(`setRest`), and is pulled back to that when it or they are moved. Pulling to equal distances instead folds squares
where the model has parts thinner than a square. On hard lines the knots are held.

**Relax passes** (`ease.ts`). A knot goes towards the middle of the squares around it, over the surface, but only as far
as that makes those squares squarer.

## 3. The rebuild (`rebuild.ts`)

Every knot of the film is a vertex and every square is a face, as they are (`direct` in the result).

If the squares do not close somewhere, the knots are put into the model's own surface as a triangle mesh and the
triangles are paired into quads, the squares first (`join.ts`, `triangulate.ts`, `pair.ts`). That cannot change the
surface, but it costs regular vertices, and it is done for the whole model. With symmetry it can leave out a triangle of the
half that has a side on the cut. With its image that is one quad, and it is put in where the model has a surface (`atCut` in
`symmetry.ts`).

The result is quads only. The info of the Retopologized view reports how much of it is the film as it was: Anchors bonded, Squares kept, Regular.

## 4. What the spheres are connected to

The viewport draws a bar between two spheres that are connected (Show, Connections), and a sphere with a side that
has nothing on it is pink. These are the connections of the film itself (`linksOf` in `bonds.ts`), not something
found afterwards. The info of the Fluid view says how many spheres are fully connected. Under a brush the connections stay as they are
and the bars go with the spheres.

The rebuilt mesh is the grid of their squares. Its irregular vertices are the few that the directions of the plan turn
around.

## 5. The brushes (`brush.ts`)

When the film is at rest its spheres can be moved by hand, in the viewport. Brushing changes the fluid only; the mesh
is rebuilt from the fluid as it is.

- **Move** (G). The spheres under the brush are taken hold of when the stroke begins, the nearer its middle the
  firmer (`(1 - r²/R²)²`), and slide along the surface of the model as the pointer goes. The film within two radii
  that is not held firmly follows by surface tension, a round per move and a few when the stroke ends. The
  connections do not change: the film goes along as a sheet.
- **Relax** (R, or Shift with Move). Surface tension acts on the spheres under the brush and on no others.
- **Relax Passes** (a setting, default 4) happen once, when the simulation completes, not after a stroke: section 2.3.
- Size (`[` and `]`) is on the screen, in pixels; Strength is the part of the way the spheres go.
- Every stroke can be taken back and done again (Ctrl/Cmd+Z, with Shift to redo), 30 strokes deep. In the step Face Topology
  so can every change of a loop, both kinds in the order in which they were made.
- Next to the fluid, with Alt, and with the other buttons the pointer turns the view as always. Esc puts the brush down.
- The brushes are there in the steps Fluid and Face Topology. Choosing one brings up the Fluid view. With symmetry a stroke
  acts on both sides.

The page finds the sphere under the pointer itself (`viewport/picking.ts`: ray against the spheres; in a gap that a brush has
drawn between them, the nearest), and sends the
engine the strokes (`Session.brush`, `Session.history`).

## 6. The bake (`src/engine/bake/`)

- **Unwrap** (`charts.ts`, `flatten.ts`, `pack.ts`). The quads are grown into charts that face about one way and are cut
  at hard edges. Each is laid flat as rigidly as possible; one that would fold or stretch too much is cut in two. Then
  they are packed into the square, with a margin around each.
- **Rays** (`low.ts`, `trace.ts`). From every texel a ray goes along the smooth normal of the new mesh, both ways, to the
  layer of the original that belongs there. Where none is met, the nearest place is taken (Rays That Missed). How far
  is found out from how far the mesh lies from the original (Ray Reach 0).
- **What is read there** (`paint.ts`). Normal: tangent space, green up, with the detail of the original's own normal
  map. Distance: signed, along the normal, up to the farthest texel. Occlusion: rays over the half sphere, evened out
  within a chart. Textures: color, and roughness, metalness and glow if the model has them; colors of corners too.
- **Files** (`files.ts`). A ZIP: GLB with the maps inside, OBJ with the quads and an MTL, every map as PNG (distance with
  16 bits), and a text with the scale of the distance.

Several workers trace at once (`src/worker/farm.ts`). They share one copy of the model when the page is served with the
two Cross-Origin headers (`vite.config.ts`; on GitHub Pages `public/sw.js` puts them on); without them each gets its own copy.

The viewport draws the original with its textures (`viewport/painted.ts`). A file may only name its
pictures: a note says so, the steps Open and Bake list them, and they can be added there or dropped on the window. Pictures packed
into a binary FBX are found by their first bytes (`io/fbxPictures.ts`), for three.js drops those whose name has no
ending. A picture named ORM is occlusion, roughness and metalness in one: the last two are used. A bake belongs to one mesh: when that changes, the maps are gone.

Limits: a mesh of many scraps gets many charts (the hair: 4,740, a third of the texture used at 2048), with a few
texels that overlap. Where two parts of the original nearly touch, such as under laces, edges can look ragged.

## 7. Symmetry and faces

**Symmetry** (`src/engine/symmetry.ts`). The model is cut at a plane and one half is kept and planned. The cut is an open
border, which the plan holds as a hard line, so there is an edge loop down the middle. The fluid and the mesh are then
mirrored, corner for corner. It is part of the step Open. The plane is guessed from the model (`findMirrors`: how far each axis is from mirroring
it), and can be chosen in Settings, with the side that is kept. The bake reads the kept half and its image.

**The face** (`src/ui/face/`). Pictures of the model are taken from several sides, and MediaPipe's Face Landmarker looks for a
face in them, in a worker of its own (`src/worker/face.worker.ts`). It runs in the browser from files of the page. The
library would report its use to a server of Google: the worker lets no request leave the page's own origin.
From the landmarks come the loops of the nose and the mouth. An eye is the eyeball as the geometry has it, for the
landmarks are off on large drawn eyes. Ears have no landmarks: an ear is what stands out in a picture of the side of the
head, and both have to be found. The dots of the loops can be dragged.

**Loops laid by hand** (`src/ui/face/ring.ts`, `viewport/loopInput.ts`). Where no face is found, or a part of it is missing, a
press on the model lays a ring for the part, and a drag sets its size. The ring lies on what is seen of the model from the
camera, so hair or a lid that is in front is what it lies on. With symmetry an eye or an ear gets its image, and a nose or a
mouth lies over the middle.

**In the plan** (`src/engine/remesh/loops.ts`, `plan.ts`). A loop is a row of squares on either side of a line: directions
follow it and it is a whole number of sides long. Hard edges beside a loop make way for it. A few ways and sizes are
tried (`PLAN.LOOPED`). Of those that close, the one is kept that costs least: how far its squares are from the model, how much
of the model no square is near to (`missedShare`: else the rim of an ear can be cut off), its spikes, and how far it is from
the asked number of squares. So with loops the number can be a quarter off. If none closes, the plan is made once more without
the kind of loop that matters least, and again while more than `PLAN.BROKEN` flaws are left. The Overview names the loops that
were left out.

Limits: tried on one stylised head only. At low densities there is no room for all: at 0.5% only the eyes and the mouth are kept.
Without symmetry fewer plans close, and looking for one takes longer (some 20 s at 2%).

## 8. The views (`src/ui/viewport/`)

Base, Fluid, Retopologized and Baked are tabs over the viewport (keys 1 to 4), one at a time. They only change what is looked
at. Each step brings up its own (a dot marks it), and so does what is made in it. There is one scene and one camera, so
all views look from the same place; `Viewport.arrange` says what is drawn in which. The eye next to the tabs has the switches of
the view that is shown, the info button its figures (`panels/results.ts`). What belongs to no view is in the Overview: the file, the
triangles before and the quads after, times, what is worth another look, and the keys.

**On a phone** the model has the screen, the buttons of the step and the brushes are below it, and the settings, the eye, the
info and the Overview come up as sheets, one at a time (`Popover.vue`: `sheet`, `useSheet`). On its side the phone has all of that
in a column on the right. One finger turns the model, or is the brush; two always move and zoom. So with a brush the first finger is
held back until it is clear that it stays alone (`brushInput.ts`), and what it did is taken back if a second one comes soon after. A dot of a loop
is taken from further away than with the mouse, but only when it is far enough from the next one to be told apart. A slider sets
nothing until the finger goes sideways or is lifted, for it may be about to scroll (`fingerSlider.ts`). Tried in Chrome as a
phone, not on a real one.

## 9. Code

| Where | What |
| --- | --- |
| `src/engine/pipeline.ts` | `createSession()`: `loadSource`, `run` (the simulation, streamed), `rebuild`, `bake`, `exportObj` |
| `src/engine/remesh/plan.ts`, `planfield.ts`, `plangrid.ts`, `frontal.ts`, `places.ts`, `netplan.ts` | the plan |
| `src/engine/remesh/bonds.ts` | the film grows into the plan |
| `src/engine/remesh/tension.ts` | surface tension, the knots, the connections, putting a sphere on the surface |
| `src/engine/remesh/ease.ts` | the Relax passes |
| `src/engine/remesh/rebuild.ts` | the mesh from the film |
| `src/engine/remesh/brush.ts` | Move and Relax on the film at rest, and what a stroke keeps for undo |
| `src/engine/remesh/context.ts` | the tables of a model, made once and kept: surface, candidates, rank, lines, directions |
| `src/engine/remesh/linescale.ts` | hard lines at the size of the squares |
| `src/engine/remesh/triangulate.ts`, `pair.ts` | the join |
| `src/engine/bake/` | the bake |
| `src/engine/symmetry.ts` | cutting a model in half, and mirroring what is made of it |
| `src/engine/remesh/loops.ts` | the loops of a face as rows of the plan |
| `src/engine/source/` | reading and cleaning a model, closest points |
| `src/worker/` | the engine in a Web Worker |
| `src/ui/` | the page: `store.ts`, `viewport/` (three.js; `spheres.ts` draws spheres, squares and anchors; `brushInput.ts` is the pointer as a brush), `panels/` |

Comments in the files that were kept from the earlier method still name sections of its design document ("2.11"
and so on): those sections are in the branch `symmetric-cloud-and-point-squares`.

`npm run dev` starts the page. `npm run bench` simulates and rebuilds the sample models and prints the figures.
`npm test` runs the tests that are left: of reading a model, the tables and the grid. The simulation, the rebuild
and the bake have no tests of their own yet.

## 10. Where it stands

Measured with `npm run bench` (regular = inner vertices with four edges). "Before" is the film that looked one square
ahead instead of planning the whole model.

| Sample | Density | Regular | Before |
| --- | --- | --- | --- |
| cube | 20% | 99.6% | 99.6% |
| tube | 30% | 100.0% | 99.9% |
| capsule | 10% | 99.6% | 95.0% |
| blob | 30% | 99.9% | 96.1% |
| spikes | 10% | 99.5% | 89.6% |
| torus | 30% | 100.0% | 97.3% |

Every one is quads only, has the surface of the model, no quad folded over, and every sphere connected on all sides.

A sculpted pair of shoes of two million triangles:

| Density | Quads | Regular | Folded | Squares kept |
| --- | --- | --- | --- | --- |
| 5% | 48,523 | 99.7% | 0 | 100% |
| 2% | 19,405 | 99.5% (before: 85.2%) | 0 | 100% |
| 1% | 9,751 | 99.0% | 0 | 100% |
| 0.5% | 5,138 | 96.0% | 0 | 97% |
| 0.3% | 2,987 | 94.4% | 2 | 96% |

At 2% a first run takes about 17 s, most of it reading the model once and planning; the fluid takes half a second.

What limits it:

- **The shape.** A closed surface needs some vertices that are not regular, more the more handles it has. The fewer the
  squares, the larger the share of those: a cube at 3% cannot be more than 97.3% regular.
- **Parts thinner than a square.** At very low densities (under 1% on the shoes) the lattice does not close around the
  laces and the thin edges, and the rebuild falls back on the join for the whole model.
- **A part of the model smaller than a square** may get no place.
- **Webs.** `HairSwirls.obj` has over 900 tunnels between its strands and gets no lattice: at 30% 10,807 quads, 24%
  regular, 370 folded, in 3 s; at 100% 35,903 quads, 27% regular (33% of the vertices of the file itself have four
  edges). The tunnels are kept, so it cannot have fewer than about 4,800 quads.
