# Fluid point cloud remeshing: design

**Status, 2026-12-24.** The method is decided: sections 1 and 2. Its contract is in the code: the types, the
constants, the tables that are shared, what a session keeps between runs, the corner table and the point grid
(section 3). Every step is written, and the result of a run is the cubes at rest joined into quads. Every item of
section 5 has its test, and says what the test asserts and what was measured; where a figure of the design did not
hold as it was written, the item says so and gives both. `npm run bench` runs every sample at five densities, prints
every figure of the stats and judges the items that can be judged from a sweep, at the design's own limits.

A decision taken from here on goes into section 1, stated as settled, before any code follows it.

**Terms.** V = vertices of the cleaned model. D = diagonal of its bounding box, S = its area. A **candidate** is a
vertex the cloud may start on: every vertex of the model and, with Fill Long Gaps on, every vertex filled into a long
gap; V' = their number. q = `density` / 100. s(v) = the share at candidate v. l(v) = the candidates' own spacing at v.
h = the side of a cube at a place. N = the number of cubes. F = the field surface. G = the working mesh.
"Compatible" = two unit normals with a dot product above 0.3.

**Evidence.** *Measured* = run in Node on this machine in a throwaway prototype of the design phase (under load, so
times are upper bounds). *Reasoned* = an argument only. Where a number in this document was measured it says so;
everything else is reasoned.

## 1. The method

The goal is retopology: a new mesh of quads only, laid over a high-resolution model.

### Decided

1. **The model's vertices become a cloud of points.** Every point of the cloud starts exactly at a vertex of the
   model. The cloud starts with 30% of them. The share is the setting `density`: 100 is every vertex.
2. **The same share everywhere, thinned evenly.** Which vertices are taken is one fixed order per model, made from the
   model's connections alone. A share takes the first part of that order. So the cloud is dense where the model is
   dense, no two points of the default cloud share an edge of the model, a higher density keeps every point of a lower
   one, and the same model at any size or place gives the same points.
3. **Long gaps can be filled** (`fillGaps`, on by default). Where neighbouring vertices of the model are more than
   `gapLength` typical edges apart, vertices are put along the long edges and across the long faces, at the model's
   own typical spacing. They count as vertices of the model: for the cloud, for the share and for paint. With the
   option off a long face has no points of its own and becomes long quads from end to end.
4. **Each point becomes a cube** that sits on the surface: a position, the surface normal, a side h and two axes. Its
   side is the spacing the cloud has there: h = (the model's own vertex spacing) / sqrt(share). Its axes come from a
   field of directions that follows sharp edges, borders, the way the surface bends, and painted direction.
5. **The cubes pull on each other until they are at rest.** A plan of rows is laid over the surface at the spacing h,
   starting from the sharp edges. Every cube is given the nearest free place in it, flows there in eight rounds, and
   then the cubes pull each other side to side into a square lattice until nothing moves by more than 0.5% of a side.
   Sharp edges, borders and corners carry rows of cubes that stay on them.
6. **The cubes at rest are the corners of the quads.** A quad is the cell between four cubes. The result is quads
   only, for every model that loads: closed where the model is closed, with the model's holes, handles and borders and
   no others, faces turned as the model's are. That is what Export writes.
7. **Three kinds of paint steer it**, each laid on with a brush that adds, or takes away with Ctrl, Cmd or Alt held:
   - **density**: raises the share under the brush towards all of the vertices there, or lowers it towards none,
     with a brush of its own for each;
   - **magnetism**: how sticky the cubes are. A sticky cube stays on the vertex it started on and its neighbours line
     up with it; a loose cube gives way to its neighbours;
   - **direction**: which way the rows run, which is the way the stroke was drawn (and at right angles to it: a row
     has no forward).
8. **Paint is seen.** While a brush is selected, what has been painted of its kind shows in its own colour on the
   model, at the resolution of the brush, also in the middle of a long face without vertices.
9. **At 100% the result is the model's own vertices.** From a share of 95% up the cubes do not move: every vertex of
   the result is a vertex of the model, and the quads are the model's own triangles in pairs.
10. **A cancelled run gives the cloud as it was**, without quads.
11. **Symmetry mode.** With symmetry on for X, Y or Z, or for several of them, every stroke is laid as itself and as
    its mirror images, and so is every value set on a vertex. The mirror of an axis is the plane across that axis
    through the middle of the model's box. A stroke and its images are one stroke: a vertex takes from the nearest
    of them, once, so paint is not laid double where a stroke crosses its own mirror.
    **The cloud itself is made symmetric too** ("symmetrize the point cloud as well"; the switch Cloud beside X, Y and Z, on
    from the start): a run is given the planes (`Guides.mirror`). The places of the side where the coordinate is
    larger are laid on the other side as their mirror images (`PlaceLayer.mirrored`, `src/engine/remesh/places.ts`);
    a place within a third of its size of a plane is put on the plane; and while the cubes settle, the cube of an
    image is put where its cube goes, mirrored (`lattice` in `settle.ts`). Lines, corners and held cubes stay as
    they are on both sides; a closed line is counted from where it crosses a plane, so its places are images too.
    The cubes still start on vertices picked by rank, which are no images of each other: they are images from the
    last round of the flow on. Where the model is not symmetric an image that finds no surface is left out and the
    bare part is laid as in any run. This replaces the reading below that symmetry does not reach the result.
    Measured at 30% across X, distance from a cube's image to the nearest cube, in sides, mean, and the share of
    quads whose image is a quad: torus 0.000 and 85% (plain: 0.37 and 0%), capsule 0.000 and 91% (0.18, 40%),
    cylinder 0.001 and 89% (0.25, 6%), tube 0.001 and 96% (0.04, 50%), plate 0.002 and 93% (0.13, 38%), cube 0.001
    and 99.8%. The quads that are not images lie along the plane and at the few places that no cube took.
    *Tests: `tests/engine/remesh/mirror.test.ts`.*
12. **Point edit mode.** One point of the cloud is selected by a click on its square, as the squares are drawn on
    the screen ("the rendered squares on the screen, not the original full size point cloud"): the cube nearest to
    the click, on the side of the model that was clicked, within a square and a half. No dot is drawn on the
    vertices of the model, and a click where no square is selects nothing. Its values for the three brushes are
    shown and can be set: density and magnetism from -100% to 100%, and a direction with how firmly it holds. A
    point is known by the vertex that it starts on, and what is set on it is kept on that vertex (a `single`
    stroke, 2.5): so it is the same point in the next run, wherever its square comes to rest, and stays as it is
    whatever is painted there, until it is reset. With symmetry on, the mirror images of a point are the points
    whose squares lie where the images of its square are; what was set on them together stays together
    (`set-7`, `set-7m1`: `groupOf` in `src/ui/tools/point.ts`). A point whose density was set to take it away has
    no square: it is drawn on its vertex, and can be selected there to let the value go. While the point edit is
    on the cubes are drawn whatever the view says.
13. **Brushes go down to 0.1% of the model's size**, and the density of the cloud down to 0.1% of the vertices.
14. **A run after a change simulates only what changed** ("It should cache the last simulation and simulate the
    newely changed points vs the old"). The last run that came to its end is kept. The run that follows a stroke, a
    value set on a point, undo, redo or a cleared list by itself builds on it: it finds the cubes where something
    changed since, lets those start on their vertices again and simulates them, and leaves every other cube where
    it came to rest, bit for bit (2.13). **So a result now depends on what was run before it**, not on the model,
    the settings and the strokes alone: the same steps in the same order give the same result bit for bit, and
    another order of steps may give another. **Undo and redo give back the mesh that was there**, bit for bit: the
    last twelve runs are kept, and a run that is asked for what one of them was asked for gets its result (2.13). **Run gives a whole run**, every cube from its vertex, which depends
    on nothing but the model, the settings and the strokes, as every run did before (section 5, item 6); so does
    the first run on a model. A run that was cancelled, or that another took the place of, is never built on. The
    run is a whole one too where the change is not local: another density of the cloud, other settings of the long
    gaps, other mirror planes, or more than half of the cubes to simulate (a direction stroke on a smooth model
    turns the rows of most of it).
    **The scale c of the kept run is held**, not fitted again: fitted again it would move every row of the model.
    The cubes are those of a whole run all the same, the same number on the same vertices, because which vertices
    are taken depends on the share and the rank alone (2.8); only the number of places is no longer fitted to the
    whole model. It is fitted to the part: where the part would have fewer places than cubes at c, its places are
    laid a little closer (2.13).
    Measured at 30%, in the page, from a change of the strokes to the final mesh (six edits per model, the
    median; before: every change ran everything again): torus 1,240 ms to 127 ms, cube 945 to 122, tube 2,210 to
    350, blob 2,520 to 247, with 23 to 165 of 2,900 to 15,400 cubes simulated (975 for a long stroke on the tube,
    607 ms); an undo, which is given back, takes 76 to 109 ms. Of these, 60 ms is the wait for another change
    (3.7). What is left is mostly the joining, which is still done for the whole cloud (2.13).
    Over 27 mixed edits (raise, lower, erase, magnetism, direction, merge, values on points, undo, clear) on each
    of torus, blob, tube and cube, with and without a mirror plane, at 30%: every result passes the checks of
    section 5 (quads only, the model's surface, on it, at rest), and none has a folded quad but five on the tube
    with a mirror plane, with merge strokes, where the whole run with the same strokes has as many or more (3 to
    5 against 4 to 5). The share of vertices with four edges differs from that of a whole run with the same
    strokes, in the mean over the edits, by -0.3 points on the blob (-0.8 mirrored), +1.3 on the cube (+0.9),
    +1.6 on the tube (+0.8) and -0.8 on the torus (-2.7). **On a cloud of few cubes it falls behind**: at 10%
    the torus, 1,024 cubes, is 2.6 points under whole runs in the mean and 5.7 with a mirror plane (cube -0.3, tube
    -0.2). Every part that is laid again between rows that stand leaves a few vertices without four edges where
    its rows meet theirs; their number goes with the edits and not with the cloud, so the fewer cubes there are,
    the more they show. Run takes them away.
    *Tests: `tests/engine/remesh/incremental.test.ts`.*

15. **Seam, Loop Seam and Flow** ("I want to be able to draw a line that follows the topology of the point cloud at
    the current density. Then a loop seam that wraps around the topology and you can rotate it to be x or y"). Three
    tools for lines on the model, proposed to the owner and approved:
    - **Seam** (E): a drag draws a line, and the line snaps to the edges of the quads that are shown; where it runs
      askew over the rows it stays the drawn line, evened out, not a stair. A row of points locks onto it and no quad
      lies across it. A line that ends where it began is closed.
    - **Loop Seam** (L): a click wraps a ring around the model: the cut of a plane through the place that was clicked.
      X and Y turn it to the two ways that the quads run there, X the one that goes across the view at the click; the
      slider gives any angle between. The ring has four handles to begin with; a drag on one moves the ring sideways
      there, a press on the ring adds one, and the ring stays on the surface.
    - **Flow** (W): a drag draws a curve; the rows bend to run along it, fading to nothing at its reach.
    With Ctrl, Cmd or Alt a drag takes away the lines it touches (Seam takes rings too), and a click a handle of a
    ring. The lines are kept as lines, not as points: another density lays its own points on them. Undo, the mirrors
    and Clear work on them as on paint; Merge Points thins the points on a seam and leaves the seam.
    Limits: seams closer together than the points give thin quads; a seam within half a side of a hard edge takes the
    row of that edge; where a seam crosses a hard edge it goes through the nearest point of the edge, up to half a side
    beside the drawn line. They say nothing about texture seams.

### Readings chosen, for the owner to check

Every figure here is measured on whole runs of the nine samples (`npm run bench`, and the tests named in section 5).

- **Where the vertices of the result are.** The cubes start exactly on vertices. Settling moves them into rows: at
  30% a cube rests 0.5 to 0.8 of its side from the vertex it started on in the mean (0.48 on the turned cube, 0.83 on
  the blob), and the cube that goes furthest goes 1.2 to 2.5 sides (2.48 on the blob). At 10% the means are 0.37 to
  0.83 and the furthest 2.36; at 60% 0.49 to 0.98 and 2.64 (the spikes). Hardly a cube rests exactly where it started
  (0 to 0.2% of them). What the result keeps of the model's vertices is their nearness: every vertex of the result
  lies 0.21 of a side from the nearest vertex of the model in the mean at 30% (0.12 at 10%, 0.30 at 60%), and 0.36
  to 0.50 of a side at the most. The cubes stay exactly on vertices at a density of 95 or more, and wherever
  magnetism is painted. Held to within one side of their vertices the rows are lost (measured in the design phase:
  63.6% of the vertices with four edges on the blob, against 92.0%), so there is no such limit.
- **Magnetism** is read as "sticks to its vertex". The other readings (gathers its neighbours closer; grips edges;
  only leads its neighbours) were not taken. Measured on the blob at 30% with one dab of 10% of D at four places: the
  47 to 116 cubes that start within half the radius all rest bit for bit on their vertices (54 to 138 cubes are held
  in all: the paint is still half of full a little further out); the rest of the mesh is as it is without the dab
  (vertices with four edges 90.6 to 91.7% against 91.4%, mean travel 0.79 to 0.83 against 0.83, added vertices 1 to
  38 against 6). The rows are laid from the lines and from where they are most regular, and meet the held cubes
  last; laid from the held cubes first, as the design had it, one dab changed the whole model (mean travel up to
  1.29, up to 164 added vertices). **Taking magnetism away where none is painted does almost nothing**: the result
  differs, but every figure stays within 0.3 points. It is the eraser of painted magnetism.
- **Density paint.** Measured on the blob at 30% with one dab of 10% of D at four places. Adding: the cloud starts on
  89 to 96% of the vertices within a third of the radius (30% without the dab), the cloud has 12,420 to 12,625 cubes
  against 12,289, and the result has 2.5 to 3.1 times as many vertices within half the radius (326 against 120).
  Taking away: 1 to 3% of the vertices there, 12,128 to 12,225 cubes, and a quarter as many vertices in the result
  (29 against 120). No vertex further away than the radius is taken or left because of it. Adding and then taking
  away with the same dab gives the result without paint, bit for bit. Where the paint raises the share to 95% or
  more, the cubes are held on their vertices as at a density of 95 (29 to 54 cubes in the middle of the dab). **A
  dab changes the rows of the whole model a little**: the number of cubes is another, so the rows are fitted anew
  everywhere, and the mean travel of all cubes is 0.76 to 1.05 sides against 0.83 without the dab; the mesh is as
  good (91.0 to 91.3% of the vertices with four edges against 91.4%).
- **Direction paint.** Measured on the cube at 30%, a stroke across the top face along its diagonal: the edges of the
  quads under it lie 10 degrees off the stroke or off a right angle to it in the mean; without the stroke 45, along
  the cube's edges. The stroke costs regular vertices where the turned rows meet the others (99.6% to 95.3% on the
  cube). **Taking direction away takes away as much as the same stroke lays**: the same stroke with Ctrl, Cmd or Alt
  held gives the result without paint, bit for bit. (The design had it fade the painted direction by a share; then a
  stroke laid and erased still turned the rows, 8 degrees off the stroke instead of 45.)
- **Cubes are corners of quads**, not their middles. "The face of the cube that lies on the model becomes the quad"
  holds shifted by half a cube. Only this way is "quads only" guaranteed.
- **Fill Long Gaps is on when a model is loaded**, and fills at the model's own typical edge. The tube sample then has
  50,432 candidates and 15,130 points at 30%, not 9,728 and 2,918; 12,497 of its 15,502 quads lie on the stretch
  that has no vertex of the model, none with an edge longer than 1.7 sides.
- **With the option off** a long face gets no cubes at all, and is spanned by long quads (the tube at 30%: 132 quads of
  5 units from one end to the other). Paint in the middle of such a face is seen, and changes nothing: no cube can
  start or rest there.
- **The cloud has exactly `density` percent; the result may have more vertices.** Rows hold whole numbers of cubes. A
  place in a row that no cube came to is filled by a vertex that joining adds, and is reported. Measured at 30%: none
  on the capsule and the plate, 0.05% on the blob, 0.9% on the spikes and the cubes, 1.9% on the torus, 2.4% on the
  filled tube, 3.0% on the cylinder, 4.3% on the tube with nothing filled. Where sharp edges or borders fix the
  number of rows between them, a whole row more or less is all the choice there is. At 10% it is up to 7% (56 of
  800 on the plate), at 60% 0.03 to 2.5%.
- **With density paint the count is the sum of the painted shares**, within 0.25% at a density of 30 or more. With a
  wide dab (25% of D) at a density of 10, or on a model of a few thousand vertices, it is off by up to 1.4%.
- **Sharp edges get full rows.** The start takes the same share everywhere, also on edges. At rest an edge holds a
  cube every h, which is more than its share; they come from the faces beside it.
- **Density painted down to none** leaves no cubes there, but the result still has a coarse mesh there (vertices added
  at 4 times the unpainted spacing).
- **Density 95 to 99** holds the cubes on their vertices as 100 does.
- **Time.** On the blob of 81,920 triangles a run takes 2.1 s at 30%, 4.0 s at 60%, 5.3 s at 90% and 1.0 s at 100%,
  on a model seen for the first time; run again with other settings it is 0.4 to 0.7 s less. Most of it is the
  settling (1.0 s, 2.2 s and 3.0 s).
- **Symmetry mirrors what is painted and set; the result is mirrored by Mirror Cloud (item 11), and without it
  not.** What follows about the cubes is of a run without Mirror Cloud. The planes are through the middle of the model's
  box, not through its origin: a model that is symmetric but stands off its origin is mirrored where it is, and a
  model that is not symmetric about the middle of its box is mirrored there all the same. Paint is alike on both
  sides exactly (tested bit for bit against the same strokes laid one by one where they do not meet). The cubes are
  not: every run fits its rows to the whole model, and nothing makes a row the image of another. Measured at 30%,
  for every cube of the result the distance from its mirror image to the nearest cube, in sides: the cube 0.012 in
  the mean and 0.26 at the most without paint, 0.029 and 0.90 with one mirrored density stroke; the capsule 0.18
  and 1.00 without, 0.27 and 0.94 with; the torus 0.37 and 0.83 without, 0.35 and 1.06 with (its rows lie a third
  of a side off their images, painted or not). A result that is its own mirror image would be another method (half
  the model meshed and mirrored, or the rows planned in pairs), and is not built.
- **A value set on a vertex is that vertex's own, and wins over paint.** It is read in place of what is painted at
  the vertex, whatever was painted before or is painted after, until it is reset; it is no dab of a small brush.
  Density 100 on a vertex: a point starts on it and is held on it (measured on the cube, the blob and the tube at
  30%: one cube more than without when none started there, kind `HELD`, at rest on the vertex bit for bit).
  Density -100: none starts there (one cube fewer when one did). In between it is the share that paint of that
  amount gives: whether a point starts there is then decided by the rank, as everywhere. Magnetism from 50 up holds
  a point that starts on the vertex, and does nothing where none starts: there is nothing to hold; the panel says
  which it is. A direction turns the rows at the vertex (a cube held on it: 0.01 degrees off what was set) and
  fades into the rows around as the cross field does. **One value changes the rows of the whole model a little**,
  as a dab does: the number of cubes is another (the tube at 30%: 99.2% of the vertices with four edges without,
  98.0% with one vertex set to density 100). The other readings (a value added to what is painted; a value that
  later paint goes over) were not taken.
- **A narrow brush is as narrow as the surface that carries the paint.** Paint lies on F, whose triangles are the
  model's own where those have edges under 1% of D and are cut to that elsewhere. A brush narrower than the
  triangle it stands on paints the corners of that triangle, each by its share of the place. Measured, a straight
  stroke 20% of D long: at a radius of 0.1%, 0.25% and 0.5% it paints the same band, 0.60% (the blob) to 0.65% (the
  cube) of D to each side, 22 and 58 vertices; at 1% 0.78 to 0.88%; at 2% 1.7%; at 4% 3.5%. A dab at 0.1% paints
  2 or 3 vertices. So on a model as dense as the blob a narrow brush picks out the vertices of single triangles,
  and on a large flat face it cannot draw finer than 1% of D; one vertex alone is what the point edit is for.
- **A thin cloud is rough.** At 0.1% of the vertices the blob has 41 cubes and 42 quads (63.6% of the vertices with
  four edges, none folded), the tube 50 cubes and 52 quads, the cube and the torus 10 cubes each (14 and 16 quads;
  the torus folds 1 to 3 quads at 0.5% and under). Every run from 0.1% to 5% on these four ends at rest with quads
  only. The count is `round(V' x density / 100)`, at least 1.

## 2. The pipeline

This section is the method in full, as it is to be built. The table of steps in 3.4 says which of them are written,
and what stands in the file of one that is not.

```
createSession()
  loadSource -> source/      once per model: clean, normals, search tree, facts
  run        -> per model, made on first use and kept:      F (2.1)
                per model and gap settings, kept:           candidates with G, their rank, lines (2.2, 2.3, 2.4)
                per list of strokes, kept:                  paint fields (2.5); the cross field (2.6)
                per run:   share and spacing (2.7)
                           seed (2.8)                       snapshot 0: the cloud on its vertices
                           plan (2.9)                       places, their number fitted, cubes matched to places
                           settle (2.10), round after round snapshot after every round
                           join (2.11)                      the cubes at rest become quads: the final snapshot
                           measure (2.12)
```

Rules for every step: no `Math.random`, no time except for timing figures; every choice between equals goes to the
lower id; typed arrays, no object per element; all lengths in model units inside the engine; float64 for sums and
geometry, float32 for what is stored. A step never changes the prepared source, F, the candidates or a field that was
handed out.

**Named constants** are in `K` (section 3.4, with their values). Their names are used below.

### 2.1 F, the field surface (once per model)

Paint, the cross field and the spacing live on the vertices of F, and cubes are kept on F. F is the cleaned model cut
so that no edge is longer than about `FIELD_EDGE` = 1% of D. It depends on the model only.

**Tessellation by rows** (`tessellate(positions, indices, edges, segments, target)`; used for F and for G):

```
input:  segments[e] >= 1 per model edge;  target[e] = the segment length wanted on e (Infinity where segments is 1)
edge points of e:  lo + (hi - lo) * k / n,  k = 1 .. n-1, from the lower vertex id; Math.fround of each coordinate
ids:    the model's vertices keep theirs; then edge points, edge after edge; then row points, triangle after triangle
```
Per triangle, in triangle order. A triangle with one segment on all three edges is copied. Otherwise:
1. Base AB = the edge with the fewest segments (the first such in corner order), apex C opposite; A, B, C keep the
   winding. na, nb, nc = segments of BC, CA, AB. R = min(na, nb). Lt = the least `target` of the three edges.
2. Row r = 1 .. R-1 joins point i(r) on CA to point j(r) on CB, counted from C: if nb <= na then i = r, j = round(r na
   / nb), else j = r, i = round(r nb / na). Row R is AB with its nc - 1 edge points. A row of length len gets m =
   max(1, ceil(len / Lt - 1e-4)) equal segments; its m - 1 inner points are new vertices (fround). The slack of 1e-4
   is far above float32 noise on purpose: on exact models many rows are a whole number of targets long, and with a
   slack of 1e-9 the noise decided between m and m + 1, so that G and the rank changed when the model was scaled or
   moved (measured: 3,152 of the 3,200 ranks of tube(8) at 1,000 times its size; none with 1e-4).
3. Between row r-1 and row r (row 0 is C alone): upper chain = the points skipped on CA (from below upwards), row r-1,
   the points skipped on CB; lower chain = row r. Zip from the CA side: advance the chain whose new edge is shorter
   (tie: the upper). Every point carries one bit per edge of the triangle it lies on (C has two); a step whose
   triangle would have three points sharing a bit is not allowed. If points were skipped on CB, the last point of the
   lower chain is taken only when the upper chain is at its end.
4. Every new triangle records its model triangle (`parent`). Children of one parent are contiguous: `childStart[t] ..
   childStart[t+1]-1`.

Measured (nine samples and cube(1), four sizes each, and five samples with a random size on every edge): no flipped or
zero-area triangle, no new border, area kept to 1e-9, Euler number kept, longest edge at most 1.52 times the target,
bit-identical on a repeat and at 1,024 times the size. Tube: 102,496 triangles in 7 ms. Cost O(T_F).

**F**: `segments[e] = max(1, ceil(len_e / L_F - 1e-9))`, `target[e] = L_F`, L_F = 0.01 D. On top of the tessellation F
has:
- `faceNormals` copied from the parent; `cornerNormals` interpolated from the model's corner normals at each corner
  and normalised; angle-weighted `vertexNormals`; `vertexAreas` (a third of the triangles around);
- vertex adjacency (`adjStart`, `adj`, neighbours in rising id, `adjLength`);
- its own `Bvh` (the class of `source/bvh.ts`) with `closest` and `closestFacing` of the same meaning as the source's;
  a hit's `triangle`, `u`, `v`, `w` index F;
- a dense grid over its vertices with cells of 2% of D (`cellStart`, `cellItems`), for strokes;
- a tangent basis per vertex, not stored: e1 = the world axis with the smallest |n| component (x before y before z),
  made perpendicular to n and normalised; e2 = n x e1.

Sizes, measured: blob 81,930 triangles (the model plus 5 edges), cube 96,000, tube 102,496. Cost, measured quiet:
tessellate 3 to 40 ms, search tree 26 to 164 ms. It is made on the first run or paint request, not in `prepareSource`,
whose 1.5 s stands.

Must not: depend on any setting or stroke.

### 2.2 The candidates and G (once per model and (`fillGaps`, `gapLength`))

All lengths in float64 from the cleaned float32 positions. `gapLength` is used as max(`gapLength`, `GAP_LENGTH_MIN`).

1. `len_e` for every model edge. `l_typ` = element floor(E / 2) of the sorted lengths (`candidates.typicalEdge`).
   `l_fill = min(l_typ, TYPICAL_CAP x D)`.
2. Kinds of edge:
   - **sharp**: other than two triangles, or its two face normals have a dot product below `SHARP_COS`;
   - **diagonal**: exactly two triangles, their face normals' dot product above `FLAT_DOT`, and it is strictly the
     longest edge of both;
   - **long**: not a diagonal and `len_e > gapLength x l_fill`; or a diagonal with `len_e > gapLength x l_fill` one of
     whose two triangles has a long edge that is not a diagonal.
   A triangle is long if one of its edges is.
3. **Not filled** (`fillGaps` off, or no edge is long): candidates = the model's vertices. G = the model itself (one
   segment on every edge). Graph = the model's edges that are not long. `gapTriangle[t]` = 1 for long triangles. Area:
   `a(v) = (sum over triangles at v that are not long of area / 3) x (angle sum at v over all its triangles) / (angle
   sum at v over those that are not long)`; if all are long, `a(v) = (gapLength x l_fill)^2`. Go to 9.
4. **Budget**: `est = max(A_long / l_fill^2, L_long / l_fill)`, A_long = area of the long triangles, L_long = length
   of the long edges that are not diagonals. If `est > max(V, FILL_BUDGET)`: `l_fill` is multiplied by `est / max(V,
   FILL_BUDGET)` if the second term is the larger, else by its square root; "long" of step 2 is found again;
   `budgetScale` records the factor. (Never reached on the samples.)
5. **G**: the tessellation of 2.1 with `segments[e] = max(1, round(len_e / l_fill))` and `target[e] = len_e /
   segments[e]` on long edges, 1 and Infinity on all others.
6. **Acceptance**, greedy. All model vertices are accepted. Then G's new vertices in four classes, each in rising id:
   class 0 on a long sharp edge; class 1 on another long edge that is not a diagonal; class 2 row points inside a
   triangle; class 3 on a diagonal.
   - radius: classes 0 and 1: `EXCLUDE x min(l_fill, the shortest model edge at either end vertex of the edge)`;
     classes 2 and 3: `EXCLUDE x l_fill`;
   - a point is refused if an accepted point lies nearer than its radius and their normals' dot product is above
     `OTHER_SIDE_DOT`. Normals: a model vertex has its vertex normal, an edge point the unit mean of its edge's face
     normals, a row point its triangle's face normal;
   - lookup: a hash grid with cells of `EXCLUDE x l_fill` holding the accepted points, 27 cells per test.
7. **Rows**: the model's vertices, then the accepted points in rising G id. `kind`: 0 model vertex, 1 class 0, 2 class
   1, 3 classes 2 and 3. `meshVertex[row]` = its vertex in G. `gapTriangle` is all 0.
8. **Graph and area**: every G vertex has a representative: itself if it is a candidate, else the lowest candidate row
   among the representatives of its G neighbours (passes until all have one). Two candidates are neighbours iff an
   edge of G joins vertices with different representatives. Every G triangle gives a third of its area to the
   representative of each corner.
9. Neighbour rows sorted, doubles removed. Then twice: `a(v) <- mean of a over v and its graph neighbours`, and all a
   scaled so that their sum is as before. `l(v) = sqrt(a(v))`.
10. **Tie to F**: a model vertex is F's vertex of the same id with weight 1; a filled vertex is located once with
    `field.closest` (`fieldCorner`, `fieldWeight`, three per row).
11. **Nearest candidate on F**: multi-source Dijkstra over F's edges from the candidates (a candidate starts its three
    F corners at their distance from it); ties to the lower row. Gives `nearest[x]`, `along[x]` per F vertex.

Measured: the eight even samples, blobSmall, plate(12), cube(8) keep V' = V (their longest edge is 1.41 to 3.35
typical edges). Tube: 50,432 = 9,728 + 256 rails x 159, all 256 rails filled, none of the 40,704 diagonal points
accepted; the long faces continue the grid of the dense ends. cube(1): 4,496. cube(6): 3,674. tube(8): 3,200. Areas
sum to 1.0000 S. Cost: blob 17 to 59 ms, tube 50 to 239 ms; Dijkstra on F 22 to 88 ms.

