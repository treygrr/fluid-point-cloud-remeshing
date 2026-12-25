// Small changes to the shaders of three.js materials, for what the drawing needs and the materials do not have.
import type { IUniform, Material, Vector4 } from 'three'

type Shader = Parameters<Material['onBeforeCompile']>[0]

/** A change to a shader, with a name that tells the programs of differently changed materials apart. */
export interface ShaderChange {
  name: string
  apply(shader: Shader): void
}

/** Applies the changes to a material when its program is built. */
export function changeShader<M extends Material>(material: M, ...changes: ShaderChange[]): M {
  material.onBeforeCompile = shader => {
    for (const change of changes) change.apply(shader)
  }
  material.customProgramCacheKey = () => changes.map(change => change.name).join(',')
  return material
}

function addToVertexMain(shader: Shader, uniforms: string, code: string): void {
  const end = shader.vertexShader.lastIndexOf('}')
  shader.vertexShader = `${uniforms}\n${shader.vertexShader.slice(0, end)}${code}\n}`
}

/** Gives every point the depth of one `lift.value` model units nearer to the eye, and leaves it where it is on the
 *  screen. What is drawn so lies in front of a surface that it follows only roughly, as quads do on a curved model.
 *  For a camera with perspective. */
export function nearer(lift: IUniform<number>): ShaderChange {
  return {
    name: 'nearer',
    apply(shader) {
      shader.uniforms.nearerBy = lift
      addToVertexMain(shader, 'uniform float nearerBy;', `
  gl_Position.z = (gl_Position.z + projectionMatrix[2][2] * nearerBy) * gl_Position.w / (gl_Position.w - nearerBy);`)
    },
  }
}

/** Darkens what lies beyond a plane: `plane.value` holds its normal and how far along that it lies. */
export function dimmedBeyond(plane: IUniform<Vector4>): ShaderChange {
  return {
    name: 'dimmed',
    apply(shader) {
      shader.uniforms.dimPlane = plane
      shader.vertexShader = `varying vec3 vModelAt;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vModelAt = position;')
      shader.fragmentShader = `uniform vec4 dimPlane;\nvarying vec3 vModelAt;\n${shader.fragmentShader}`.replace('#include <color_fragment>',
        '#include <color_fragment>\n  if (dot(vModelAt, dimPlane.xyz) < dimPlane.w) diffuseColor.rgb *= 0.22;')
    },
  }
}

/** Makes the square of a point round, with a dark rim. */
export const ROUND: ShaderChange = {
  name: 'round',
  apply(shader) {
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
  float fromMiddle = length(gl_PointCoord - 0.5);
  if (fromMiddle > 0.5) discard;
  if (fromMiddle > 0.36) diffuseColor.rgb *= 0.25;`)
  },
}

/** Moves every vertex along its normal by its own `raisedBy`, in model units: a skin over the surface and over what
 *  lies on it there. The geometry needs normals and one `raisedBy` per vertex. */
export const RAISED: ShaderChange = {
  name: 'raised',
  apply(shader) {
    shader.vertexShader = `attribute float raisedBy;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n  transformed += normal * raisedBy;')
  },
}

/** Darkens a box of side 1 around the origin along its twelve edges, so that boxes side by side are told apart. */
export const BOX_EDGES: ShaderChange = {
  name: 'boxEdges',
  apply(shader) {
    shader.vertexShader = `varying vec3 vInBox;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n  vInBox = position;')
    // On a face of the box one of the three distances is 0, and the middle one is the distance to the nearest edge.
    shader.fragmentShader = `varying vec3 vInBox;\n${shader.fragmentShader}`.replace('#include <color_fragment>', `
  #include <color_fragment>
  vec3 toFace = 0.5 - abs(vInBox);
  float toEdge = max(min(toFace.x, toFace.y), min(max(toFace.x, toFace.y), toFace.z));
  float soft = fwidth(toEdge);
  diffuseColor.rgb *= mix(0.42, 1.0, smoothstep(0.045 - soft, 0.045 + soft, toEdge));`)
  },
}

/** Makes a round shape clear where it is looked at straight on and dense along its outline, as a soap bubble is: what
 *  it holds is seen through its middle, and the bubble itself by its rim. */
export const BUBBLE: ShaderChange = {
  name: 'bubble',
  apply(shader) {
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  float bubbleFacing = abs(dot(normalize(normal), normalize(vViewPosition)));
  diffuseColor.a *= mix(1.0, 0.1, bubbleFacing * bubbleFacing);`)
  },
}
