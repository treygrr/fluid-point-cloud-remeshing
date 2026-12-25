// The contract of baking: what a model carries besides its shape, what can be asked for, and what comes out.
import type { Vec3 } from '../types'

/** What the file gives for every triangle of SourceInput, in the same order. */
export interface Skin {
  uvs: Float32Array | null         // six per triangle: u and v of its three corners, v going up
  normals: Int16Array | null       // nine per triangle: the normals of its corners, times 32767
  colors: Uint8Array | null        // nine per triangle: the colours painted on its corners, sRGB
  material: Uint16Array | null     // the material of each triangle; null: all have the first
}

/** A picture that a material uses. Rows go from the top down; four bytes per pixel. */
export interface Picture { width: number; height: number; pixels: Uint8Array | Uint8ClampedArray }

/** Where on a picture a uv is: x = a u + b v + c and y = d u + e v + f, both 0 to 1, y going down. */
export interface PictureUse {
  picture: number                  // its place in the list of pictures; nothing is there while the picture is missing
  matrix: [number, number, number, number, number, number]
  repeat: boolean                  // outside 0 to 1 it starts over; else its border goes on
}

export type PictureKind = 'color' | 'normal' | 'roughness' | 'metalness' | 'emissive'
export const PICTURE_KINDS: readonly PictureKind[] = ['color', 'normal', 'roughness', 'metalness', 'emissive']

export interface Material {
  name: string
  color: Vec3                      // linear, 0 to 1: the picture is multiplied by it
  emissive: Vec3
  roughness: number; metalness: number
  bump: [number, number]           // how strong the normal picture is, along u and v; a negative one turns it over
  maps: Partial<Record<PictureKind, PictureUse>>
}

/** Everything that the surface of a model is painted with. */
export interface Paint { materials: Material[]; pictures: (Picture | null)[] }

export type MapKind = 'normal' | 'distance' | 'occlusion' | 'color' | 'roughness' | 'metalness' | 'emissive'
export const MAP_KINDS: readonly MapKind[] = ['normal', 'distance', 'occlusion', 'color', 'roughness', 'metalness', 'emissive']

export interface BakeSettings {
  size: number                     // texels along a side: 512 to 8192
  normal: boolean; distance: boolean; occlusion: boolean; textures: boolean
  rays: number                     // per texel, for the occlusion
  occlusionReach: number           // how far something darkens what is near it, percent of D
  reach: number                    // how far from the new mesh the original is looked for, percent of D; 0: found out
}

export const DEFAULT_BAKE: Readonly<BakeSettings> = {
  size: 2048, normal: true, distance: true, occlusion: true, textures: true, rays: 16, occlusionReach: 15, reach: 0,
}

/** The new mesh with its texture layout. A vertex on a seam is there once for each side of it. */
export interface BakedMesh {
  positions: Float32Array
  normals: Float32Array
  tangents: Float32Array           // xyz, and the side that the bitangent is on: cross(normal, tangent) * w
  uvs: Float32Array                // v going up
  vertices: Uint32Array            // of the mesh without seams: the vertex that each one is
  quads: Uint32Array
  triangles: Uint32Array           // the same quads, cut in two each
}

/** What comes out, for the page: one byte per value, rows from the top down. */
export interface Baked {
  size: number
  mesh: BakedMesh
  /** normal, color and emissive as RGBA; the others as one value each. Distance: 128 is on the new mesh, 255 is
   *  `range` outside of it and 1 as far inside. */
  maps: Partial<Record<MapKind, Uint8Array>>
  range: number                    // model units
  charts: number
  used: number                     // the share of the texture that the mesh covers, 0 to 1
  missed: number                   // the share of its texels that no ray found the original from, 0 to 1
  reach: number                    // model units
  ms: number; msUnwrap: number
}
