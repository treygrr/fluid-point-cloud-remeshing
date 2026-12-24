<script setup lang="ts">
// The shell: where the bar, the panels and the viewport sit, and dropping a file anywhere.
import { onBeforeUnmount, onMounted, ref } from 'vue'
import BrushPanel from './ui/panels/BrushPanel.vue'
import PointPanel from './ui/panels/PointPanel.vue'
import SettingsPanel from './ui/panels/SettingsPanel.vue'
import SidePanel from './ui/panels/SidePanel.vue'
import ViewPanel from './ui/panels/ViewPanel.vue'
import { useAppStore } from './ui/store'
import { installTestHooks } from './ui/installTestHooks'
import TopBar from './ui/TopBar.vue'
import ViewportPane from './ui/viewport/ViewportPane.vue'

const store = useAppStore()
const pane = ref<InstanceType<typeof ViewportPane> | null>(null)
const dropping = ref(false)
installTestHooks(store, () => pane.value?.viewport ?? null)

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
  store.loadFiles(files).catch(() => undefined)              // the store shows what went wrong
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
    <TopBar class="top" />
    <aside class="left"><BrushPanel /><PointPanel /><SettingsPanel /><ViewPanel /></aside>
    <ViewportPane ref="pane" />
    <SidePanel />
    <div v-if="dropping" class="drop" data-role="drop"><b>Drop to load the model</b></div>
  </div>
</template>

<style scoped>
.app { display: grid; height: 100%; grid-template: 42px minmax(0, 1fr) / 312px minmax(0, 1fr) 270px; }
.top { grid-column: 1 / -1; }
.left { min-height: 0; overflow-y: auto; scrollbar-gutter: stable; scrollbar-width: thin; background: var(--panel);
  border-right: 1px solid var(--line); }
.drop { position: fixed; inset: 8px; z-index: 10; display: grid; place-items: center; font-size: 18px;
  background: #1a1d23cc; border: 2px dashed var(--accent); border-radius: 8px; pointer-events: none; }
</style>
