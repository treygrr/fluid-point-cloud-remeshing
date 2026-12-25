// Files in and out: the one hidden field that files are chosen with, and what is written.
import { shallowRef } from 'vue'
import { MODEL_EXTENSIONS } from './io/loadFile'
import { PICTURE_TYPES } from './io/paint'
import type { AppStore } from './store'

/** The field for a model and what belongs to it. It is in App.vue. */
export const filePicker = shallowRef<HTMLInputElement | null>(null)
export const chooseFiles = (): void => filePicker.value?.click()

/** On a phone nothing is said: iOS greys out files whose ending it does not know, and it knows few of these. */
export const accepted = (): string | undefined =>
  matchMedia('(pointer: coarse)').matches ? undefined : MODEL_EXTENSIONS.map(e => `.${e}`).join(',') + `,.bin,.mtl,${PICTURE_TYPES}`

function download(parts: BlobPart[], type: string, name: string): void {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob(parts, { type }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}
const nameOf = (store: AppStore): string => (store.source?.name ?? 'model').replace(/\.[^.]+$/, '')
const messageOf = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason)

export async function saveObj(store: AppStore): Promise<void> {
  try {
    download([await store.exportObj()], 'text/plain', `${nameOf(store)}_quads.obj`)
  } catch (reason) { store.error = `The mesh could not be exported: ${messageOf(reason)}` }
}
export async function saveBake(store: AppStore): Promise<void> {
  try {
    download([await store.bakeFiles()], 'application/zip', `${nameOf(store)}_baked.zip`)
  } catch (reason) { store.error = `The files could not be written: ${messageOf(reason)}` }
}
