# Fluid Point Cloud Remeshing

Retopology by simulated fluid, in the browser. Open a high resolution model, and get a clean mesh of quads with its
detail baked onto it.

**[Open the app](https://treygrr.github.io/fluid-point-cloud-remeshing/)**

Models stay on your computer: there is no server that they are sent to.

## How it works

1. **Open** a model: OBJ, STL, PLY, GLB, GLTF or FBX. If you want, both sides are made the same.
2. **Fluid.** Bubbles start on the vertices of the model, and surface tension draws them into a film. Each bubble holds a
   square. You set how many there are, and can push them around with a brush.
3. **Face Topology.** If the model has a face, edge loops are laid around its eyes, nose, mouth and ears, so that it can be
   animated. The loops can be moved, and laid by hand.
4. **Mesh.** The bubbles become a mesh of quads only. Export it as OBJ.
5. **Bake** the normals, distance, ambient occlusion and textures of the original onto the new mesh. Download it as GLB and
   OBJ with every map as PNG.

The method is described in [docs/DESIGN.md](docs/DESIGN.md).

## Run it yourself

Needs Node 26.

```sh
npm ci
npm run dev
```

`npm test` runs the tests, `npm run build` makes the page in `dist`.

## Work of others

See [THIRD_PARTY.md](THIRD_PARTY.md): the plan of the quads follows AutoRemesher, and faces are found with MediaPipe.
