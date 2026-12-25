// The way from a model to a baked mesh, step by step, and what is looked at in each step. A step works on what the one
// before it made: going back takes away what the later ones made (store.ts, `goTo`).
export type ViewName = 'base' | 'fluid' | 'mesh' | 'baked'
export type Step = 'open' | 'fluid' | 'face' | 'mesh' | 'bake'

export const VIEWS: readonly { view: ViewName; label: string; help: string }[] = [
  { view: 'base', label: 'Base', help: 'The model as it was opened.' },
  { view: 'fluid', label: 'Fluid', help: 'The bubbles on the model.' },
  { view: 'mesh', label: 'Retopologized', help: 'The new mesh of quads.' },
  { view: 'baked', label: 'Baked', help: 'The new mesh with the baked maps.' },
]
export const labelOf = (view: ViewName): string => VIEWS.find(v => v.view === view)!.label

export const STEPS: readonly { step: Step; label: string; view: ViewName; says: string }[] = [
  { step: 'open', label: 'Open', view: 'base', says: 'Open a model, and choose whether both sides should be the same.' },
  { step: 'fluid', label: 'Fluid', view: 'fluid', says: 'Simulate the bubbles, then push them around until you like them. Each becomes a quad.' },
  { step: 'face', label: 'Face Topology', view: 'base', says: 'Edge loops around the eyes, nose, mouth and ears, so that a face can be animated.' },
  { step: 'mesh', label: 'Mesh', view: 'mesh', says: 'The bubbles become a mesh of quads.' },
  { step: 'bake', label: 'Bake', view: 'baked', says: 'Puts the detail and the colors of the original on the new mesh.' },
]
export const at = (step: Step): number => STEPS.findIndex(s => s.step === step)
export const infoOf = (step: Step): (typeof STEPS)[number] => STEPS[at(step)]