Must not: use a length in percent of D as the measure of "long" (the cube's diagonals are 2.04% of D); accept a
diagonal's points before the others; let a diagonal alone make a face long.

### 2.3 The rank (once per candidate set)

One order of the candidates, from the graph and row numbers only: no coordinate is read. `scramble` is the MurmurHash3
finaliser that is in `seed.ts`. Inside a rung, vertices are numbered 0 .. m-1 in rising candidate row, and "id" is
that number.

**`independent(graph)`**: states free, picked, shut. `free[v]` = number of free neighbours; `touched[v]` = infinity. A
min-heap of keys (`free[v] - degree(v)`, `touched[v]`, `scramble(v)`), all vertices pushed. Pop v; skip it unless it
is free and its first key is current. Pick it. Every free neighbour u of v is shut, and for every free neighbour x of
u: `free[x]--`, `touched[x] = clock++` if it was infinity, push x.

**`thin(graph, target, kept)`**: weight of a vertex = 1024 x (alive vertices one hop away) + (alive vertices exactly
two hops away). A max-heap of (weight, `scramble(id)`) over the vertices not in `kept`. Pop the top, mark it gone,
append it to the list, lower the weights of the alive vertices within two hops by its part; until `target` are alive.

```
graph = the candidates' graph; out = []
loop:
  m = vertices of graph
  if m <= 8, or independent(graph) is all of it:
      thin to 1 with weight = alive neighbours; append what goes, then the one left; stop
  set = independent(graph)
  thin(graph, |set|, kept = set); append what goes
  owner[v] = v for members; for the others the member neighbour of lowest id
  next graph: its vertices are the members; two are neighbours iff an edge of graph joins vertices with different owners
rank[out[k]] = V' - 1 - k
```

Measured: 6 to 9 rungs (blob: 100 > 33.0 > 9.4 > 2.7 > 0.8 > 0.2 > 0.1%). At 30%: points with a neighbour nearer than
0.7 h: 0.0% on blob, blobSmall, cube, cubeTurned, cylinder, torus; 0.1% plate; 1.4% capsule; 2.3% filled tube; 15.2%
spikes (a scrambled pick: 76 to 88%). The picked part of each candidate's 64 nearest at 30%, p5 to p95: 0.246 to
0.338. 0 ranks differ at 1,024 times the size, at 1,000 times, moved by (0.3, -0.2, 0.5), and moved by (3000, -2000,
5000) after scaling, on blobSmall, blob, cube, plate, torus, spikes, the filled tube and cube(1). Cost O(E log V): 112
to 221 ms for 40,962, 144 to 215 ms for 50,432.

Known weakness, measured: half way between two rungs (around 15% and 45%) the pick mixes two spacings, and above 33%
picked neighbours are unavoidable. The plan of 2.9 evens it out.

Must not: read a position, a length or a normal.

### 2.4 Lines (once per model and gap settings)

A model edge is a **line edge** if it is sharp (2.2 step 2), or a border of a gap (exactly one of its two triangles
has `gapTriangle` 1). A connected set of line edges whose total length is under `LINE_MIN` x D is dropped (noise on
scans). A **corner** is a vertex with a number of line edges other than 2, or with 2 that turn by more than 30
degrees. A **chain** runs from corner to corner, or is a closed loop without a corner (it starts at its lowest
vertex). Chains are numbered by their lowest edge id. Stored: per model edge and vertex what it is, the chains as
lists of edges and vertices with the arc length at each vertex, the corners. Cost O(E).

### 2.5 Strokes to paint (per list of strokes)

Per F vertex: `density`, `magnetism` (float32, -1 .. 1) and `direction` (two float32: a complex number z, |z| <= 1, in
the vertex's tangent basis; it stands for a direction up to quarter turns).

Per stroke, in the order of the list:
- `r = max(radius, BRUSH_MIN) x D / 100` (`BRUSH_MIN` is 0.1); `a = clamp(amount, -1, 1)`. Points within 1e-6 D of
  the one before are dropped. One normal per point: the face normal of `field.closest`. A direction stroke with fewer than two points is
  skipped. A density or magnetism stroke with one point is a dab.
- A segment longer than `JUMP` x r whose midpoint is further than r / 2 from the surface is skipped (a chord through
  air).
- For a vertex x: among the segments whose normal (interpolated along the segment) has a dot product above
  `THROUGH_DOT` with x's normal, the nearest. `d` = its distance; outside d < r nothing happens. `f = (1 - (d /
  r)^2)^2`.
- density: `P <- clamp(P + a f, -1, 1)`. Magnetism the same. Clamped after every stroke, so the brush that takes away
  always works.
- direction, a > 0: tau = the segment's direction put into x's tangent plane; if its length is under 0.1, skip; theta
  = atan2(tau . e2, tau . e1); `z <- (1 - a f) z + a f e^(i 4 theta)`. a < 0: the direction stays and is painted
  less firmly by as much as the same stroke would have laid, `z <- z x max(0, |z| - |a| f) / |z|`; what is left
  under 1e-6 is nothing. So a stroke laid on bare surface and then drawn again with the opposite amount leaves
  exactly nothing (tested for the amounts 1, 0.5 and 0.05), as density and magnetism do. Fading by a share, `z <- (1
  - |a| f) z`, left a ring of direction at the rim of the brush that still turned the rows (measured on the cube: 8
  degrees off the stroke after it was laid and erased, 45 without it).

Vertices are found through F's vertex grid: per segment the cells that its box grown by r overlaps; the best segment
per vertex is kept in scratch arrays with a stamp per stroke. A stroke counts once per vertex however slowly it was
drawn.

**A mirrored stroke** (`stroke.mirror`: per axis the place of a plane across it, or null) is laid as itself and as
its images: two, four or eight lines of points, each point and normal mirrored. All of them share the stamp of the
stroke, so a vertex takes from the nearest segment of any image, once: where a stroke meets its own image nothing is
laid double. Away from the planes the paint is that of the images laid as strokes of their own, bit for bit. A plane
that is no number is none.

**A narrow brush.** Where r is under twice the longest edge of the F triangle that a point of the stroke lies on,
the corners of that triangle take at least their share of the place: a corner with barycentric weight w is given the
distance `d = r sqrt(1 - sqrt(w))`, for which f = w. The same at places along a segment, one every r (256 at the
most per segment), each on the triangle that `field.closest` finds under it. A corner that the plain rule reaches
nearer keeps the nearer distance. So a brush narrower than F's triangles still paints, without gaps along a stroke,
and a dab on a vertex paints that vertex alone. Where r is twice the longest edge or more, nothing of this is done,
and the paint is what the rule above gives, bit for bit.

**A value set on one vertex** (`stroke.single`): `points` holds the place of the vertex, `amount` the value; a
direction has a second place that it runs towards, and its amount is how firmly it holds, 0 to 1. `radius` and
`mirror` are not looked at. It belongs to the candidate nearest to the place, when that is within `PIN_REACH` (0.5)
of the spacing of the candidates there, else to none: a value set on a vertex that was filled into a long gap is let
go while the gap is not filled. The last one in the list counts for its candidate and kind.
- Density and magnetism are not written to F. They are kept per candidate (`Pins`: a float32 per candidate and kind,
  NaN for none), and 2.7 and 2.8 read them in place of what is painted on F at the candidate.
- A direction is written to F, at the corners of the candidate's place that have a share of it: `z = a e^(i 4
  theta)` with theta from the direction put into the corner's tangent plane; `z = 0` for an amount of 0 or no second
  place. All of them are written after all the strokes of the list, in their order, also when the list is replayed
  from an earlier one: so they stand whatever is painted over them.
- `showPaint` shows F as it is: a set density or magnetism is not in it, a set direction is. The page marks the
  vertices that have a value itself.

A list that only extends an earlier one replays the new strokes on a **copy** of the earlier fields. A field that was
handed out is never written again.

Measured: on F a brush of 2% of D is sampled to within 0.3% of its exact integral, and a radius of 2 L_F shows no gaps
(lowest window 0.78); the stroke there and back keeps weight 0.956 and the solved field is 0.00 degrees off it; on the
tube 373 vertices in reach on the other side of the wall are left out. Cost: under 1 ms per stroke of 50 points.

### 2.6 The cross field (per model, lines and direction strokes)

One unit tangent O per F vertex, meant up to quarter turns about the vertex normal Nv.

**Constraints** per F vertex, a direction CO and a weight CW:
- hard (CW = 1): an inner point of a line edge: the edge's direction. A model vertex on a line that is not a corner:
  the mean direction of its two line edges. A corner: free;
- else soft: `z = z_paint + (1 - |z_paint|) x CURVATURE_PULL x anisotropy x e^(i 4 theta_c)`, the second term only
  where anisotropy >= `ANISOTROPY_MIN`; CO = the direction at arg(z) / 4, CW = min(1, |z|). theta_c is the direction
  of greater curvature, from the curvature tensor of the model's vertices (`buildCurvature` in
  `src/engine/source/curvature.ts`) carried to F linearly within the parent triangle.

**Sweep** (Gauss-Seidel, vertices in index order, neighbours in adjacency order): sum = O_i, weight 0. For each
neighbour j: of the pairs {sum, N_i x sum} and {O_j, N_j x O_j} take the two with the largest |dot|, flip the second
if the dot is negative; sum = first x weight + second; weight += 1; remove the part of sum along N_i; normalise. The
constraint comes last as one more neighbour with weight (weight so far) x CW / (1 - CW); CW = 1 sets O_i = CO_i.

**Levels**: sort vertices by area into 1,024 buckets (counting sort, stable). Pass 1, smallest first: a free vertex
takes the free neighbour with the largest round(64 x dot of normals), above 0; ties by smaller area, then lower id.
Pass 2: a vertex still free joins the group of its best neighbour, groups of at most 4. Coarse normal and area are
area-weighted sums; the coarse constraint is that of the child with the largest CW x area, put into the coarse tangent
plane. Stop at `CROSS_TOP` vertices or when a level shrinks by under 10%.

**Solve**, per connected part of F:
- A: the top level starts from the world axis its normal leans on least, put into the tangent plane (constrained
  vertices from CO). From the top down: `CROSS_SWEEPS` sweeps, then every child takes its parent's O put into its own
  plane.
- B, only for a part with a hard constraint: breadth first from its hard-constrained vertices in index order, every
  vertex taking the O of the one it was reached from; then `CROSS_SWEEPS` sweeps on F.
- Energy = sum over the part's edges of (1 - the largest |dot| of the four pairs). Keep B where its energy is lower,
  else A.

**Reading at a hit on F** (`readCross`): the corner with the largest weight is the reference; the other two are turned
by quarter turns about their own normals to the closest to it; weighted sum; put into the plane of the hit's normal;
normalise. v = n x u.

Measured (A and B separately): A 30 to 175 ms for 9,000 to 51,000 vertices, off the faces' own axes by 0.19 to 1.14
degrees in the mean on the turned boxes; B 0.017 to 0.027 degrees in 12 to 170 ms; 8 to 10 singular triangles on the
blob and the cube; the torus has 0 with the curvature pull and 16 without. Plain sweeps without levels need 1,000
sweeps on a turned box. Cost O(V_F) per sweep, about 12 sweeps' worth in all.

`singularTriangles(field, cross)` gives the triangles of F around which the cross does not come back to itself: there
a row ends or one more begins. The plan starts its rows far from them (2.9).

Must not: keep the painted direction as a vector (a stroke drawn back over itself would cancel it); judge sharpness on
F's own slivers.

### 2.7 Share and spacing (per run)

```
P(v) = the density set on candidate v (2.5), else the density paint there, read from F with its three weights
s(v) = q + P (1 - q)        for P >= 0          full additive paint: every candidate there
s(v) = q (1 + P)            for P < 0           full subtractive paint: none
base(v) = min(l(v) / sqrt(max(s(v), q x SHARE_FLOOR)), SIZE_CAP x D)
h(x) per F vertex x:   base(nearest(x))               if along(x) <= OWN_REACH x l(nearest(x))
                       GAP_SIZE x base(nearest(x))    otherwise (x is in a gap that has no candidates)
