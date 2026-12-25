# Third party work

## AutoRemesher

https://github.com/huxingyi/autoremesher

The plan of the squares (`src/engine/remesh/planfield.ts`, `plangrid.ts`, `plan.ts`) follows its method: a field of
directions with whole quarter turns, pairs of turns taken away along a path, and the quad cover.

MIT License

Copyright (c) 2026 Dust3D Project <jeremy-at-dust3d dot org>.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## MediaPipe

https://github.com/google-ai-edge/mediapipe

The page uses the library `@mediapipe/tasks-vision` and the model Face Landmarker (`src/worker/face_landmarker.task`,
unchanged) to find the face of a model. Copyright The MediaPipe Authors. Apache License, Version 2.0:
https://www.apache.org/licenses/LICENSE-2.0 (a copy is in `licenses/Apache-2.0.txt`)
