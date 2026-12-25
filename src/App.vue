<script setup lang="ts">
// The shell: the steps on top, what the step is set with beside the view, and dropping a file anywhere.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { accepted, filePicker } from './ui/files'
import { installTestHooks } from './ui/installTestHooks'
import StepPanel from './ui/panels/StepPanel.vue'
import StepActions from './ui/StepActions.vue'
import StepBar from './ui/StepBar.vue'
import { useAppStore } from './ui/store'
import ViewportPane from './ui/viewport/ViewportPane.vue'
import WarningDialog from './ui/WarningDialog.vue'

const store = useAppStore()
const pane = ref<InstanceType<typeof ViewportPane> | null>(null)
const dropping = ref(false)
installTestHooks(store, () => pane.value?.viewport ?? null)

function onPick(event: Event): void {
  const input = event.target as HTMLInputElement, files = [...(input.files ?? [])]
  input.value = ''                                 // so that the same file can be picked again
  if (files.length > 0) store.openFiles(files)
}

// dragenter and dragleave also come from every element inside, hence the look at relatedTarget: it is null when the
// pointer leaves the window.
const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false
function onDragOver(event: DragEvent): void {
  if (!hasFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dropping.value = true
}
function onDragLeave(event: DragEvent): void {
  if (event.relatedTarget === null) dropping.value = false
}
function onDrop(event: DragEvent): void {
  dropping.value = false
  if (!hasFiles(event)) return
  event.preventDefault()
  const files = [...(event.dataTransfer?.files ?? [])]
  if (files.length > 0) store.openFiles(files)
}

onMounted(() => {
  window.addEventListener('dragenter', onDragOver)
  window.addEventListener('dragover', onDragOver)
  window.addEventListener('dragleave', onDragLeave)
  window.addEventListener('drop', onDrop)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragenter', onDragOver)
  window.removeEventListener('dragover', onDragOver)
  window.removeEventListener('dragleave', onDragLeave)
  window.removeEventListener('drop', onDrop)
})
</script>

<template>
  <div class="app">
    <StepBar class="steps" />
    <StepPanel class="panel" />
    <StepActions class="actions" />
    <ViewportPane ref="pane" class="view" />
    <input :ref="el => { filePicker = el as HTMLInputElement | null }" type="file" multiple hidden :accept="accepted()" data-role="file" @change="onPick">
    <WarningDialog />
    <div v-if="dropping" class="drop" data-role="drop"><b>Drop to open the model</b></div>
  </div>
</template>

<style scoped>
/* On a phone what is around the cut-outs of the screen has the colour of the bars. Two fingers never zoom the page: once
   only the model is in sight there would be no way back. */
.app { display: grid; height: 100dvh; padding: env(safe-area-inset-top) env(safe-area-inset-right) var(--safe-bottom) env(safe-area-inset-left); background: var(--panel); touch-action: pan-x pan-y;
  grid-template: 'steps steps' var(--bar) 'panel view' minmax(0, 1fr) 'actions view' auto / 312px minmax(0, 1fr); }
.steps { grid-area: steps; }
.panel { grid-area: panel; border-right: 1px solid var(--line); }
.actions { grid-area: actions; border-top: 1px solid var(--line); border-right: 1px solid var(--line); }
.view { grid-area: view; }
.drop { position: fixed; inset: 8px; z-index: 30; display: grid; place-items: center; font-size: 18px;
  background: #1a1d23cc; border: 2px dashed var(--accent); border-radius: 8px; pointer-events: none; }
/* The model takes the screen. The settings come up between it and the buttons, and it stays in sight above them. */
@media (max-width: 760px), (max-height: 500px) {
  .app { grid-template: 'steps' var(--bar) 'view' minmax(0, 1fr) 'panel' auto 'actions' auto / minmax(0, 1fr); }
  .panel, .actions { border-right: 0; }
}
/* On its side: the buttons, the brushes and the settings are in a column on the right (ViewportPane.vue puts its parts here). */
@media (max-height: 500px) and (orientation: landscape) {
  .app { grid-template: 'steps steps' var(--bar) 'tabs panel' auto 'stage panel' minmax(0, 1fr) 'stage actions' auto / minmax(0, 1fr) minmax(208px, auto); }
  .actions { width: 0; min-width: 100%; }
}
</style>