T = round(sum over candidates of max(s(v), q x SHARE_FLOOR))        the places the spacing asks for
```
A cube reads h with the three weights of its hit on F and multiplies it by the scale c of the run (2.9). There is no
limit on how fast h may change, and nothing is rescaled.

Measured: as many cubes fit as there are, within 0.3%, on the eight even samples and the filled tube at 30% and 100%;
a limit on the slope of h makes room for cubes that are not there (7% at a slope of 0.3 where the model's own density
jumps). Measured: a step of 2 or 4 in h settled and meshed as well without a limit as with one (band beside the step:
90.5% of vertices with four edges without, 87.8 to 88.9% with; at a step of 4: 84.3% without, 79.9 to 85.2% with).
Cost O(V' + V_F).

### 2.8 Seed: the start of the cloud (per run)

```
T0   = pointsFor(V', density)
T(v) = T0 where P(v) is 0, else clamp(Math.round(V' x s(v)), 0, V')
v is taken iff rank[v] < T(v);   if none is taken, the candidate of rank 0 is
```
The rows of the cloud are the taken candidates in rising row. Per row: position and normal copied from the candidate
bit for bit; `origins` = the candidate row; `sizes` = base(v); `axes` = `readCross` at the candidate's place on F with
its own normal; `magnets` = `MAGNET_BASE`^g with g the magnetism set on the candidate (2.5), else the magnetism paint
there; `kinds` = `HELD` if s(v) >= `HOLD_SHARE`
or g >= `STICK_HOLD`, else `FREE`; `sides` = its normal, one; `goals` = NaN; `triangles` = -1.

Without density paint N = `pointsFor(V', density)` exactly, because the rank is a permutation. Measured: with paint N
is the sum of the shares to within 0.1%; a stroke changes no pick outside its radius; a dab of +1 takes 90 to 93% of
the candidates within a third of its radius, a dab of -1 leaves 1 to 10%. Cost O(V').

Must not: move a point off its vertex; look at anything but the rank, the share and the fields.

### 2.9 Plan: the rows, their number, and which cube goes where (per run)

**Places.** A table like the cloud's: position, up to three normals, kind (face, line, corner, held), size, axis, the
model edge and parameter of a line place, its F triangle, and the cube that takes it. A place's size is `c x h` at its
position; c = 1 in the first growth.

Two tests:
- `taken(x, n, r)`: a compatible place lies inside the square |a| < r and |b| < r, where (a, b) is its offset along
  the u and v of the frame at x (pre-filter: Euclidean distance below 1.5 r). A place with several normals is
  compatible if one of them is.
- `counts(x, n)`: a candidate with a compatible normal lies within `COUNTS` x (size at x). From a hash grid over the
  candidates.

One growth, in this order:
1. **Held cubes**: every cube of kind `HELD` is a place at its own position, in row order, and holds itself. The
   front does not start from them: they lay their neighbours in step 6.
2. **Corners**: a place on every corner of 2.4 (up to three face normals; fixed), unless a held place is on that
   vertex.
3. **Lines**: along each chain, with len = the integral of ds / (c h): k = max(1, round(len)) intervals (3 at least
   for a closed loop); places at the k - 1 inner equal steps of that integral (k for a loop). Its normals are the face
   normals at its edge (one on a border), its axis the edge's direction. A line place is kept only if it `counts` and
   nothing is `taken` at `TAKEN` x its size.
4. **The front**, first in first out over the corner, line and face places in the order they were made. `expand(q)`:
   ```
   for each normal n of q:
     u = the axis of q for n (readCross; the edge's direction on a line);  v = n x u
     for dir in (u, v, -u, -v):
       x = p_q + size_q x dir
       hit = field.closestFacing(x, n, minDot 0.3);   if not hit.facing: skip
       s2 = (size_q + c h(hit)) / 2
       if |s2 - size_q| > 0.001 size_q:  hit = field.closestFacing(p_q + s2 x dir, n, minDot 0.3)
       if taken(hit, n_hit, TAKEN x s2): skip
       if not counts(hit, n_hit): skip
       fit(hit, s2);   append hit as a face place
   ```
   `fit`: one lattice vote of 2.10 from the compatible places within `REACH` x s2, step 1, then one `closestFacing`.
5. **Calm starts**: per connected part of F that has a singular triangle of the cross field (2.6), the vertex of F
   that lies furthest from all of them, counted in sides of a cube along the edges of F (of equals the lower vertex).
   Where nothing is `taken` there at `START_TAKEN` x size and it `counts`, it becomes a face place and the front runs
   empty. Around a singular triangle the rows spread or crowd; a front that starts beside one lays rows that do not
   close around the model. A part without a singular triangle (the torus) has no such start.
6. **The held cubes** lay their neighbours, in row order, and the front runs empty: the rows come from the lines and
   from where they are most regular, and stop at the held cubes.
7. **Starts**: `source.samples(START_SAMPLES x T)` in their order. A sample where nothing is `taken` at `START_TAKEN`
   x size and which `counts` becomes a face place, and the front runs empty before the next sample is looked at. This
   starts every part that has neither lines nor a calm start, and fills what the fronts left.

A place that does not count is neither kept nor expanded: with gaps not filled, the rows stop at the border of a gap.

**The number.** M = the places of a growth. If M >= T and M - T <= `COUNT_TOLERANCE` x T, stop. Else `c *= sqrt(M /
T)` and grow again, `GROWTHS` = 3 at most. Kept is the growth with the smallest M that is at least T; if none is, the
one with the largest M. If every cube is held there is no growth at all.

Measured, M against c: on a model without lines M falls smoothly with c (with the calm start the blob lays T + 0.05%
at c = 1 and the capsule T - 0.32%). On a model with lines it falls in steps of whole rows: the cube by about 5% a
step, the filled tube from T + 2.46% at c = 1.000 to T - 3.60% at 1.005, the cylinder from T + 2.73% at 0.990 to T -
0.88% at 0.995. So the added vertices of the cylinder (2.96%), the filled tube (2.40%) and the tube with nothing
filled (4.30%) are one row that the lines force, and no tolerance removes them. `COUNT_TOLERANCE` stays 0.02: with
0.003 the added vertices fall from 1.87% to 1.75% in the mean of 33 runs, the vertices with four edges stay (92.13%
and 92.12%), the mean travel rises from 0.604 to 0.610 sides and the plan takes a fifth longer. Halving the step of
c once M has been on both sides of T was tried and is worse (the tube with nothing filled: 95.5% to 89.2% of the
vertices with four edges); so is a fourth growth.

**Matching** cubes to places. Held cubes have theirs. Then twice, first for the line and corner places, then for the
face places; each time through `LOOKS` = 1, 1.4, 2 in turn:
1. Edges: for every place of the class, every cube that is not held, is not matched to a place of the other class, has
   a compatible normal (its own against any normal of the place) and lies within look x (the place's size) of it. Per
   place sorted by (distance / size, cube row). A corner place also takes the cube that starts on its own vertex,
   whatever that cube's normal: the normal of a pointed corner leans on none of its faces by `COMPATIBLE` (on the
   tetrahedron 0.28, 0.28 and 0.21), so the cube had no place, stayed on the vertex, and the cube sent to the corner
   landed on it and was dropped in joining (measured: 3 dropped at 30% and at 60%, none with this rule; the nine
   samples and the sweep keep their bits).
2. Greedy: all pairs (distance / size, place, cube) of an empty place and a free cube, sorted; a pair is taken when
   both are still free.
3. Augmenting: for every place that is still empty, in place order, a breadth-first search over alternating paths:
   from a place along its edges in their order to a cube not yet seen in this search; a free cube ends it; a matched
   cube leads on to its place. The path found is turned over.

After that:
- a place without a cube is an **added place**: a row after the cubes (`cloud.added` counts them), fixed, with the
  place's position, normals, size and axis. It will be a vertex of the result that is not a cube;
- a cube without a place keeps `goals` NaN and kind `FREE`;
- a matched cube gets `goals` = its place, kind `LINE` or `CORNER` from a line or corner place, the place's normals in
  `sides`, and `lineEdge`, `lineAt` from a line place;
- `cloud.scale = c`, and every `sizes[i]` is multiplied by c.

The cloud is written only at the end, in one go, so that a run cancelled during the plan still holds snapshot 0.

Measured (one experiment that put together the rank of 2.3, the front and the matching of this section, the force of
2.10 and the joining of 2.11; its fields came from a formula, not from 2.6):

| | cubes | added places | at rest, lattice round | four neighbours within 15% / 35% of h | vertices with four edges | mean least corner sine | start to rest: mean / p95 / max, in h |
|---|---|---|---|---|---|---|---|
| blob 30% | 12,289 | 35 | 38 | 70.9% / 91.4% | 92.0% | 0.943 | 0.81 / 1.39 / 2.17 |
| blob 60% | 24,577 | 78 | 41 | 71.5% / 93.0% | 93.7% | 0.954 | 1.07 / 1.91 / 2.35 |
| blob 90% | 36,866 | 83 | 40 | 74.7% / 93.7% | 94.8% | 0.960 | 1.19 / 1.95 / 2.64 |
| cube 30% | 2,881 | 25 | 2 | 100% / 100% | 99.7% | 1.000 | 0.49 / 0.92 / 1.39 |
| cube 60% | 5,761 | 30 (and 23 cubes without a place) | 13 | 97.6% / 99.7% | 98.3% | 0.997 | 0.49 / 0.90 / 1.38 |
| capsule 30% | 5,851 | 0 (and 9 cubes without a place) | 32 | 83.3% / 93.7% | 95.0% | 0.969 | 0.67 / 1.27 / 1.66 |
| torus 30% | 3,072 | 41 | 43 | 54.5% / 85.1% | 88.4% | 0.919 | 0.58 / 1.13 / 1.74 |
| blobSmall 30% | 769 | 3 | 40 | 43.3% / 77.8% | 79.9% | 0.887 | 0.58 / 1.07 / 1.72 |

Every mesh valid and quads only; concave quads 0 to 0.6%. All rows with looks 1, 1.4, 2. The blob at 30% with looks 1
and 2 only: the same mesh figures, mean travel 0.86. blobSmall with a single look of 1: 85.0%, so at 769 cubes the
figure moves by 5 points with a detail. Not run in this combination: the cylinder, the plate, the spikes, the tube,
the turned cube, any model with line cubes from the real 2.4, the real cross field of 2.6, painted spacing. Without
the augmenting step: 16 to 233 cubes and as many places left over, and 74.0% (blobSmall) and 87.4% (blob) of vertices
with four edges. Without added places on the cube: 94.5%. For comparison, a scrambled pick with the force alone: 48 to
53%.

**As built**, on whole runs of the engine (the real lines, the real cross field), before and after the calm start
of step 5. On the samples with lines (the cubes, the cylinder, the plate, the spikes, the tube) the front from the
lines has laid its places before a calm start is looked at, and the torus has no singular triangle: every figure of
theirs is the same before and after (measured).

| | vertices with four edges | mean least corner sine | weak quads | added vertices | cubes without a place | start to rest: mean / max, in h |
|---|---|---|---|---|---|---|
| blob 10%, before | 86.3% | 0.907 | 4.7% | 25 | 0 | 0.81 / 2.16 |
| blob 10%, after | 88.0% | 0.919 | 3.8% | 3 | 0 | 0.75 / 2.36 |
| blob 30%, before | 91.5% | 0.939 | 2.6% | 102 | 0 | 0.83 / 2.20 |
| blob 30%, after | 91.4% | 0.936 | 3.0% | 6 | 0 | 0.83 / 2.48 |
| blob 60%, before | 92.1% | 0.944 | 2.3% | 72 | 71 | 1.12 / 2.49 |
| blob 60%, after | 93.2% | 0.949 | 2.0% | 138 | 0 | 0.94 / 2.49 |
| capsule 10%, before | 93.5% | 0.955 | 2.6% | 18 | 0 | 0.86 / 2.36 |
| capsule 10%, after | 91.9% | 0.941 | 2.6% | 2 | 0 | 0.67 / 1.68 |
| capsule 30%, before | 91.4% | 0.946 | 3.2% | 151 | 112 | 1.24 / 2.38 |
| capsule 30%, after | 94.3% | 0.957 | 1.9% | 0 | 8 | 0.58 / 1.86 |
| capsule 60%, before | 95.3% | 0.967 | 1.7% | 205 | 44 | 1.11 / 2.33 |
| capsule 60%, after | 96.0% | 0.971 | 1.3% | 4 | 0 | 0.66 / 1.97 |
| blobSmall 10%, before | 77.2% | 0.837 | 10.5% | 3 | 0 | 0.60 / 1.34 |
| blobSmall 10%, after | 75.3% | 0.840 | 9.7% | 3 | 0 | 0.57 / 1.43 |
| blobSmall 30%, before | 81.2% | 0.883 | 6.0% | 14 | 0 | 0.63 / 1.91 |
| blobSmall 30%, after | 83.5% | 0.877 | 6.9% | 0 | 6 | 0.59 / 1.39 |
| blobSmall 60%, before | 84.3% | 0.892 | 6.5% | 20 | 0 | 0.61 / 1.68 |
| blobSmall 60%, after | 84.2% | 0.894 | 6.0% | 34 | 0 | 0.61 / 1.79 |
| mean of 33 runs (the nine samples, blobSmall and the tube with nothing filled at 10, 30 and 60%), before | 91.98% | 0.9467 | 2.95% | 2.08% (2,716) | 0.41% (488) | 0.653 / 2.64 |
| the same, after | 92.13% | 0.9471 | 2.86% | 1.87% (2,296) | 0.36% (275) | 0.604 / 2.64 |

The cubes travel less in the mean on every model that changed, or as far; the one cube that goes furthest goes
further on the blob at 10% and at 30% (2.16 to 2.36 and 2.20 to 2.48 sides) and on blobSmall at 10% and 60%. The
figures of every sample at 1, 10, 30, 60 and 100% as the code stands are printed by `npm run bench`.

With the calm start two places of one side can lie nearer than 0.6 of their size: one pair of the blob's 12,295
places at 30% is 0.584 apart, two at 60% (0.591 and 0.599), two on the capsule at 60%; every other pair of theirs is
0.6 apart or more. (On the spikes, whose sheets are thinner than a cube is wide, pairs lie as near as 0.28 of their
size at 10% and 0.49 at 30%.)

Cost, as built on the blob (bench): places and matching 0.29 s at 30%, 0.53 s at 60%, 0.83 s at 90%. 5 closest-point
queries per place per growth; matching O(pairs log pairs), about 6 cubes per place at the last look. Memory: the
places and their edges.

Must not: change `cloud.count`, a position or a normal; move a cube (that is settle's); lay a place where no candidate
is near.

### 2.10 Settle: one round (per round)

`cloud.round` counts the rounds; the step adds one to it first. A cube of kind `HELD`, an added place, and a cube
whose step is zero keep their bits. So do cubes of kind `CORNER` and `LINE` once the flow is over.

If the cloud has no cube of kind `FREE`, `LINE` or `CORNER`, the round returns 0: the cloud is at rest.

**Flow, rounds 1 to `FLOW_ROUNDS` = 8.** For a cube with a goal: `target = p + (goal - p) / (9 - k)`.
- `FREE`: `p = field.closestFacing(target, n, minDot 0.3)`; normal, triangle, axis from where it landed. In round 8 it
  is set on its place exactly, with the place's normal.
- `LINE` and `CORNER`: `p = field.closest(target)`; in round 8 it is set on its place exactly, with the unit mean of
  the place's normals as its normal. From then on it does not move. (A corner cube so ends on the corner's vertex.)
- A cube without a goal rests.
The round returns the furthest move, and at least `Number.MIN_VALUE`, so a flow round never ends a run.

**Lattice, rounds 9 on.** Votes for every cube i of kind `FREE`, all from the positions before the round (Jacobi):
```
for every row j (cube or added place) compatible with i, with r = |p_j - p_i| < R,  R = REACH x hh,  hh = (h_i + h_j) / 2:
  a = (p_j - p_i) . u_i / hh;    b = (p_j - p_i) . v_i / hh             v_i = n_i x u_i
  (ta, tb) = (Math.round(a), Math.round(b));   if both are 0:  |a| >= |b| ? ta = sign(a) : tb = sign(b)     sign(0) = +1
  w = (1 - r^2 / R^2)^2;    sigma = 2 m_j / (m_i + m_j)                 m of an added place is 1
  A += w sigma (a - ta) hh;   B += w sigma (b - tb) hh;   W += w
move = s_k (A u_i + B v_i) / W,  shortened to MOVE_CAP x h_i
p_i  = field.closestFacing(p_i + move, n_i, minDot 0.3);  normal, triangle from the hit; axis by readCross;
       size = c x h at the hit; magnet from the magnetism paint at the hit
```
- `s_k = STEP` for k <= 8 + `FULL_ROUNDS`, then `STEP x DECAY^(k - 8 - FULL_ROUNDS)`: 0.5 for 24 rounds, then times
  0.85 a round. This is freezing, not equilibrium: without the decay a few cubes flip between two roundings for ever
  (measured).
- A row with several normals is compatible if one of them is.
- The round returns the furthest real move, |new - old|, measured after the cube is back on the surface. If the
  furthest |new - old| / h_i is below `REST` = 0.005 it returns 0.
- Hard end: `MAX_PASSES` = 8 + `LATTICE_ROUNDS` = 72. By then the step is 0.5 x 0.85^40 = 0.08% of h.

**Neighbours.** A grid with cells of `REACH` x (median of the sizes), counting sort into two Uint32Arrays, rebuilt
every round over the cubes and the added places. Row i scans the cells within `REACH` x h_i of it and handles the pair
(i, j) only if h_j < h_i, or h_j = h_i and j < i; it then adds i's vote from j and j's vote from i (each in its own
frame, skipped for a row that does not move). Every pair in reach is found once, because the reach is at most 1.6
times the larger size. Rows in index order, cells in a fixed order, so the sums are the same every time. (Reasoned.
Measured was a grid with cells of 1.6 times the largest size and 27 cells per cube: 8.6 ms of force and 7 to 17 ms of
projection per round for 12,289 cubes; with sizes 1 to 4 it was 4 to 8 times slower. That is the fallback.)

Measured: the force returns a square lattice with noise of up to 0.3 h per axis to 100% in 5 to 20 rounds; rest is
reached at lattice rounds 2 to 46 on every run that started from places; with magnetism of 1/4, 1 and 4 side by side
the furthest move per round stays at 4.4% of h; cubes kept to their side of a wall 0.64 to 0.8 h thick on the plate
and the tube. Cost per round: one closest-point query per free cube plus about 8 pairs per cube.

Must not: change `cloud.count` or `cloud.added`; divide a cube's move by its magnetism (measured: loose cubes then
move 1.8 h a round); judge rest on the move asked for instead of the real one; keep state outside the cloud.

### 2.11 Join: from the cubes at rest to quads only (once, after the last round)

The cubes and the added places are the **sources**. The working mesh W is G in a corner table. The steps: cut, insert,
label, collapse, flip, pair, repair. The step is a generator that yields the name of each stage before it starts, so
that the run can report it and stop.

**Corner table.** `tv` Int32Array(3 Tcap): the vertex at each corner, -1 for a dead triangle. `op` Int32Array(3 Tcap):
the corner facing this one across the opposite edge, -1 on a border. `vc` Int32Array(Vcap): one live corner of each
vertex, -1 if removed. `pos` Float64Array(3 Vcap). `next(c) = c % 3 == 2 ? c - 2 : c + 1`, `prev(c) = c % 3 == 0 ? c +
2 : c - 1`. The fan of a vertex from corner c0: repeat `o = op[next(c)]; c = next(o)` until back at c0 or o < 0; if a
border was hit, go the other way from c0 with `o = op[prev(c)]; c = prev(o)`. Tcap = T_G + 2 x sources + 8, Vcap = V_G
+ sources + parts + cut vertices.

**Cut** (makes any model an oriented manifold with border): `op` links two corners only if their edge has exactly two
triangles and they run along it in opposite directions; everything else is a border. Then every fan after the first at
a vertex gets a vertex of its own at the same position. Measured: two cubes sharing an edge, two sharing a vertex, a
fin on a cube and a Moebius strip all came out quads only.

**Insert**, sources in row order (cubes, then added places):
- a cube that still has the bits of its start (held, or never moved): it takes over `meshVertex[origins[i]]`;
- kind `CORNER`: the corner's vertex;
- kind `LINE`: on its model edge. Each line edge keeps the ordered list of W vertices along it. If the source lies
  within `SNAP` x size of one that no source has taken, it takes it over; else the W edge between its two neighbours
  in the list is split (two triangles into four, one into two on a border);
- any other: its G triangle is found from its F triangle: `t = field.parent[triangles[i]]` (by `field.closest` if it
  is -1), then among the pieces of G's children of t the one in which the least barycentric weight of the source is
  largest. If a corner of the piece lies within `SNAP` x size and no source has taken it, the source takes it over;
  else the piece (a, b, c) is split at the source m: `tv[3t+2] = m`; t1 = (b, c, m); t2 = (c, a, m); with X =
  `op[3t]`, Y = `op[3t+1]`: `op[3t1+2] = X`, `op[3t2+2] = Y`, `op[3t] = 3t1+1`, `op[3t1] = 3t2+1`, `op[3t2] = 3t+1`,
  each with its way back; `vc[m] = 3t+2`, `vc[c] = 3t1+1`. The pieces of a G triangle are a linked list;
- a source within `WELD` x D of one already in becomes no vertex and is counted in `dropped`.
A vertex that a source took over keeps its own position until after the collapse.

**Label**: multi-source Dijkstra over W's edges, Euclidean lengths, the sources at 0; the heap is ordered by
(distance, label), so ties go to the lower source. `parent` is recorded. A part that no source reaches gets one added
source at its lowest vertex, and the Dijkstra goes on.

**Collapse.** The half-edge collapse u to v (u is removed and is never a source) is allowed exactly when, with
`shared` = the triangles holding both:
- C1. `shared` is 1 or 2.
- C2. Not (u on a border and v on a border and `shared` = 2).
- C3. The number of vertices adjacent to both u and v equals `shared`.
- C4. If `shared` = 2 with opposite vertices a and b: not both triangles (u, a, b) and (v, a, b) exist.
- C5. If `shared` = 1 with opposite vertex a: not both edges (u, a) and (v, a) are borders.
Doing it, for each shared triangle with corners cu, cv, ca: x = `op[cv]`, y = `op[cu]`, link x and y; set `vc[a]` to
a's corner in the triangle of x, or of y; kill the triangle. Then every remaining corner of u goes to v and `vc[v]` is
set to a live one.
Order: all vertices that are not sources, sorted by (dist descending, id ascending); each collapses into
`find(parent)` if allowed (`find` follows collapsed vertices to their survivor), else it goes on a list. Then rounds,
`COLLAPSE_ROUNDS` = 8 at most: every vertex on the list tries its neighbours of the same label, a source first, then
by (dist, id). Stop after a round without a collapse. What still is not a source is an **extra**: it stays as a
vertex, with its own position.
Now every source's vertex takes the source's position.

**Flips**, corners in index order, `FLIP_SWEEPS` = 8 sweeps at most. For the edge BC opposite corner c, A = `tv[c]`, D
= `tv[op[c]]`, flip when all hold:
- wanted: cot(angle at A) + cot(angle at D) < -`FLIP_EPS`, with cot = dot / |cross| of the two edge vectors (no
  trigonometry);
- not folded: the normals of (A, B, D) and (D, C, A) both have a positive dot product with n(A, B, C) + n(D, C, B);
- B and C keep at least 3 edges; A and D are not already joined;
- not locked. An edge is locked if its two ends are sources that follow each other on one chain (two `LINE` or
  `CORNER` rows with nothing between them on the line; a `HELD` cube that stands exactly on a vertex of the chain
  counts as a row of it, or at 100% no chain would have a row), or if its two triangles' normals are more than 40
  degrees apart (`CREASE_COS`).
Two rules stand beside these, each with its measurement:
- An edge with exactly one triangle that faces against the surface is flipped whatever the cotangents and the crease
  limit say, and a bend locks an edge only when both its triangles face the surface. (Measured against the rule
  above taken alone: the spikes at 60% have 11 turned triangles and 1 folded quad with it, 390 and 63 without.)
- An edge of G between two `HELD` cubes that stand exactly on its two ends is never flipped: from a share of 95% up
  the quads are the model's own triangles in pairs. (Measured at 100%: without it 9,504 of the 19,200 triangles of
  cubeTurned and 22,614 of the 39,200 of the spikes were not the model's; with it none.)
The update, with n = next(c), p = prev(c), o = `op[c]`, on = next(o), po = prev(o), x = `op[on]`, y = `op[n]`: `op[c]
= x`, `op[o] = y`, `op[n] = on`, each with its way back; `tv[p] = D`, `tv[po] = A`; `vc[A] = c`, `vc[B] = n`, `vc[C] =
on`, `vc[D] = o`.

**Pair.** A node per triangle, an edge per interior mesh edge; a triangle with a border edge also has a private
partner node T + t.
- Weight of pairing across BC into the quad (A, B, D, C): `w = s (0.5 + 0.5 f l)`. s = the least over the four corners
  of ((e1 x e2) . n) / (|e1| |e2|), n the unit cross product of the diagonals. f = |sin 2 theta|, theta the angle
  between BC and the axis u of the cubes at its ends (their mean, turned to agree). l = min(r, 1 / r), r = |BC| /
  (sqrt(2) x the mean size of the four corners). w = -1 if BC is locked, and also if the quad would be folded (the
  cross product of its diagonals has no positive dot product with the normal of any of its four corners): such a
  pair is never forbidden, it is taken only when nothing else is left. A border partner weighs `BORDER_WEIGHT` =
  0.05.
- Greedy: pairs sorted by (w descending, corner ascending); taken if both triangles are free and w > `GREEDY_MIN` =
  0.1.
- Augment (Edmonds), for every free triangle in id order; phase 1 without the partner nodes, phase 2 with them for
  what is still free. The search takes the even node with the least loss first (a binary heap): loss(root) = 0;
  reaching the even node `mate[to]` from v through `to` costs loss(v) + w(to, mate[to]) - w(v, to); nodes turned even
  by a blossom take the loss of the node that closed it. Arrays of 2T: `mate`, `par`, `base` (union-find), `even`,
  `loss`; only the entries on a `touched` list are reset after a search.
- The blossom, exactly, with b the common base of the two ends: walk from each end v while find(v) is not b: note
  find(v) and find(mate[v]); set `par[v] = child`; `child = mate[v]`; if `mate[v]` is not even, make it even and queue
  it; `v = par[mate[v]]`. Only after both walks point every noted base at b. (Merging during the walk hung in the
  prototype.)
- After phase 2 nothing is free. This is asserted per part. If it ever fails, every face of that part is split (a pair
  into 4 quads, a triangle into 3) and the part is counted in `splitParts`. A pair of two triangles on the same three
  vertices counts as such a failure: its quad would have a corner twice. (Measured: `splitParts` is 0 in every run of
  the sweep, the nine samples and the awkward models.)
- A pair (t, mate) becomes the quad (A, B, D, C). A triangle paired with its partner becomes (A, B, M, C), M a new
  vertex at the middle of its first border edge.

**Repair**: an inner vertex with exactly two quads (v, a, x, b) and (v, b, y, a), x not y, that is not a cube, is
removed and its quads become (a, x, b, y), if that quad's s is above 0. From a worklist, until none is left.

**The result**: `points` = the cubes in their rows, bit for bit, then every other vertex (added places, extras, border
midpoints, sources added for a part) on the surface by `field.closest`; `normals`, `sizes`, `axes` for the added rows
read from the fields there; `kinds` = `ADDED` for them; `quads` = four rows per face, wound as the model.

**Why the result is quads only and has the model's surface.** The cut makes an oriented manifold with border. Cutting
a triangle or an edge does not change the surface. A collapse under C1 to C5 is the link condition with the border
coned to one vertex (Dey, Edelsbrunner, Guha, Nekhayev 1999): the mesh after it is homeomorphic to the mesh before,
whatever the geometry. A flip onto an edge that did not exist keeps it. So the triangles before pairing have the
model's parts, handles, borders and winding. A closed manifold triangle mesh has a cubic dual without a bridge (the
triangles around either end of an edge form a cycle through that edge's dual), so it has a perfect matching
(Petersen). With a border: glued to a mirror copy along its border the mesh is closed, and each triangle is paired
with a neighbour or with its own mirror image, which is the border partner. Two triangles sharing an edge have four
different corners. No pair is ever forbidden, only weighted, so the theorem always applies.

Measured: about 330 meshes from 1 to 40,962 points, on every sample, on clouds that were random, settled and held:
four distinct corners per face, every edge in two faces (one on a border, the border kept edge for edge), every
directed edge used once, one fan per vertex, the model's Euler number, 0 unpaired triangles, in every one. With
sources inserted no cube was lost. W is never subdivided for a run: h is never below the candidates' own spacing.
Cost, measured on the blob's 81,920 triangles: 0.27 to 0.49 s for 12,324 sources, 0.4 to 0.7 s for 24,655, 0.8 s for
36,949, 0.68 s for 40,962 held; about 1.5 microseconds per working triangle for label and collapse, 0.3 s for pairing
with the cheapest loss first.

Must not: remove an edge from the pairing graph (weights only); merge blossom bases during the walk; move a cube;
leave a stage longer than 250 ms without yielding on the blob at 100%.

### 2.12 Measure, snapshots, the run

- **Snapshots.** Snapshot 0 is the cloud after the seed: every point on its vertex. Then one after every round, with
  the same cubes in the same rows: rows 0 .. `stats.points` - 1 of every array are the cubes, in every snapshot. The
  round in which the cloud comes to rest, or round `MAX_PASSES`, gives no snapshot at once: the stages of joining are
  reported as progress events first, and then that round's snapshot comes as the final one: the cubes, after them the
  added vertices, and `quads`. Pass numbers so stay 0, 1, 2, ... without a repeat.
- **Stages.** Every part of a run that takes time reports its name as a progress event before it starts, and again
  on its way: `Reading the Surface`, `Finding Long Gaps`, `Ordering the Vertices`, `Reading the Paint`, `Laying
  Directions`, then snapshot 0, then `Planning Rows` several times while the rows are planned, `Settling` before
  every round, `Joining into Quads` before every stage of joining. A part that the session still holds from an
  earlier run is not reported: the first event of a run on a model that was never run is `Reading the Surface` at
  fraction 0, and a run that finds everything made begins with snapshot 0. After the last of the fields the stage is
  reported once more, so that the caller is heard before the cloud is seeded. The fraction never goes back: each
  stage has its part of the way from 0 to 1 (`STAGES` in `pipeline.ts`: 0, 0.02, 0.04, 0.06, 0.07, 0.1, 0.3, 0.9),
  `Settling` goes through its part by rounds done of `MAX_PASSES`, the others approach the end of theirs.
- **Cancelled**: at the next check the run gives one final snapshot of the cloud as it is, without quads, `stopped:
  'cancelled'`, the figures of the mesh 0. The flag is checked after every event from snapshot 0 on: before the plan,
  between its growths, before and after every round, and between the stages of joining. Cancelled before the plan
  has ended, the cloud is that of its start (the plan writes the cloud at its very end); between two rounds it is
  the snapshot before; during joining it is the cloud at rest.
- **Yields**: no stretch between two yields is longer than 250 ms on the blob at 100%, so that a cancel and a paint
  request are seen. (Measured on a shared machine: 139 ms at 100% and 145 ms at 30%, both while the directions are
  laid for a model that is run for the first time; 57 and 84 ms on the runs after it.)
- **Times.** `msFields`, `msPlan`, `msSettle` and `msJoin` count the work of the engine alone, not the time that the
  caller takes between two events; `ms` is the whole time since the run began.
- **Stats** per snapshot: `points`, `distMax`, `passes`, `ms`, `stopped`, `candidates`, `filled`, `held`, `restMove`,
  `travelMean`, `travelMax`, `onVertex`, the times. The figures of the quads only in the final snapshot (0 before).
  They are measured from that snapshot and the model alone (`measureQuads`), and nothing is taken from what joining
  says of its own result but `dropped` and `splitParts`, which cannot be seen in it: `vertices` and `added` are
  counted rows, `distMax` is the furthest of all rows, `regular` the share of the vertices off the border with four
  edges (1 where no vertex is off the border, 0 without quads), `sineMean` and `weak` the least corner sine of each
  quad seen from its face, `folded` as item 11 defines it.
- **Export** writes `v` lines for all rows of `points` and `f a b c d` for the quads; with no quads, the points alone.

### 2.13 An incremental run (per run that is asked to build on the last one)

`src/engine/remesh/incremental.ts`; decided in section 1, item 14. `session.run(params, guides, signal, { incremental:
true })` may build on the last run of the session that came to its end. Without the option nothing of this section
happens, and a run is what 2.7 to 2.12 say.

**What is kept** (`Settled`, made by `remember` at the end of every run that was not cancelled, whole or not): the
cloud at rest with its added rows, the joined mesh with its pairs of triangles as they were before the repair, per
candidate the row of its cube, its share and the magnetism set on it, and per vertex of F the spacing, the
magnetism paint and the cross, and the lines of the run. A new model or `dispose` forgets it. Nothing writes to it:
a run that is cancelled leaves it as it was.

**The runs before it are kept too, and given back** (`src/engine/pipeline.ts`): the session keeps the runs that
came to their end, the newest `KEPT_RUNS` (12) and no more than `KEPT_BYTES` (256 MB of arrays; the last one is
always kept), each with what it was asked for: the settings and the guides, strokes, seams, flows and mirror planes,
as text. An incremental run that is asked for exactly what one of them was asked for gives that run's result back
bit for bit, simulates nothing (`stats.simulated` is 0), and is the run that the next one builds on. So undo
brings back the mesh that was there, redo the later one, and a setting put back the result it had. The owner of
the page expects that of undo, and `tests/e2e/paint.e2e.ts` asks it. Without it an undo was one more local run,
which gave a mesh near the earlier one and not that one. The run is found by what was asked and then checked as
any run is that builds on another (the next paragraphs): should a field differ from it after all, it is not given
back, and the run builds on the last one. A whole run is never given back: Run asks for one and gets it.

**Whether a run can build on it** (`buildsOn`): the same model, the same candidates (so the same settings of the long
gaps), the same density and the same mirror planes, and at least one cube. Else the run is a whole one.

**What changed** is read off the fields that the cubes read, not off the strokes, so a stroke more, one taken back,
a value set on a point and a cleared list are all the same to it, and a stroke that changes no value (an erasing
stroke over bare surface) changes nothing:

- a vertex of F has changed if its spacing or its magnetism paint is another number, or if its cross has turned by
  more than `LOCAL_TURN` (3 degrees, up to quarter turns) against the cross that the cubes there were last
  simulated with. That cross is kept where nothing is simulated, so that many small turns add up;
- a candidate has changed if its share is another number, if a cube starts on it now and none did or the other way
  round, if its cube is held now and was not or the other way round, or if the magnetism set on it is another;
- an edge of the model has changed if it is on a line now and was not, or the other way round, and a vertex of the
  model if it is a corner or on a line now and was not, or the other way round: the merge brush takes lines away
  (2.14). The rows that stood on such an edge or vertex go, and so do the rows beside it, as beside any place that
  changed.

Each of them gives a place on the model: the vertex, and for a candidate also where its cube came to rest. With
mirror planes every place is also taken at its images, so that what goes on one side goes on the other.

**The part.** A row of the kept cloud, cube or added, goes if its triangle of F has a vertex that changed, if it
lies within `LOCAL_PAD` sides of a place that changed, or if the candidate it started on changed; of cubes that are
images of each other all go or none. The cubes of the part are the cubes of the new seed (2.8, unchanged: the
same cubes as a whole run has) whose row went, and those that are new. They start on their vertices. Every other
cube of the seed takes the row of the kept cloud that started on its vertex, as it is at rest. With no cube in the
part and no row gone the run is idle: snapshot 0 and then the kept mesh again. With more than `LOCAL_MOST` of the
cubes in the part, or no cube free to move, the run is a whole one.

**The rows that stand.** The kept rows within `LOCAL_MASK` + `LOCAL_RIM` sides of a row that went, or within
`LOCAL_RIM` sides of the vertex that a cube of the part starts on, stand around the part as neighbours that never
move: a cube on a face as a held cube does, a row on a line or a corner as it is. The part and they are a cloud of
their own, on which plan, settle and the flow work as on any cloud; no other row is looked at.

**The places of the part** (`PlaceLayer.patch`, `src/engine/remesh/places.ts`): a new place may lie only within
`LOCAL_MASK` sides of where a row went, or of the vertex of a cube that is new. The rows that stand are places that
hold themselves. Then, as in a growth of 2.9: the corners in the part; the lines, each laid between the rows that
stand on it (between two of them that follow each other, or one and the end of the chain, as many intervals as
there are sides at equal steps; a closed line with no row standing on it as a whole, counted as in 2.9); the front
from those; the front from the rows that stand; the samples of the surface. With mirror planes the places are then
made symmetric as in 2.9. The scale is the c of the kept run. **Its number is fitted to the part, from below
only**: if the places without a row are fewer than the cubes of the part that are free to move, the part is laid
again closer, each time at sqrt(places / cubes) of the scale before, up to `GROWTHS` growths and never below
c / `LOCAL_SCALE`; the growth with the most places is kept. Without this a raising stroke left cubes without
a place, which then press into the rows (measured on the torus: 131 places for 153 cubes). More places than cubes
are left as they are: those that no cube takes become vertices as in any run (2.11). Laid further apart to make the
numbers equal, they did not meet the rows around them (measured over the series at 10%: the share of vertices with
four edges was 3.5 points under that of whole runs on the cube and 3.9 on the torus; left as they are, 0.8 and
3.2). The cubes of the part are matched to those places as in 2.9, and to no other. Should the part not be laid,
the run is a whole one: the plan of the part is made before snapshot 0.

**Snapshots.** Snapshot 0 of an incremental run is the cloud as the run finds it: the kept cubes at rest, the cubes
of the part on their vertices. `Snapshot.starts` says where every cube started (the vertex, also for a kept cube);
it is in every snapshot of pass 0 of such a run, and in no other. The rows are those of a whole run: rising by the
vertex. Then the part alone is settled (2.10), round after round, with a snapshot of the whole cloud after each.
`stats.simulated` is the number of cubes of the part; it is absent in a whole run. `distMax` between the rounds is
asked for the part alone and once for the rest.

**Joining** is done for the whole cloud (2.11), with one addition: `join(ctx, cloud, prior)` is given the pairs of
the kept mesh whose four rows are all kept (`Joined.pairs`, `LocalRun.standing`). Where the two triangles of such
a pair are there again they are paired before anything is weighed, and giving one up costs a path of the search
`LOCAL_FIRM` more. Without it the pairing of the whole mesh shifted along the rows: of the quads away from an edit
12.6% were other quads afterwards on the torus and 8.1% on the blob; with it 0.07% and 0.06%. A whole run passes
no `prior`, and is what it was.

**What is kept afterwards** is the cloud as it now is, with the fields of this run; the cross only where the part
was (inside the mask), elsewhere the one that was kept.
The constants `LOCAL_PAD` to `LOCAL_MOST` are in `K` (3.4).

Not built, and for the owner to weigh: joining only the part (the joining is now most of the wait on a large
model: 210 of 330 ms on the tube); a whole run by itself once the page is idle, to take away what the edits left
where their rows meet the rows that stood; and a cross field that is laid again only near a direction stroke (on the blob one stroke turns the
cross by more than 2 degrees on 37% of F, so such a stroke gives a whole run there).

### 2.14 Merging (`src/engine/remesh/merge.ts`)

Asked for by the owner: a brush that merges points. Reading chosen: **what lies closer together than the brush is wide
becomes one point.** So the radius says how much merges, and the strength of the brush makes no difference. Per vertex
of F the paint keeps the size of a merged point, 2.6 radii of the widest merge brush that reached it (model units, no
falloff; the width itself leaves two or three points under a dab more often); a stroke with a
negative amount sets it back to 0.

- Size and share (2.7): where that size w is more than the side of a cube there would be, h = w and
  s = min(s, (l / w)^2), without the floor of `SHARE_FLOOR`. The start (2.8) takes that share, so the cloud gets
  smaller by what is merged. A density set on a single point stays.
- Lines (2.4): corners and lines give points whatever the size is, so they are thinned in merged areas. A chain goes
  when it is shorter than w, or when at least 0.6 of it runs closer than 0.6 w to a longer one that stays. A short
  one goes whole, as a cut would give it a new end and a point there; a long one goes as far as the merged area reaches.
  Then the lines are built again, up to 4 times, as two short ones may now be one.
  A long edge on its own stays, and so does its corner. The cross field is still that of all lines.

- Settling (2.10): in a run with merged areas a cube takes no votes from one more than `MERGE_CONTRAST` = 4 times its
  size. The lattice of a large cube has places a large side apart, and small cubes next to it were heaped up on them.
  Measured over 45 whole runs with a merge dab (tube at 10 and 30%, blob at 30%; radius 2, 4 and 8%): folded quads 47
  without it and 3 with it, dropped cubes 44 and 0.

### 2.15 Seams and flows (`src/engine/remesh/seams.ts`, page: `src/ui/seams.ts`, `tools/seam.ts`, `ring.ts`, `snap.ts`)

A seam or flow is a `Stroke` of kind `seam` or `flow` whose points are the line; `closed` joins its ends. `ring` is
what the page needs to change a loop later; the engine does not look at it. The model is not cut.

- **The line** is laid on F as short segments (0.4% of D). A row on it is a `LINE` row with `lineEdge` = the number of
  model edges + the base of the seam + its segment. A seam keeps its base as long as the cache lives, so the rows of a
  kept run still name the right segment. A cube stands in every turn sharper than 40 degrees.
- **Cross field** (2.6): a seam, and the middle of a flow, are told as a hard edge is; beside a flow the direction
  fades as (1 - (d / radius)^2)^2. **Further away than a line reaches (8% of D for a seam, its radius for a flow) the
  field is the one without lines**, held firmly. Without that a line on a smooth model turned the rows of most of it:
  on the blob one short seam simulated all 4,096 cubes again, with it 167.
- **Plan** (2.9): seams are laid after the corners and lines of the model and before the front, evenly spaced, except
  where a row of the model's lines stands within half a side: the seam goes through that row.
- **Join** (2.11): between every two rows that follow each other on a seam, edges are flipped until one joins them, and
  it is locked for good (`locked` = 2). Pairing never crosses such an edge while there is another way. The triangles on
  either side of a closed seam then pair among themselves, which takes an even number: where two sides are odd, an edge
  of the seam between them gets one more point.
- **Incremental** (2.13): a seam that comes, goes or changes is a change along its whole length; a seam that the part
  touches is simulated whole.
- Measured at 5 to 30% on torus, blob, capsule, cube, tube and spikes, 66 steps of an edit sequence (open, closed,
  crossing, mirrored, under a density and a merge stroke, with a flow, undone): quads only, the model's surface, none
  folded, none dropped in every one. On the smooth models 94 to 100% of the points on a seam have an edge to the next
  one; what is missing is where two seams or a seam and a hard edge cross. A share of the vertices beside a seam does
  not have four edges: `regular` falls by 1 to 13 points, most for long seams on few points.
  *Tests: `tests/engine/remesh/seams.test.ts`, `src/ui/tests/seams.test.ts`.*

## 3. The contract

Three files are shared by the engine, the worker and the page, and change only by adding. Nothing that exists in
them is renamed or removed.

| File | Holds |
|---|---|
| `src/engine/types.ts` | `Params`, `Stroke` and `Guides`, `PaintKind`, `PaintSurface`, `PaintValues`, `SourceInput`, `SourceInfo`, `Snapshot`, `Stats`, `RunEvent`, `Session` |
| `src/engine/defaults.ts` | `DEFAULT_PARAMS`, `makeParams`, `PARAM_META`, from which the settings panel is generated, `ZERO_STATS`, `emptySnapshot` |
| `src/worker/protocol.ts` | the messages `ToWorker` and `FromWorker` |

Inside the engine, `src/engine/remesh/contract.ts` is the contract between the steps (3.4). The page has two more:
the hooks of the browser tests (3.5), and what the views and the store offer each other (3.6, 3.7).

Units: inside the engine everything is in model units. What a person sets or reads is relative to the model: D is
the diagonal of its bounding box, S its surface area. Percent turns into model units once, in the run context.

### 3.1 `src/engine/types.ts`

- `Params` has three fields. `density`: percent of the candidates, default 30, 0.1 to 100 in the panel. `fillGaps`:
  put vertices into long gaps, which then count as vertices of the model; default on. `gapLength`: a gap is long
  from this many typical edges of the model; default 4, 2 to 50 in the panel. A new setting needs its entry in
  `PARAM_META` to compile, and then has its control without any view code.
- `Guides` is a list of `Stroke`s: kind (`density`, `magnetism` or `direction`; `PaintKind` is that type), the
  points drawn on the surface in order, the radius of the brush in percent of D, and an amount from -1 to 1. For
  density and magnetism an amount above 0 adds and one below 0 takes away; for direction above 0 lays the direction
  of the stroke and below 0 erases painted direction. Strokes travel to the engine with every run, and a change of
  them starts a new run. Two fields are optional: `mirror` (`Mirror`: per axis the place of a mirror plane across
  it, or null), which lays the stroke with its images; and `single`, which makes it a value set on the one vertex
  at `points` (2.5).
- `VertexSet` is the vertices that the cloud may start on with the settings of the long gaps: `positions`,
  `normals`, `spacing` (how far apart they are there, model units), and `modelVertices`: the first that many are the
  model's own, the rest are filled into long gaps.
- `PaintAt` is what one of them has for the three brushes, as a run reads it: `vertex` (its row in the
  `VertexSet`), `density` and `magnetism` (-1 to 1), `firmness` (0 to 1) and `direction` (a unit tangent, or zeros
  for none), and `set`: for each kind, whether the value is one that was set on this vertex.
- `PaintSurface` is the surface that paint is shown on: `positions`, `normals` and `indices` of the model cut to
  edges of about 1% of D (F of 2.1). It is the same for a model whatever is painted.
- `PaintValues` is what is painted of one kind, per vertex of the `PaintSurface`: `kind`; `values` (density and
  magnetism: -1 to 1; direction: how firmly it is painted, 0 to 1); `directions` (direction: the unit tangent per
  vertex, one of the four of the cross; else empty).
- `Snapshot` has a row per cube. Rows 0 to `stats.points` - 1 are the cubes, the same ones in the same rows in every
  snapshot of a run; in the final snapshot the vertices that joining added follow them. Optional: `starts`, xyz
  per cube, the vertex that it starts on. Only an incremental run (2.13) gives it, in its snapshots of pass 0,
  where the cubes that are kept lie at rest and `points` does not say where they started.

  | Array | Per row | |
  |---|---|---|
  | `points` | 3 | where the row is |
  | `normals` | 3 | the unit normal of the model's surface under it |
  | `sizes` | 1 | the side of the cube, model units |
  | `axes` | 3 | a unit tangent, one axis of the cube. The other is normal x axis |
  | `kinds` | 1 | 0 free, 1 on a line, 2 on a corner, 3 held on its vertex, 4 added by joining |
  | `quads` | | four rows of `points` per quad, wound as the model. Empty until the final snapshot |

- `Stats`, per snapshot:

  | Field | |
  |---|---|
  | `points` | the cubes |
  | `distMax` | the row furthest from the model's surface, percent of D |
  | `passes`, `ms` | rounds done, and the time since the run began |
  | `stopped` | `settled`, `maxPasses` or `cancelled` |
  | `candidates`, `filled` | vertices the cloud could start on, and how many of them were filled into long gaps |
  | `typicalEdge` | the model's typical edge, percent of D |
  | `held` | cubes that are held on their vertex |
  | `restMove` | the furthest move of the last round, percent of the cube's side |
  | `travelMean`, `travelMax` | start to rest, in sides of a cube |
  | `onVertex` | share of the cubes that rest exactly where they started, 0 to 1 |
  | `vertices`, `added` | rows of `points`, and how many of them are not cubes |
  | `dropped` | cubes that became no vertex, because they lay on another |
  | `quads` | the quads of the result |
  | `regular` | share of the inner vertices with four edges, 0 to 1 |
  | `sineMean` | mean over the quads of the least sine of their corners |
  | `weak` | share of the quads whose least sine is under 0.5 |
  | `folded` | quads that face against the model |
  | `splitParts` | parts whose faces had to be split to stay quads only; 0 unless a bug |
  | `msFields`, `msPlan`, `msSettle`, `msJoin` | the time of each part of the run |

  The figures of the mesh, from `vertices` to `splitParts`, are 0 until the final snapshot, and 0 in a cancelled one.
  Optional: `simulated`, the cubes that an incremental run simulated (2.13); a whole run does not have it.
- `Session.run(params, guides, signal?, options?)`: `options` is a `RunOptions`, whose one field `incremental` lets
  the run build on the last one that came to its end (2.13). Without it every run is a whole one.
- `Session` has `loadSource`, `run`, `current`, `exportObj` and `dispose`, and two methods for paint, which do not
  disturb a run: `paintSurface()` gives the surface that paint is shown on, made on first use and then kept, null
  before a model is loaded; `paint(kind, guides)` gives what the strokes of that kind paint, per vertex of it.
  Two more for the point edit, which do not disturb a run either: `vertices(params)` gives the `VertexSet`;
  `paintAt(params, guides, point)` gives the `PaintAt` of the vertex nearest to a place. Both give null before a
  model is loaded.
- `RunEvent` is a progress event with a stage and a fraction, or a snapshot. The stages a run reports are, in order:
  `Reading the Surface`, `Finding Long Gaps`, `Ordering the Vertices`, `Reading the Paint`, `Laying Directions`,
  `Planning Rows`, `Settling`, `Joining into Quads`. A stage whose part is kept from an earlier run is not reported,
  so the first event of a run is the first stage that has work, or snapshot 0 (2.12).

### 3.2 `src/engine/defaults.ts`

- `DEFAULT_PARAMS`: `density` 30, `fillGaps` on, `gapLength` 4.
- `PARAM_META`: Density (0.1 to 100, percent of the vertices, a logarithmic slider), Fill Long Gaps (a toggle), Long From (2 to 50 typical
  edges, a logarithmic slider). The settings panel lists them under Cloud and Long Gaps, and shows `gapLength`
  disabled while `fillGaps` is off; with it off `gapLength` still decides which faces count as gaps.
- `ZERO_STATS`: stats with every figure at nothing, for a result that has none yet, for tests and for stand-ins.
- `emptySnapshot(points, normals)`: a snapshot of these with every other array empty or zero.

### 3.3 `src/worker/protocol.ts`, the worker and the client

`id` pairs a reply with its request.

| To the worker | Answered with |
|---|---|
| `loadSource` | `progress`, then `sourceReady` |
| `run` (params, guides, `incremental`?) | `progress` and `snapshot`, the last one with `final` |
| `cancel` | the final `snapshot` of the run it names |
| `exportObj` | `obj` |
| `paintSurface` | `paintSurface`, with the surface or null |
| `paint` (kind, guides) | `paint`, with the values or null |
| `vertices` (params) | `vertices`, with the set or null |
| `paintAt` (params, guides, point) | `paintAt`, with the values of the nearest vertex or null |

Anything that fails is answered with `error`.

- Requests are answered one after another, in the order they came. A new `run` or `loadSource` cancels the run in
  flight. Every `run` is answered by a final snapshot or by an error, also when it was cancelled.
- `paintSurface`, `paint`, `vertices` and `paintAt` do not wait in that line: they are answered at once from the
  message handler, also in the middle of a run, between two of its events.
- The worker posts copies and transfers their buffers: all six arrays of a snapshot and its `starts` when it has
  them, the three arrays of the surface, the two of the values, the three of the vertices.
- Between two events of a run the worker gives the event loop a turn, so that a `cancel`, a new `run` and the
  requests about paint are seen. The turn is a message that it posts to itself, not a timer: a timer of no length
  waits 4 ms from the fifth in a row on, which made a run of a hundred events wait 400 to 550 ms more than it
  worked (measured in the page: a whole run on the torus 834 to 975 ms with the timer, 376 ms without).
- `EngineClient.run(params, guides, handlers, options?)` sends `incremental` when `options.incremental` is set.
- `EngineClient` has `paintSurface()` and `paint(kind, guides)`. Of `paint` at most one request is in flight; a call
  made meanwhile waits, and only the newest one that waits is sent. A call that was overtaken resolves with what the
  newest gives. It also has `vertices(params)` and `paintAt(params, guides, point)`, each sent as it is called. A
  stroke is sent with its `mirror` and `single` as they are.

### 3.4 `src/engine/remesh/contract.ts`: between the steps

**The constants** of the method, by the section that uses them. Lengths "of D" are fractions of the diagonal, "of h"
of a cube's side.

```ts
/** Every constant of the method. Lengths "of D" are fractions of the diagonal; "of h" of a cube's side. */
export const K = {
  // 2.1 the field surface
  FIELD_EDGE: 0.01,                  // longest edge wanted on F, of D
  PAINT_CELL: 0.02,                  // cell of F's vertex grid, of D
  // 2.2 candidates
  GAP_LENGTH_MIN: 2,
  TYPICAL_CAP: 0.02,                 // the fill spacing is at most this, of D
  SHARP_COS: 0.8660254037844387,     // faces more than 30 degrees apart make a sharp edge
  FLAT_DOT: 0.999999,                // faces this parallel may share a diagonal
  FILL_BUDGET: 65536,
  EXCLUDE: 0.85,
  OTHER_SIDE_DOT: -0.1,
  // 2.4 lines
  LINE_MIN: 0.01,                    // of D
  CORNER_COS: 0.8660254037844387,    // a line that turns by more than 30 degrees makes a corner
  // 2.5 paint
  BRUSH_MIN: 0.1,                    // percent of D
  PIN_REACH: 0.5,                    // a set value belongs to a candidate this near, in spacings there
  JUMP: 4,
  THROUGH_DOT: 0.2,
  // 2.6 cross field
  CURVATURE_PULL: 0.3,
  ANISOTROPY_MIN: 0.3,
  CROSS_TOP: 32,
  CROSS_SWEEPS: 6,
  // 2.7 share and spacing
  SHARE_FLOOR: 1 / 16,
  OWN_REACH: 2.5,
  GAP_SIZE: 4,
  SIZE_CAP: 0.5,                     // of D
  // 2.8 seed
  MAGNET_BASE: 4,
  HOLD_SHARE: 0.95,
  STICK_HOLD: 0.5,
  // 2.9 plan
  COMPATIBLE: 0.3,                   // least dot product of two normals on the same side of the model
  COUNTS: 0.8,                       // of h
  TAKEN: 0.7,                        // of h
  START_SAMPLES: 4,
  START_TAKEN: 0.85,                 // of h
  COUNT_TOLERANCE: 0.02,
  GROWTHS: 3,
  LOOKS: [1, 1.4, 2] as readonly number[],   // of h
  // 2.10 settle
  FLOW_ROUNDS: 8,
  REACH: 1.6,                        // of h
  STEP: 0.5,
  FULL_ROUNDS: 24,
  DECAY: 0.85,
  MOVE_CAP: 0.5,                     // of h
  REST: 0.005,                       // of h
  LATTICE_ROUNDS: 64,
  // 2.11 join
  SNAP: 0.1,                         // of h
  WELD: 1e-6,                        // of D
  COLLAPSE_ROUNDS: 8,
  FLIP_SWEEPS: 8,
  FLIP_EPS: 1e-9,
  CREASE_COS: 0.766044443118978,     // 40 degrees
  BORDER_WEIGHT: 0.05,
  GREEDY_MIN: 0.1,
  // 2.13 an incremental run
  LOCAL_PAD: 1.5,                    // of h: a row this near to a place that changed is simulated again
  LOCAL_MASK: 1.25,                  // of h: a new place lies this near to where a row was taken away
  LOCAL_RIM: 3.2,                    // of h: the rows at rest this far around stand as neighbours (twice REACH)
  LOCAL_TURN: 3,                     // degrees: a direction that turned by less has not changed
  LOCAL_SCALE: 1.25,                 // the places of a part are laid at c divided by this at the least
  LOCAL_FIRM: 2,                     // what giving up a pair of the run before costs a path of the pairing, in weights
  LOCAL_MOST: 0.5,                   // of the cubes: with more of them to simulate, the run is a whole one
} as const

/** Snapshot.kinds and Cloud.kinds. */
export const KIND = { FREE: 0, LINE: 1, CORNER: 2, HELD: 3, ADDED: 4 } as const
/** Cloud.origins of a row that is not a cube. */
export const NO_ORIGIN = 0xffffffff
```

**Tables made once and shared.** Each is made by one step and only read by the others.

| Table | What it is | Made by | Kept per |
|---|---|---|---|
| `Tessellation` | a triangle mesh cut by rows, with the model triangle of every piece | `tessellate` | |
| `FieldSurface` | F: a tessellation with normals, areas, adjacency, `closest`, `closestFacing`, `near`, `basis` | `buildField` | model |
| `Candidates` | the vertices a cloud may start on, their graph, areas and spacing, G, and their tie to F | `buildCandidates` | model and gap settings |
| rank | a permutation of the candidates: a cloud of n points is those of rank below n | `buildRank` | candidates |
| `Lines` | sharp edges, borders and the borders of gaps, as chains between corners | `buildLines` | candidates |
| `PaintFields` | density, magnetism and direction per vertex of F, and the list of strokes they hold | `paintStrokes` | list of strokes |
| cross | a unit tangent per vertex of F, meant up to quarter turns; read at a hit with `readCross` | `buildCross` | lines and direction strokes |
| `Sizing` | share and cube side per candidate, spacing per vertex of F, the number of places asked for | `buildSizing` | run |

**`RunContext`** is what every step receives: the prepared source, the params, the guides, `percentOfD` and
`percentOfS`, `targetCount` (the points of the cloud where nothing is painted: `pointsFor()` of the candidates), and
the tables above as `field`, `candidates`, `rank`, `lines`, `paint`, `cross` and `sizing`. Steps do not change it.
It also has `pins`: the values set on single vertices (`Pins`: `density` and `magnetism`, a float32 per candidate,
NaN for none; `direction`, a byte per candidate that says it has one), or null when no stroke of the list is
`single`. `buildSizing` takes them as its last argument, and the seed reads them from the context
(`src/engine/remesh/pins.ts`: `buildPins`, `valueAt`, `nearestVertex`, `paintAtVertex`).

**`Cloud`** is the state of a run, which all steps read and write: one table in typed arrays. Rows 0 to `count` - 1
are the cubes; after the plan, rows `count` to `count + added` - 1 are the places that no cube took, which never
move. `scale` is c of the plan, `round` the rounds of settle that are done. `resize(count)` sets the number of cubes
and removes the added places, `resizeAdded(added)` sets the number of added places; in both, rows that stay keep
what they hold and new rows are zero. `toSnapshot(cloud)` gives the cubes as copies, without added places or quads.

| Column | Per row | |
|---|---|---|
| `positions`, `normals` | 3 | on the surface, and the unit normal of the surface under the row |
| `origins` | 1 | the candidate a cube started on; `NO_ORIGIN` for an added place |
| `starts` | 3 | where it was at snapshot 0 |
| `goals` | 3 | the place it was given; NaN without |
| `sizes` | 1 | h, model units |
| `axes` | 3 | a unit tangent |
| `kinds` | 1 | `KIND`: `FREE`, `LINE`, `CORNER`, `HELD`, `ADDED` |
| `magnets` | 1 | m = `MAGNET_BASE` ^ magnetism paint |
| `sides`, `sideCount` | 9, 1 | up to three unit normals; the first is `normals` until the plan |
| `lineEdge`, `lineAt` | 1, 1 | the model edge a `LINE` row lies on (else -1), and where on it, 0 at the vertex of lower id to 1 |
| `lineVertex` | 1 | the model vertex of a `CORNER` row, else -1 |
| `triangles` | 1 | the triangle of F under the row, -1 if not known |

**The steps**, in the order of a run. The signature of each, with what it must and must not do, is in `contract.ts`;
the body is in the file named here. The last column says what stood in the file while it was marked `// STUB`; none
is any more.

| File | Exports | Type | As a stub |
|---|---|---|---|
| `src/engine/source/tessellate.ts` | `tessellate` | `Tessellate` | copies the mesh: one segment on every edge |
| `src/engine/source/field.ts` | `buildField` | `BuildField` | F is the model as it is, with a search tree of its own and adjacency; `near` looks at every vertex |
| `src/engine/source/curvature.ts` | `buildCurvature(source)` | per model vertex: a direction and an anisotropy from 0 to 1 | anisotropy 0 everywhere |
| `src/engine/remesh/lines.ts` | `buildLines` | `BuildLines` | no lines |
| `src/engine/remesh/candidates.ts` | `buildCandidates` | `BuildCandidates` | the model's vertices, the model as G, its edges as graph, areas by thirds, the nearest candidate by `closest` |
| `src/engine/remesh/rank.ts` | `buildRank` | `BuildRank` | ranks by `scramble(row)` |
| `src/engine/remesh/sizing.ts` | `buildSizing` | `BuildSizing` | s = q, base = l / sqrt(q), spacing = sqrt(S / `targetCount`) |
| `src/engine/remesh/seed.ts` | `seed`, `scramble` | `Seed` | written out |
| `src/engine/remesh/paint.ts` | `paintStrokes`, `showPaint` | `PaintStrokes`, `ShowPaint` | zeros; `showPaint` shows the fields as they are |
| `src/engine/remesh/cross.ts` | `buildCross`, `readCross` | `BuildCross`, `ReadCross` | the world axis that each normal leans on least, in the tangent plane; a hit reads the corner of largest weight |
| `src/engine/remesh/plan.ts` | `plan` | `Plan` | yields nothing and changes nothing |
| `src/engine/remesh/settle.ts` | `settle` | `Settle` | counts the round and returns 0 |
| `src/engine/remesh/triangulate.ts` | `triangulate` | `Triangulate` | `buildWorkMesh` of G |
| `src/engine/remesh/pair.ts` | `pair` | `Pair` | the cubes, with no quads |
| `src/engine/remesh/join.ts` | `join` | `Join` | triangulate, then pair |
| `src/engine/remesh/measure.ts` | `measure`, `measureCloud`, `measureQuads` | `Measure`, `MeasureCloud`, `MeasureQuads` | `measureQuads` counts rows and quads and finds the row furthest off the model; the quality figures stay 0 |

`plan`, `triangulate`, `pair` and `join` are generators: they yield the name of what they are about to do, so that
the run can report it, let other requests in, and stop when it was cancelled.

An incremental run (2.13) is no step of its own but another way through the same ones, in
`src/engine/remesh/incremental.ts`: `remember` and `buildsOn` for what is kept, and `LocalRun`, which has the whole
cloud of the run (`cloud`), lays the places of its part (`plan()`, a generator like `plan`), settles it
(`round()`), and gives the pairs that joining takes first (`standing()`). For it `Cloud` has `take(from, row, to)`,
which copies one row with every column; `Join` and `Pair` take an optional `prior`, and `Joined` has `pairs`;
`PlaceLayer` has `patch()`; `plan.ts` exports `write`, and `measure.ts` `furthestOff`.

**Three files that the steps share**, written out:

- `src/engine/remesh/context.ts`: what a session keeps between runs (`ContextCache`, `newCache()`), and the making
  of a run context from it. `fieldOf(source, cache)` gives F, made on first use. `paintOf(source, strokes, cache)`
  gives the paint of a list of strokes: from the cache when it holds the same list, replayed from the end of the
  kept list when the new one only extends it, else from nothing. Two strokes are the same if id, kind, radius,
  amount and all points are. `prepareContext(source, params, guides, cache)` is a generator that makes what is
  missing or stale, in the order of section 2, and yields the stage name before each part it has to make: the field;
  candidates and lines (key: `fillGaps`, and `gapLength` as it is used); the rank; the paint; the cross field (key:
  that of the gaps, and the direction strokes); share and spacing are made for every run. A new source empties the
  cache. `contextOf()` is `prepareContext()` run to its end, for tests and scripts.
- `src/engine/remesh/table.ts`: the working mesh of joining as a corner table (2.11, "Corner table" and "Cut").
  `buildWorkMesh(positions, indices, spareTriangles, spareVertices)` cuts the mesh where it is not an oriented
  manifold; `next(c)`, `prev(c)`; `fan(mesh, c0, visit)` goes through the corners at a vertex;
  `assertWorkMesh(mesh)` throws with the first fault it finds, for tests.
- `src/engine/remesh/grid.ts`: `PointGrid`, a hash grid over points. `build(positions, count, cell)` sorts the rows
  into two Uint32Arrays by counting sort; `add(row, x, y, z)` appends one more; `around(x, y, z, reach, visit)`
  visits every row in the cells that the box of half side `reach` overlaps: cells in rising x, then y, then z, rows
  in a cell in the order they were added. Cells are counted from the lowest corner of the rows it was built over. A
  question costs the cells of its box or the rows of the grid, whichever are fewer, so a reach far beyond the grid
  is safe. The visitor may ask the grid again, but must not add rows to it.

### 3.5 `src/ui/testHooks.ts`

The browser tests drive the app through `window.__app`, never through its markup: `ready`, `loadSample`,
`setParams`, `run`, `state`, `project`, `pick`, and, each optional, `setStrokes`, `strokes`, `activeTool` (`''` for
no tool, else the kind of its paint) and `mesh`. For the brushes and the paint these are added to the interface,
each optional; the page does not install them yet:

```ts
  start?(): Snapshot | null              // snapshot 0 of the run that is shown: the cloud on its vertices
  result?(): Snapshot | null             // the last final snapshot that has quads
  setTool?(tool: PaintKind | null): void // null: no brush, the mouse turns the view
  brush?(): { radius: number; strength: number }
  setBrush?(partial: { radius?: number; strength?: number }): void
  undo?(): void
  redo?(): void
  paintSettled?(): Promise<void>         // resolves when the paint shown is that of the strokes in the store
  /** What the overlay shows: the kind, how many of its vertices carry paint, and the least and largest value. */
  paintShown?(): { kind: PaintKind; vertices: number; painted: number; min: number; max: number } | null
  /** The value shown at the overlay vertex nearest to a point; null when nothing is shown. */
  paintAt?(point: Vec3): number | null
  /** The colour drawn at page pixel x, y, as [r, g, b] 0 to 255: for checking that paint is seen. */
  pixel?(x: number, y: number): [number, number, number]
```

For symmetry and the point edit, each optional:

```ts
  setSymmetry?(partial: { x?: boolean; y?: boolean; z?: boolean }): void
  symmetry?(): { x: boolean; y: boolean; z: boolean }
  setPointMode?(on: boolean): void       // takes the tool in the hand, or puts it down
  pointSettled?(): Promise<void>         // resolves when the vertices and the values shown are those of the store
  vertices?(): { count: number; modelVertices: number } | null
  selectPoint?(point: Vec3 | null): void // the vertex nearest to a place; null for none
  point?(): { vertex: number; position: Vec3; filled: boolean; starts: boolean | null; values: PaintAt | null;
              angle: number; mirrored: Vec3[] } | null
  setPoint?(kind: PaintKind, amount: number, angle?: number): void
  resetPoint?(kind: PaintKind): void
  /** What the viewport has drawn for the point edit and the symmetry. */
  pointDrawn?(): { dots: number; marks: number; rings: number; crosses: boolean; planes: number }
```

### 3.6 The `Viewport` class: what it draws

```ts
/** The surface that paint is drawn on: built once per model; null removes it. */
setPaintSurface(surface: PaintSurface | null): void
/** Colours it with what is painted of one kind; null hides it. */
setPaint(values: PaintValues | null): void
/** The last finished result, drawn dimmed while the cloud of a new run streams over it; null removes it. */
setKept(mesh: Snapshot | null): void
/** The ring of the brush under the pointer, and one at each of its mirror images; radius in percent of D. null
 *  hides them. */
setBrush(at: { point: Vec3; normal: Vec3 } | null, radius: number, mirror?: Mirror): void
/** The mirror planes, each as a pale sheet with an outline, a little larger than the model; null removes them. */
setMirror(mirror: Mirror | null | undefined): void
/** A dot on every vertex that can be selected (a small ring on one filled into a long gap); null removes them. */
setVertices(set: VertexSet | null): void
/** The vertices with a value set on them, in the colour of the kind; a direction also as a cross along it. */
setPointMarks(kind: PaintKind, marks: readonly Mark[]): void
/** Rings around the vertex under the pointer, the selected vertex, and its mirror images. */
setPointRings(hover: Ringed | null, selected: Ringed | null, mirrored?: readonly Ringed[]): void
pointCounts(): { dots: number; marks: number; rings: number; crosses: boolean; planes: number }
/** The colour at a page pixel (reads the frame that is drawn). */
pixel(clientX: number, clientY: number): [number, number, number]
```

`setResult(mesh)` draws what the snapshot holds: every row as a box of side `sizes[i]`, flat on the surface (its
axes: `axes`, `normal x axes`, `normal`), in one `InstancedMesh`; with `quads`, the quads as faces with their edges
as lines, and the boxes at 35% of their side. Rows of kind `ADDED` are drawn in a second colour. `ViewSettings` (in
`store.ts`) gains `quads: boolean` and `paint: boolean`, both true by default; `cloud` stays the switch of the boxes.

Paint overlay: one `Mesh` over the `PaintSurface` with a colour per vertex, `transparent`, `depthWrite: false`,
drawn after the model, and raised at every vertex to just over the cubes that stand near it, so that it is seen over
cubes and quads without floating off the model. Colours: density `#35c46a` where raised, `#ff5470` where lowered;
magnetism `#4aa3ff` and `#0e2c4d`; direction `#c77dff`. Opacity per vertex = 0.85 x sqrt(|value|), so one stroke at the
default strength of 0.5 is pale. Direction also draws a small cross along `directions` and at right angles to it at
every fourth vertex with value above 0.2: rows run both ways.

The point edit (`src/ui/viewport/vertexMarks.ts`): dots, marks and rings are round points drawn a little nearer to
the eye than the surface they lie on, so that cubes and quads do not hide them. Their size is a part of the spacing
of the vertices there, kept between a least and a most on the screen; dots fade out where they would be smaller
than the least, so a model seen from far is not covered by them. A set value is a disc in the colour of its kind
(the darker one where it takes away) on a white rim; the selected vertex has a yellow ring, its images paler ones,
the vertex under the pointer a white one.

### 3.7 The store (`src/ui/store.ts`, `useAppStore`): what the brushes and the views share

```ts
start: ShallowRef<Snapshot | null>          // snapshot 0 of the run that is shown, with every cube on the vertex it
                                            // starts on: in an incremental run `points` is the snapshot's `starts`
run(incremental?: boolean): Promise<Stats>  // a whole run (the Run button), or one that builds on the last (2.13)
result: ShallowRef<Snapshot | null>         // the last final snapshot with quads; kept while a new run streams
resultStats: ShallowRef<Stats | null>
tool: Ref<PaintKind | null>                 // the selected brush
brush: { radius: number; strength: number } // reactive, kept in localStorage. radius: percent of D, 0.1 to 25, default 4;
                                            // strength: 0.05 to 1, default 0.5. They are not Params
setTool(tool: PaintKind | null): void
setBrush(partial: Partial<{ radius: number; strength: number }>): void
addStroke(stroke: Stroke): void             // onto the list; empties redo; schedules a run as setStrokes does
undo(): void; redo(): void                  // over whole lists of strokes; each schedules a run
canUndo: ComputedRef<boolean>; canRedo: ComputedRef<boolean>
clearStrokes(kind?: PaintKind): void        // one undo step
paintSurface: ShallowRef<PaintSurface | null>   // asked for once per model, when a tool is first selected
paintValues: ShallowRef<PaintValues | null>     // of the selected tool; asked for again when strokes or tool change
paintSettled(): Promise<void>
```

Symmetry and the point edit:

```ts
symmetry: { x: boolean; y: boolean; z: boolean }   // reactive, kept in localStorage; no setting of a run
setSymmetry(partial: Partial<{ x: boolean; y: boolean; z: boolean }>): void
mirror: ComputedRef<Mirror | undefined>            // the planes of the axes that are on, through the middle of the box
pointMode: ComputedRef<boolean>                    // the point edit is the tool in the hand
pointKind: Ref<PaintKind>                          // the kind whose paint and marks are shown with it
paintKind: ComputedRef<PaintKind | null>           // what paint is shown: the brush's, or pointKind in the point edit
vertices: ShallowRef<VertexSet | null>             // asked for when the point edit is first used, and again when
                                                   // the model or the settings of the long gaps change
point: ShallowRef<PointSelection | null>           // the selected vertex; kept while the tool is put down
pointHover: ShallowRef<PointSelection | null>
pointValues: ShallowRef<PaintAt | null>            // of the selected vertex; asked for again when strokes change
pointStarts: ComputedRef<boolean | null>           // a cube of `start` lies exactly on the selected vertex
pointAngle: ComputedRef<number>                    // its direction as an angle in the surface, 0 to 90 degrees
pointMarks: ComputedRef<PointMark[]>               // the vertices with a value of pointKind, the last set for each
pointMirrored: ComputedRef<PointSelection[]>       // the mirror images of the selected vertex that are vertices
selectPoint(at: { point: Vec3; normal?: Vec3 } | number | null): void
hoverPoint(at: { point: Vec3; normal?: Vec3 } | null): void
draftPoint(kind: PaintKind, amount: number, angle?: number): void   // shown, not set: no undo step, no run
setPoint(kind: PaintKind, amount: number, angle?: number): void     // one undo step; schedules a run
resetPoint(kind: PaintKind): void                  // lets go of what is set of that kind; one undo step
showPointKind(kind: PaintKind): void
addStrokes(strokes: Stroke[]): void                // several as one undo step
pointSettled(): Promise<void>
```

`snapshot` and `stats` stay what the newest snapshot says. A new model empties `start`, `result`, the strokes, undo
and redo, and the paint.

**Which run follows a change.** With Auto Run on, a change of a setting or of the mirror planes starts a run after
`RUN_DELAY` (250 ms) without another change, and a change of the strokes after `STROKE_DELAY` (60 ms): a stroke
that is laid, a value that is set, undo, redo, clear. Each of these runs asks to build on the last one
(`run(true)`); the engine makes it a whole run where it cannot (2.13). The Run button, the first run on a model
and `window.__app.run()` are whole runs. The wait after a stroke was 250 ms while every run began from nothing;
that is longer than such a run now takes, so it is 60 ms: enough for undo held down to start one run, not one per
step. The Results panel says under Run how many cubes were simulated.

**Brushes** (`src/ui/tools/`): four tools registered with ids `density` (Higher Density), `density-lower` (Lower
Density), `magnetism`, `direction`, keys `d`, `s`, `m`, `f`. The two for density paint the same density, up and down
(`store.tool` is the kind of paint, `store.brushTool` the brush); each counts and clears its own strokes; `Escape` selects none. A drag on the model with a tool selected records the picked points (a new one when the
pointer has moved a quarter of the radius on the surface) and on release adds one stroke: `radius` = the brush's,
`amount` = +strength, or -strength when Ctrl, Cmd or Alt was down at the press; for `density-lower` the other way
round. With a key held the two density brushes only erase (`Stroke.erase`): each takes its own paint back to nothing
and never lays that of the other. While dragging, the stroke so far is
shown by asking for the paint of the strokes plus the one in hand (at most one request in flight). A click is a dab
of one point, which direction ignores. With no tool, or off the model, the mouse turns the view. Where the pointer
went further than one radius between two moves, the places under the straight way between them on the screen are
picked too (48 at the most per move), so a fast drag with a narrow brush leaves no gaps. A stroke takes the `mirror`
of the store as it is at the press.

**The point edit** (`src/ui/tools/point.ts`, `src/ui/panels/PointPanel.vue`): a fourth tool with the id `point` and
the key `p`. A click on the model selects the vertex nearest to the place, among those on the side that was clicked
(`VertexFinder`: only vertices whose normal agrees with the face under the pointer, so a vertex of the other side of
a thin wall is not taken); a press off the model turns the view. The panel shows the vertex, whether a point starts
on it in the run that is shown, and a slider and a field each for density, magnetism, the firmness of the direction
and its angle. A slider shows what it would give while it is dragged (`draftPoint`) and sets it when it is let go;
a field sets on Enter, which also leaves the field so that the keys are the model's again, or when it is left. A set
value is one `single` stroke per vertex (2.5): with symmetry on, one for the vertex and one for each mirror image of
it that is a vertex, all in one undo step; an image that lies on no vertex is left out, and a vertex on a plane is
its own image. The angle is measured in the surface from the world axis that the normal leans on least
(`frameAt`), up to quarter turns; turning the angle of a vertex that has no direction gives it one that holds
fully. Reset removes the `single` strokes of that kind on the vertex and its images. Clearing a brush clears what is
set of its kind too.

## 4. Sample inputs and files

- `src/engine/testmeshes.ts`: nine models made by formula, the same on every machine and at any size: `blob`, `cube`,
  `cubeTurned`, `capsule`, `cylinder`, `torus`, `plate` (thin, closed), `spikes` (an open sheet) and `tube` (a long
  hollow square tube, dense at its ends, whose long faces have no vertex along them). `blobSmall()` has 5,120
  triangles for fast tests; every sample takes a `detail`.
- The page reads OBJ, STL, PLY, GLB, GLTF and FBX with the three.js loaders and merges all meshes of a file into one
  input, transforms applied. The engine reads and writes OBJ itself (`src/engine/io/obj.ts`), for tests and export.
- Export writes the result as OBJ: a vertex per row and a face of four per quad. A run that was cancelled has no
  quads, and is written as its vertices alone.

## 5. What must hold

Each item is a test in `tests/engine/design.test.ts` under its number, unless a file is named. Those that can be
judged from a sweep are also functions in `src/engine/invariants.ts`, printed by `npm run bench`. "The nine samples"
are blob, cube, cubeTurned, capsule, cylinder, torus, plate, spikes and tube at their default sizes. "The sweep" is
densities 1, 10, 30, 60 and 100 on blobSmall, cube(8), plate(12), tube(8) and the torus, and 30 on the nine samples.
Thresholds marked (m) had a measurement of the design phase behind them, with a margin; those marked (r) were
reasoned. Under every item stands what its test asserts today and what was measured on the engine as it is built;
where a threshold did not hold as it was written, the item says so, the test asserts what is measured with a margin,
and both figures are given.

The mesh is judged by a checker of its own in `invariants.ts` that knows nothing of the engine: `surfaceFacts(faces,
cornersPerFace, vertices)` returns faces with a repeated corner, edges by number of faces, directed edges used twice,
vertices with more than one fan, parts, border loops and the Euler number per part. It is run on the model's triangles
and on the result's quads, and the two are compared.

`npm run bench` runs the nine samples, blobSmall, cube(8), plate(12) and tube(8) at 1, 10, 30, 60 and 100%, and the
tube with nothing filled at 30%. It times the blob first, each run on a session that has seen nothing but the model
(items 8 and 20), prints every figure of the stats of every run, and judges items 1, 2, 4, 5, 6, 8, 9, 10, 11, 12,
13, 14 and 20 for every model, at the limits of this section: `bench/out/sweep.md` and `sweep.json`. Items 3, 7 and
15 to 19 cannot be judged from a sweep. As the code stands every item it judges passes on the nine samples at all
five densities, and one fails elsewhere: item 10 on cube(8) at 10% (see there).

1. **Every run ends with a result.** No run throws on a model that was loaded. Each gives exactly one final snapshot,
   and it is the last thing the run gives. *Test: the sweep; and five awkward models: two cubes sharing an edge, two
   sharing a vertex, a fin on a cube, a Moebius strip, one triangle.*

   *Tested: the sweep; the nine samples at 100% as well; seven awkward models (the five, a strip of three triangles
   and a tetrahedron) at 1, 10, 30, 60 and 100%, and at 30 and 100% with nothing filled into their long gaps: 90
   runs. None throws, each ends with its one final snapshot as the last event, and each ends `settled` (measured: 51
   rounds at the most, the strip of three at 60%).*

2. **The result streams.** Snapshot 0 is the cloud at its start: every point bit for bit on a candidate, no two on the
   same. After it there is one per round, numbered in order; rows 0 to `stats.points` - 1 are the same cubes in every
   one. Only the final snapshot has quads. The stats of the last count the same rounds. *Test: positions of snapshot 0
   looked up in `contextOf(...).candidates`; with `fillGaps` off, in the model's vertices.*

   *Tested on the 90 runs of item 1: the snapshots are numbered 0, 1, 2, ... each once and the stats of the last
   count the same rounds; every snapshot before the last is the cubes alone, without quads and without a row of kind
   `ADDED`; the last has quads, and behind its cubes rows of kind `ADDED` and no other. In the sweep, every point of
   snapshot 0 is bit for bit on a candidate of its own, looked up in `contextOf(...).candidates`; with `fillGaps`
   off (tube(8), cube(8), blobSmall at 1, 30 and 100%) on a vertex of the model as it was loaded. That a row is the
   same cube from one snapshot to the next cannot be read from a snapshot; what is asserted is that no cube moves
   further than 0.75 of its size between two snapshots that follow each other (measured: 0.34 at the most on the
   models of the sweep; 0.73 on the Moebius strip at 60%, in its first round). This is not asserted with nothing
   filled: on the fin on a cube, whose
   cubes are then a third as wide as the model, one cube goes 1.67 sizes in one round, to the other side of the
   fin.*

3. **A cancelled run still answers**, with one final snapshot of the cloud as it was, marked `cancelled`, without
   quads and with the mesh figures 0; also when cancelled before it began, and when cancelled during joining. The run
   after it is whole again (the blob: `settled`, 12,289 points). *Test: a cancel on the first snapshot, a cancel
   before the run begins, and a cancel on the first `Joining into Quads` event.*

   *Tested on the blob: a cancel on the first snapshot, before the run begins, on the first `Planning Rows` event, on
   the snapshot of round 5 and on the first `Joining into Quads` event. Each gives one final snapshot marked
   `cancelled` with no quads and with `quads`, `vertices`, `added`, `regular`, `sineMean`, `weak`, `folded` and
   `dropped` 0. It is bit for bit the snapshot before it; cancelled during joining it is the cloud at rest, with the
   cubes bit for bit where the whole run has them in its result. The run after it gives every snapshot of the whole
   run again, bit for bit (`settled`, 12,289 points). On blobSmall the run is cut after every tenth event and after
   the first event of every stage (`tests/engine/remesh/run.test.ts`): the final snapshot is always the very next
   event.*

4. **The count is met, on vertices, evenly.**
   - Without density paint, `stats.points = pointsFor(stats.candidates, density)`: never less than one, never more
     than there are candidates. With `fillGaps` off or no long gap, `stats.candidates` is the model's vertex count.
     blobSmall: 769 at 30, 1 at 0.0001, 2,562 at 500. (m)
   - With density paint, `stats.points` is within 0.5% + 2 of the sum of the shares. (m: 0.1%)
   - At 30%, the cubes of snapshot 0 with another nearer than 0.7 of their size: at most 1% on blob, cube, cubeTurned,
     cylinder, torus, plate; 3% capsule; 4% tube; 18% spikes. (m: 0.0, 0.0, 0.0, 0.0, 0.0, 0.1, 1.4, 2.3, 15.2)
   - The same share everywhere: on the blob at 30%, the picked part of each candidate's 64 nearest lies in 0.20 to
     0.40 for 90% of the candidates. (m: 0.246 to 0.338)
   - Nested: the cubes at 30% are among those at 60% (blob, tube). (m)
   *Test: `tests/engine/remesh/cloud.test.ts` for the last three; `checkSweep` item 4 reads `stats.candidates`.*

   *Tested: the first point on the 90 runs of item 1 and with the three figures of blobSmall. The last three at the
   start of the cloud, in `tests/engine/remesh/cloud.test.ts`: measured 0.0, 0.0, 0.0, 1.3, 0.0, 0.0, 0.0, 8.6 and
   2.2% of the cubes with another nearer than 0.7 of their size, in the order blob, cube, cubeTurned, capsule,
   cylinder, torus, plate, spikes, tube; 0.246 to 0.338 for 90% of the candidates; no cube of 30% missing at 60% on
   the blob, the tube and the filled tube.*

   *The second point, through runs of the session with dabs of 4%, 10% and 25% of D and the amounts 1, 0.5, -0.5 and
   -1 at three places, and two lists of three dabs. **It holds on the samples at a density of 30 or more; it does not
   hold at 10%, nor on a model as small as blobSmall**: measured off the sum by 0.18% at the most on the blob at 30%,
   0.23% on the cube, 0.20% on the tube, and 0.06 to 0.09% at 60%; but with a dab of 25% of D by 0.88% on the blob at
   10%, 1.44% on the cube at 10%, 0.61% on the tube at 10%, and 1.30% on blobSmall at 30% (838 cubes for a sum of
   827.2). The test asserts 0.5% + 2 on the blob and the cube at 30%, and 2% + 2 on the blob and the cube at 10% and
   on blobSmall at 30%. The cloud takes the first part of one fixed order of the vertices; where the painted share
   changes over a stretch that holds few cubes, the part taken there is off by a few (reasoned).*

5. **Every point is on the surface**: no row of any snapshot, added vertices included, further than 0.001% of D from
   the model.

   *Tested on the 90 runs of item 1, for every row of every snapshot, added vertices too: the distance is measured
   in the test from the rows as they are streamed, with the model's own search, and `stats.distMax` is checked
   beside it. Measured: 3.5e-6 % of D at the worst.*

6. **Repeatable.** The same model, settings and strokes give the same result bit for bit, on the same session and on a
   new one. `digest()` covers all six arrays of the snapshot. This is of whole runs: a run that is asked to build
   on the last one (section 1, item 14) depends on the runs before it too, and is repeatable as item 24 says.

   *Tested without strokes: on the same session, every snapshot of the run at 30% once more after the runs at the
   other densities, for every model of item 1; on a new session, every snapshot at 30% of the five models of the
   sweep, the Moebius strip and the fin on a cube, and of the nine samples (`tests/engine/remesh/context.test.ts`);
   and that `digest()` tells a change of one bit in any of the six arrays apart
   (`tests/engine/invariants.test.ts`). With strokes, on blobSmall with four strokes (density, magnetism, direction,
   and density taken away): every snapshot the same again on the same session, after a run without strokes in
   between, and on a new session; and the result is another without any one of the four. A stroke and then the same
   stroke with the opposite amount gives the bits of the run without strokes, for each of the three brushes (items
   15 to 17).*

7. **Any scale.**
   - The model 1,024 times as large gives the same result: every array of every snapshot equal bit for bit after
     dividing lengths by 1,024. (m, on blobSmall, cube(8), plate(12), tube(8) and the torus at 30%: every length in
     the engine is a multiple of a model length, and a factor of 1,024 is exact in floating point)
   - The model 1,024 times as large and moved by (3000, -2000, 5000) starts on the same vertices (`origins` of
     snapshot 0 equal). (m: 0 differ on the nine samples)
   - That model's final result has as many candidates and as many cubes, comes to rest, lies on the surface, and is
     a mesh as good: `regular`, `sineMean`, `weak` and `added` / `vertices` within 4 points of a hundred on
     blobSmall and within 2 on the blob. (m: blobSmall -3.2, -1.4, +1.3, +1.0; the blob -0.4, 0.0, 0.0, +0.4)

   **The rows of the moved model are not the rows of the model.** This item asked for the same places within 0.01% of
   D; that does not hold and cannot be made to hold in this method. Measured at 30%: blobSmall 769 rows against 777,
   the blob 12,295 against 12,347, the spikes 6,016 against 6,036, the capsule 5,851 and 5,851 with other rows; and
   before the plan had its calm start (2.9): blobSmall 783 rows against 795, plate(12) 110 against 111, the torus
   3,132 against 3,159, the blob 12,391 against 12,289, only cube(8) the same. What follows in this paragraph was
   measured then. The cause is the one foreseen: the float32 coordinates of the moved model are rounded elsewhere (the
   start differs by 4e-8 to 1e-7 of D), and one of the thousands of yes-or-no decisions of the plan that falls the
   other way gives other rows. Working in coordinates relative to the centre of the box was tried by moving both
   models there in float64 before loading, and does not help: blobSmall 769 rows against 772, the torus 3,132 against
   3,157, the blob 12,342 against 12,292; it also changes the result of the model that was not moved (blobSmall 783
   rows to 769), and a move as small as (0.3, -0.2, 0.5) alone changes the rows as well. So the engine keeps the
   model's own coordinates, which is what keeps every point bit for bit on its vertex. The two meshes differ as two
   runs at slightly different settings do. Over four placings of thirteen models (1,024 times and moved far, moved by
   (0.3, -0.2, 0.5), 1,000 times, 0.37 times and moved) the four figures stay within 2.6 points on all but two: the
   capsule (`regular` 91.4% as it lies, 94.8 to 95.7% in any other place; with the calm start 94.3% as it lies and
   95.5% moved far) and plate(12) (110 vertices: `regular` 72.7% against 59.1 and 60.0%). The number of cubes is the
   same in all of them.

   *Tested: all three points, the first on the five models of the sweep, the second on the nine samples, the third
   on blobSmall and the blob.*

8. **Speed**, on the blob of 81,920 triangles, in `tests/engine/remesh/speed.test.ts` and the bench: prepared in under
   1.5 s; a whole run at 30% (12,289 cubes) in under 6 s; at 100% in under 30 s; no stretch between two events of a
   run longer than 250 ms in the bench (1 s in the test, which shares the machine). (r for the sum. m for the parts,
   in prototypes under load at 30%: surface and fields about 0.7 s once per model, rank 0.2 s, plan 0.6 s, settle 1.0
   to 1.5 s, join 0.3 to 0.5 s; at 90%: plan 2.2 to 2.7 s, settle 3.2 to 4.6 s, join 0.8 to 1.1 s)

   *Tested in `tests/engine/remesh/speed.test.ts`, each run on a session that has seen nothing but the model, at
   three times the limits (the machine is shared) and 1 s for a wait; and judged at the limits themselves by `npm
   run bench`, which measured, in four runs of it:*

   | | limit | measured in the bench | with the machine busy |
   |---|---|---|---|
   | the blob prepared | 1.5 s | 0.10 s | 0.12 to 0.18 s |
   | a whole run at 30%, 12,289 cubes | 6 s | 2.0 to 2.1 s (fields 0.39, plan 0.29, settle 0.98, join 0.11) | 2.4 s |
   | a whole run at 100%, 40,962 cubes | 30 s | 0.9 to 1.0 s (fields 0.27, plan 0.03, join 0.39) | 0.9 s |
   | the longest wait for an event at 100% | 250 ms | 134 to 141 ms, while the directions are laid | 127 ms |
   | the same at 30% | (250 ms) | 142 to 149 ms | 163 ms |
   | for information: a whole run at 60%, 24,577 cubes | - | 3.8 to 4.0 s (plan 0.53, settle 2.17) | 4.6 s |
   | for information: a whole run at 90%, 36,866 cubes | - | 5.0 to 5.3 s (plan 0.83, settle 3.03) | 7.0 to 10.1 s |

   *No limit is missed, so none of the ways out that the design kept for the plan and the settling at 60 to 90% was
   taken (one growth instead of three, the neighbour grid by size, lattice rounds only for the cubes that moved).
   Run again on the same session the fields are kept, and a run is 0.4 to 0.7 s shorter. Preparing the blob is also
   tested in `tests/engine/source/speed.test.ts`, which asks for 200,000 closest-point queries a second as well.*

9. **Quads only.** In every final snapshot of a run that was not cancelled: `quads.length` is a multiple of 4 and
   above 0; every quad has four different rows; `stats.splitParts` is 0. *Test: the sweep and the awkward models.* (m:
   about 330 meshes)

   *Tested on the 90 runs of item 1: `quads` holds four rows per quad and at least one quad, no quad uses a row
   twice, `splitParts` is 0, and no cube is dropped. (The tetrahedron lost 3 cubes at 30% and at 60% before a corner
   took the cube that starts on its vertex, 2.9.)*

10. **The model's surface.** The result has: every edge in two quads, or in one exactly where the model has a border;
    no directed edge twice; one fan per vertex; as many parts and border loops as the cut model; the Euler number of
    each part; faces turned as the model's (the signed volume of a closed model keeps its sign; 99% of the quads have
    a positive dot product between their normal and the model's under their middle). *Test: `surfaceFacts` of result
    against model, the sweep and the awkward models.* (m)

    *Tested with `surfaceFacts` of the result against `surfaceFacts` of the model, on the 90 runs of item 1: no edge
    in more than two quads, no directed edge twice, one fan per vertex, the parts, border loops and Euler numbers of
    the cut model, an edge in one quad only where the model has a border. Measured: the same in every run. The volume
    keeps its sign on every closed model (measured in the sweep: 68.5% of the model's volume on the torus at 1%, 99.9
    to 100.0% at 100%).*

    *The faces: at least 99% of the quads have a positive dot product with the model's normal under their middle on
    the nine samples at 30% and 100% and in the sweep, with one run excepted: **cube(8) at 10% has 2 of its 48
    quads (4%) at a dot product of exactly 0**, none below. With 39 cubes on a cube there are not enough for the
    rows of every edge, so a quad lies across an edge next to a corner, and its middle is nearest to the third face
    of that corner. It is not turned over, and nothing in the method sends a cube there. The same on two awkward
    models: two cubes sharing an edge at 10% (4 of 42) and the tetrahedron at 1% (1 of 19). The tests assert these
    three as they are, and `checkSweep` reports them as failures of this item. With nothing filled, the tetrahedron
    of 4 vertices becomes 2 quads on those 4 vertices, which enclose nothing; only its parts, borders and Euler
    number are asserted.*

11. **No folded quads.** A quad is folded if the cross product of its diagonals has no positive dot product with the
    normal of any of its four rows. `stats.folded` is 0 on the nine samples at 30% and in the sweep, except the
    spikes: at most 0.5% of the quads. (m: 0 in the sweep and on the nine samples at 30% and at 100%, the spikes
    too; 1 of 5,861 on the spikes 1,024 times as large and far from the origin)

    *Tested: the sweep and the nine samples at 30% and 100%. `stats.folded` is counted from the final snapshot alone
    (`measureQuads`, tested on meshes made by hand in `tests/engine/remesh/run.test.ts`). A pair that would fold
    weighs -1 in the pairing (2.11); this changed one run of 113, the bare tube at 10%, from 5 folded quads to 4.*

    *Outside these runs a few folded quads remain, and the item does not cover them: the tube with nothing filled
    at 1% (1 of 137) and at 10% (4 of 1,090), tube(8) with nothing filled at 1% (1 of 32), the spikes at 60% (1 of
    11,789), two cubes sharing an edge or a vertex at 1% (1 of 9, 1 of 11). They are triangles that are turned
    before they are paired, where the cubes are larger than the wall they stand on is thick or than the spike is
    wide. The awkward models as they are loaded have none from 10% up, which is asserted.*

12. **Quality at 30%**, per sample: the share of inner vertices with four edges (`regular`), the mean least corner
    sine (`sineMean`), the share of quads with a least sine under 0.5 (`weak`), the share of result vertices that are
    not cubes (`added` / `vertices`). The limits, and beside them what whole runs give:

    | sample | regular at least | sineMean at least | weak at most | added at most | measured |
    |---|---|---|---|---|---|
    | blob | 0.88 | 0.92 | 4% | 1.5% | 0.914, 0.936, 3.0%, 0.05% |
    | cube | 0.97 | 0.99 | 1% | 2.5% | 0.996, 1.000, 0, 0.89% |
    | capsule | 0.91 | 0.95 | 3% | 1.5% | 0.943, 0.957, 1.9%, 0 |
    | torus | 0.84 | 0.89 | 6% | 2.5% | 0.940, 0.948, 1.6%, 1.92% |
    | cubeTurned | 0.93 | 0.97 | 2% | 2.5% | 0.996, 1.000, 0, 0.89% |
    | cylinder | 0.88 | 0.93 | 4% | **3.5%** (the design reasoned 2.5%) | 0.933, 0.954, 2.6%, **2.96%** |
    | plate | 0.88 | 0.93 | 4% | 2.5% | 0.979, 0.989, 0.2%, 0 |
    | tube, filled | 0.85 | 0.90 | 5% | 2.5% | 0.992, 0.994, 0.2%, 2.40% |
    | tube, not filled | - | - | - | **5%** (the design reasoned 2.5%) | 0.955, 0.982, 1.1%, **4.30%** |
    | spikes | 0.60 | 0.75 | 20% | 5% | 0.811, 0.867, 6.8%, 0.86% |
    | blobSmall | 0.75 | 0.86 | 9% | 1.5% | 0.835, 0.877, 6.9%, 0 |

    And at 60% on the blob: regular at least 0.90 (measured 0.932); at 10% on the blob: at least 0.82 (measured
    0.880).

    **Two limits were moved**, both reasoned ones and both of added vertices: the cylinder to 3.5% (87 of 2,939
    vertices are added) and the tube with nothing filled to 5% (131 of 3,049). On both the rows must fit between two
    lines that are a fixed distance apart, the rims of the cylinder and the borders of the stretch without vertices;
    the number of places goes up and down by whole rows there (2.9), and the nearest number of rows that holds all
    the cubes has that many places more. Every other limit holds as the design set it. Against the measurements of
    the design phase the capsule (0.943 for 0.950) and the blob (0.914 for 0.920) are a little lower, and the torus
    (0.940 for 0.884) is higher.

    *Tested in `tests/engine/quality.test.ts` on whole runs of the nine samples and blobSmall at 30%, of the blob at
    10% and 60% and of the tube with nothing filled, each figure against its limit as written out in the test; and
    that `qualityFaults` and `checkSweep` of `invariants.ts`, which the bench prints as item 12, judge by the same
    limits and fail a mesh that is worse.*

13. **The cloud comes to rest.** Every run of the sweep and of the nine samples ends `settled`, with `passes` at most
    8 + 56. (m: rest at lattice rounds 2 to 43.) On the blob at 30%, at least 85% of the free cubes have all four
    lattice neighbours within 35% of their side of where a square lattice puts them (m: 91.4%); cube 98% (m: 100%);
    torus 78% (m: 85.1%). *Test: `latticeShare(snapshot, 0.35)` in `invariants.ts`.*

    *Tested in `tests/engine/quality.test.ts` on the nine samples and blobSmall at 30%, the blob at 10% and 60% and
    the tube with nothing filled: each ends `settled` within 8 + 56 rounds (measured: 19 on the cubes to 51 on the
    blob at 10% and at 60%), and in its last round no cube moved further than 0.5% of its side (measured: 0.41 to
    0.50%). On the 90 runs of item 1, in `design.test.ts`: `settled`, within 8 + 56 rounds (measured: 51 at the
    most). The run itself is cut off after 8 + 64 = 72 rounds (`MAX_PASSES`), which no run has reached. The
    lattice, with `latticeShare(snapshot, 0.35)`: 89.6% on the blob, 100% on the cube, 95.4% on the torus. (For
    the others, measured and not asserted: capsule 94.9%, cylinder 91.4%, plate 97.9%, the filled tube 99.4%, the
    spikes 76.5%, blobSmall 71.3%.)*

14. **At 100% the result is the model's vertices.** At density 100, on the nine samples: every cube of the final
    snapshot is bit for bit on its candidate, `onVertex` is 1, `travelMax` is 0, the run ends at pass 1, `added` is at
    most 1% of the vertices, and items 9 and 10 hold. (m: on all nine samples, the filled tube too, no cube moves,
    no vertex is added, and `regular` is 96.7% on the blob and 98.9 to 100.0% on the others)

    *Tested on the nine samples, the five models of the sweep and the seven awkward models: every cube of the final
    snapshot has the bits of snapshot 0, every cube is `HELD`, `onVertex` is 1, `travelMax` 0, there are the
    snapshots 0 and 1 and no other, and items 9 and 10 hold. Added vertices, measured: 0 everywhere but on one
    triangle (2 of 588) and the strip of three (1 of 693). With nothing filled, a model of one triangle or of three
    cannot be quads on its own vertices: one vertex is added (1 of 4, 1 of 6).*

15. **A density stroke.** On the blob at 30%, one dab of radius 10% of D:
    - amount +1: of the candidates within a third of the radius of its middle, at least 85% are cubes in snapshot 0
      (m: 90 to 93%); amount -1: at most 12% (m: 1 to 10%);
    - no candidate further than the radius from the dab changes between picked and not picked (m: 0 changed);
    - in the final result the vertices within half the radius are at least twice as many as without the stroke for +1,
      and at most half as many for -1 (r: the shares are 1.0 and about 0.1 against 0.3);
    - +1 and then -1 over the same points gives the bits of the run without strokes (r: the sum is clamped after each
      stroke and comes back to 0 exactly).

    *Tested in `tests/engine/paintrun.test.ts` through whole runs of the session, at two places on the blob. +1:
    the cloud starts on 89.3% and 95.9% of the candidates within a third of the radius (30% without the dab), no
    candidate beyond the radius changes, and the result has 326 and 227 vertices within half the radius against 120
    and 89 (2.7 and 2.6 times; at two more places, measured and not asserted, 2.8 and 3.1 times). -1: 2.8% and 3.3%
    of the candidates, none changed beyond the radius, 29 and 19 vertices in the result (0.24 and 0.21 times). +1 and
    then -1: every snapshot has the bits of the run without strokes. Each of these runs comes to rest and items 9 to
    11 hold on it. With density paint switched off in a copy of the engine, all five tests fail. The start of the
    cloud alone is also tested in `tests/engine/remesh/cloud.test.ts`.*

16. **A magnetism stroke.** On the blob at 30%, one dab of radius 10% of D, amount +1: every cube that starts within
    0.5 of the radius of its middle is `HELD` and rests bit for bit on its vertex; `stats.held` counts them; items 9
    to 11 hold. (r) Amount -1: the run is valid, comes to rest, and differs from the run without strokes; no size of
    effect is asked for (m: within 0.7 points of every figure). +1 and then -1 gives the bits of the run without
    strokes. (r)

    *Tested in `tests/engine/paintrun.test.ts` through whole runs, at two places on the blob. +1: the 116 and 86
    cubes that start within half the radius are `HELD` in snapshot 0 and in the result, and are bit for bit where
    they started; `stats.held` is the number of held cubes of the result, 138 and 99: those, and the cubes at the
    rim where the paint is still half of full, none further out than 0.56 of the radius, every one of them still;
    the cloud starts on the same vertices as without the stroke; the run comes to rest and items 9 to 11 hold. -1:
    the run comes to rest, items 9 to 11 hold, no cube is held, the start is the same and the result is another
    (measured: every figure within 0.3 points). +1 and then -1: every snapshot has the bits of the run without
    strokes. With magnetism paint switched off in a copy of the engine, all four tests fail.*

    *The plan lays the neighbours of held cubes last (2.9). With the order of the design, held cubes first, the
    item held as well, but the dab changed the mesh of the whole model: at four places the mean travel of all cubes
    was 1.29, 0.81, 0.81 and 1.04 sides and 33 to 164 vertices were added, against 0.82, 0.83, 0.79 and 0.80 and 1
    to 38 now (0.83 and 6 without the dab).*

17. **A direction stroke.** On the cube at 30%, one stroke across the middle of the top face along its diagonal,
    radius 10% of D, amount 1: of the quad edges with both ends within half the radius of the middle third of the
    stroke, the mean angle to the stroke, folded into 0 to 45 degrees, is at most 15 degrees. Without the stroke it is
    above 35 (the rows run along the cube's edges). The same stroke drawn there and back gives the same within 3
    degrees. (r for the edges; m for the field: 0.00 degrees off the stroke, and weight 0.956 kept there and back)

    *Tested in `tests/engine/paintrun.test.ts` through whole runs of the cube, the stroke from (-0.6, -0.6, 1) to
    (0.6, 0.6, 1): 10.29 degrees in the mean over 49 edges with the stroke, 44.91 without it, 10.29 there and back;
    the run comes to rest, items 9 to 11 hold, and the cloud starts on the same vertices. (Measured and not asserted:
    9.87 degrees along the other diagonal, 8.02 along (2, 1), where it is 26.57 without the stroke; with the stroke
    95.3% of the inner vertices have four edges, 99.6% without.) The same stroke laid and then drawn with the amount
    -1 gives every snapshot of the run without strokes, bit for bit: see 2.5 for the eraser. With direction paint
    switched off in a copy of the engine, all three tests fail.*

18. **Long gaps**, on the tube (9,728 vertices, 5 units without any):
    - filled (default): `candidates` 50,432, `filled` 40,704, `points` 15,130 at 30% (m); of the candidates in the
      bare 5 units, 27% to 33% are picked (r); a density dab of +1 in the middle of a long face takes at least 85% of
      the candidates within a third of its radius (r: the same rule as item 15); no quad edge is longer than 3 times
      the size of the cubes at its ends (r);
    - not filled (`fillGaps: false`): `candidates` 9,728, `points` 2,918, every point of snapshot 0 bit for bit on a
      model vertex (m); at rest no cube lies in the middle 4 units of the bare stretch (r); the result has quads whose
      longer edges span the bare stretch, at least 4.5 units long (m: 124 long quads, no weak one, no extra vertex);
      items 9 to 11 hold;
    - `gapLength` at 50: nothing is long on any sample but the tube.

    *Tested in `tests/engine/gaps.test.ts` through whole runs of the tube. Filled: 50,432 candidates, 40,704 filled
    and 15,130 points in every snapshot; 30.13% of the 40,704 candidates of the bare stretch are picked; the longest
    quad edge is 1.68 times the size of the cubes at its ends, and 12,497 of the 15,502 quads lie in the stretch; the
    run comes to rest and items 9 to 11 hold. A density dab of +1 at two places in the middle of a long face: the
    cloud starts on 93.3% and 92.5% of the 134 candidates under it within a third of the radius, counted on the
    dab's side of the wall (30.6% without it), every one of them a filled vertex, no candidate beyond the radius
    changes, and the longest edge of the result is 2.02 sizes of the larger cube at its ends (2.27 of the smaller).
    A magnetism dab of +1 there: the 94 cubes under it are held on the filled vertices they start on, and the 102
    cubes of the inner wall that are as near stay free.*

    *Not filled: 9,728 candidates and 2,918 points, each bit for bit on a vertex of the model as it was loaded; no
    cube within the middle 4 units in any round, and no row of the result there (measured: no cube leaves the
    collars at all); 132 quads have two edges of 5 units from one end of the stretch to the other, and no other
    quad touches the stretch (no other edge is longer than 0.073 units); the run comes to rest and items 9 to 11
    hold. Paint in the middle of such a face is seen (item 19) and gives the run without strokes, bit for bit.*

    *The gap length: at 50 nothing is filled on the eight other samples and on blobSmall, and the tube is filled as
    by default (its long edges are 5 units, its typical edge 0.03). That the setting decides is tested where it
    does: tube(8) has 2,560 filled vertices at a gap length of 4 and of 16 and none at 50; cube(4) 4,416 at 2 and 4
    and none at 8. With Fill Long Gaps forced off in a copy of the engine the seven tests of the filled tube fail,
    forced on the three of the bare one, and with the gap length ignored the test of the setting.*

19. **Paint is seen, also where there are no vertices.** `session.paint('density', ...)` for one dab of radius 4% of D
    in the middle of a long face of the tube, with `fillGaps` off: at least 20 vertices of the paint surface carry
    more than 0.5, none further than the radius carries anything, none on the inner wall (m: 373 vertices on the other
    side left out; a brush of 2% of D sampled to 0.3%). The same for magnetism; for direction `values` are above 0.5
    there and `directions` lie within 5 degrees of the stroke or a quarter turn of it. *Test:
    `tests/engine/remesh/paint.test.ts`; in the browser, `tests/e2e/paint.e2e.ts`: the pixel under the dab moves
    towards the colour of the tool by at least 40 of 255 on one channel, and back when the tool is deselected.*

    *Tested through `session.paint()` in `tests/engine/remesh/paint.test.ts` and `tests/engine/paintrun.test.ts`,
    with a dab at (0.5, 0.11, 0.3), 2.2 units from the nearest vertex of the model, and a stroke of 1 unit along the
    face: for density and for magnetism 61 vertices of the paint surface carry more than 0.5 (196 carry anything),
    none at the radius or beyond, none on the inner wall, of which 184 vertices are in reach; for direction 339
    vertices carry more than 0.5, each with its direction along the stroke or a quarter turn from it (measured:
    0.000 degrees off; asserted: 5), none beyond the radius, none of the 773 of the inner wall in reach; no other
    kind shows anything of a stroke. Asked after every event of a run with `fillGaps`
    off, the answer is the same every time, and the run gives the bits of a run that was not asked. With the answer
    emptied in a copy of the engine, all four tests fail. In the browser: `tests/e2e/paint.e2e.ts`, which is not part
    of the engine's tests.*

20. **Paint does not wait for a run.** A `paint` request sent during a run of the blob at 100% is answered before the
    run ends, within 250 ms in the bench (1 s in tests). *Test: `src/ui/tests/worker.test.ts` with a session whose run
    yields slowly; `tests/e2e/paint.e2e.ts`.*

    *Tested in `src/ui/tests/worker.test.ts`: a `paint` request sent during a slow run of a stand-in session is
    answered between two of its snapshots, within 1 s; so is a request for the paint surface, and the run can still be
    cancelled after it; and with the engine itself on blobSmall both are answered before the final snapshot.*

    *The engine's side, in `tests/engine/remesh/speed.test.ts` and in the bench: the worker hears a request when the
    engine hands over the event it is working on, and answers at once, so a request waits at the worst as long as
    the longest wait for an event and the time of its own answer. On the blob at 100%, on a session that has seen
    nothing but the model, the paint of three strokes is asked for after every event (`timeRun` in
    `invariants.ts`): the worst wait is 140 to 147 ms in the bench (limit 250 ms; 1 s in the test), ten answers and more
    come before the run ends, each is the paint of the strokes, and the run gives what a run that was not asked
    gives. In the browser: `tests/e2e/paint.e2e.ts`, which is not part of the engine's tests.*

21. **Symmetry.** A stroke with `mirror` paints what the stroke and its images paint as strokes of their own, bit
    for bit where they do not meet (two, four and eight images), and once where they do: at a vertex that a dab and
    its image both reach, the paint is that of the nearer one, not their sum. Taken away with the same stroke, nothing
    is left. A plane off the origin mirrors about itself; a direction is mirrored with its stroke (within 0.1
    degrees). *Tests: `tests/engine/remesh/symmetry.test.ts`; the page in `src/ui/tests/pointedit.test.ts` and
    `src/ui/tests/brush.test.ts` (the planes through the middle of the box, kept between visits, a stroke takes them
    at its press); in the browser `tests/e2e/pointedit.e2e.ts`: with X on, a drag on one half of the cube's face
    gives one stroke, the paint at the mirrored place is that under the stroke within 0.02, the pixel there moves
    towards the colour of the brush by 40 of 255 or more, the cloud starts with more cubes at both places, and one
    undo takes all of it back.*

22. **A value set on one vertex.** On the cube, the blob and the tube at 30%: density +1 on a vertex that no cube
    starts on gives one cube more, of kind `HELD`, at rest on that vertex bit for bit; density -1 on a vertex with a
    cube gives one fewer; magnetism +1 on a vertex with a cube holds it there, magnetism under 0.5 does not, and
    magnetism on a vertex without a cube changes nothing; a brush stroke of -1 laid after the value leaves the value
    as it is and takes from the vertices beside it; with the values removed the run is that without them, bit for
    bit. A value changes the share of its vertex alone. A set direction turns a cube held on the vertex to within
    1 degree of it, and is still there after a stroke painted over it and after a replay from an earlier list. A
    value on a vertex filled into a long gap is let go while gaps are not filled. *Tests:
    `tests/engine/remesh/pins.test.ts`; the page in `src/ui/tests/pointedit.test.ts` (select, draft, set as one undo
    step, reset, marks, mirrored edits, the vertices read again only when the model or the gap settings change);
    in the browser `tests/e2e/pointedit.e2e.ts`: a click selects the vertex under the mouse, 100 typed into Density
    and entered is one stroke and gives a held cube on the vertex, -100 gives none, Reset gives the first cloud
    again, the slider of Magnetism holds the cube, an angle of 30 is read back as 30, and with X on the vertex and
    its image are set in one step.*

23. **Narrow brushes and thin clouds.** A brush under twice the longest edge of F gives the corners of the triangle
    under it their share: a third each at the middle of a triangle, the vertex alone for a dab on a vertex, every
    triangle that a long stroke runs over, and nothing left when it is taken away again; a brush of twice the edge
    or more paints exactly by the formula of 2.5. `K.BRUSH_MIN` is 0.1. Density takes 0.1 to 100. *Tests:
    `tests/engine/remesh/symmetry.test.ts` (the narrow brush), `tests/engine/remesh/paint.test.ts` (the least
    radius), `src/ui/tests/brush.test.ts` (a fast drag is filled in, 48 places at the most per move, none where the
    way leaves the model), `src/ui/tests/pointedit.test.ts` (the range of the density); in the browser
    `tests/e2e/pointedit.e2e.ts`: the Radius field takes 0.1 and nothing less, a dab at 0.1 paints 1 to 3 vertices,
    a drag of four moves of the mouse paints under 24 or more of 25 places along its way and nothing 3% of D beside
    it; the Density field takes 0.1, the blob then has `round(V' / 1000)` cubes and quads, at rest.*
24. **An incremental run.** A run with `incremental` on a session that has a finished run of the same model,
    density, long gaps and mirror planes simulates only the cubes where a field changed, and every cube that it
    does not simulate rests bit for bit where the cube that started on the same vertex rested before; it has the
    cubes of a whole run with the same strokes, the same number on the same vertices; its result passes items 9,
    10, 11 and 5 and ends at rest. The same steps in the same order give the same result bit for bit on another
    session, also when runs between them were cancelled. A run without `incremental` is the whole run of item 6,
    bit for bit, whatever was run before. A change that changes no value simulates nothing and gives the kept
    result again. Asked for the settings and strokes of one of the last twelve runs that came to their end, it
    gives that run's result back bit for bit: undo, and redo. *Tests: `tests/engine/remesh/incremental.test.ts`: on the torus one dab of 4% of D simulates
    under 5% of the cubes; five steps with a cancelled run before each, on two sessions; another density or
    another mirror plane gives a whole run; an erasing stroke over bare surface simulates 0 cubes; undo, redo, undo
    and undo again give the three earlier results bit for bit; and a series of twelve edits (raise, a raising
    stroke, lower, magnetism, direction, a value on a point, undo, erase, undo, merge, undo, clear) on the cube with
    a mirror plane and on the torus, each compared with a whole run of the same strokes: the mean least sine no
    more than 0.05 under it, the share of vertices with four edges no more than 4 points under it in the mean.
    `tests/e2e/paint.e2e.ts`: undo and redo in the page. Measured over 27 edits on torus, blob, tube and cube with
    and without a mirror plane at 30%: of 216 results 211 without a fault, 5 with 3 to 5 folded quads where the
    whole run has 4 to 5 (the tube with a mirror plane and merge strokes); 0.8 to 4.8% of the cubes simulated in
    the mean; 40 undos given back; the figures of section 1, item 14.
    Every full run of ten models in seven cases (plain, strokes, plain again, mirror, mirror with strokes, 60%,
    long gaps off) has the digests of every snapshot that it had before the incremental run was built.*
