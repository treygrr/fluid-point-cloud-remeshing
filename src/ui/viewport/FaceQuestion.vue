<script setup lang="ts">
// Asked in the step of the face when none was found: should loops be laid by hand? Then what to do on the model while one is,
// and after each which one comes next.
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { PARTS } from '../face/outlines'
import { useAppStore, useBrushStore } from '../store'
import { LOOP_COLOURS } from './loops'

const store = useAppStore()
const brush = useBrushStore()
const part = computed(() => PARTS.find(p => p.part === store.placing))
/** The parts that have no loop yet, or only one of two. */
const left = computed(() => PARTS.filter(({ part, pair }) => store.loops.filter(l => l.part === part).length < (pair ? 2 : 1)))
watch(() => left.value.length, count => { if (count === 0) store.laying = false })
const where = computed(() => (!store.mirror ? '' : part.value?.pair ? ' The other side gets the same.' : ' It goes over the middle.'))

// The pointer has one use at a time: it lays a loop, or it is a brush.
watch(() => store.placing, placing => { if (placing) brush.tool = 'orbit' }, { immediate: true })
watch(() => brush.tool, tool => { if (tool !== 'orbit') store.placing = null })
const onKey = (event: KeyboardEvent): void => { if (event.key !== 'Escape') return; if (store.placing) store.placing = null; else store.laying = false }
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  store.placing = null                     // as when the loops are applied meanwhile
})
</script>

<template>
  <div class="card" role="dialog" aria-label="Face loops" data-role="face-question">
    <template v-if="part">
      <b><i :style="{ background: LOOP_COLOURS[part.part] }" />Tap the model where the {{ part.one.toLowerCase() }} is</b>
      <p>Or press there and drag to set the size.{{ where }} To turn the model, drag beside it.</p>
      <span class="answers"><button class="btn" data-action="face-cancel" @click="store.placing = null">Cancel</button></span>
    </template>
    <template v-else-if="store.laying">
      <b>What do you want to add {{ store.loops.length > 0 ? 'next' : 'first' }}?</b>
      <span class="answers four">
        <button v-for="p in left" :key="p.part" class="btn" :data-place="p.part" @click="store.placing = p.part"><i :style="{ background: LOOP_COLOURS[p.part] }" />{{ p.one }}</button>
      </span>
      <span class="answers"><button class="btn" data-action="face-back" @click="store.laying = false">{{ store.loops.length > 0 ? 'Done' : 'Back' }}</button></span>
    </template>
    <template v-else>
      <b>No face found</b>
      <p>Do you want to add face loops? They let the quads run around the eyes, nose, mouth and ears.</p>
      <span class="answers">
        <button class="btn primary" data-action="face-add" @click="store.laying = true">Add Loops</button>
        <button class="btn" data-action="face-skip" @click="store.withoutLoops()">Skip</button>
      </span>
    </template>
  </div>
</template>

<style scoped>
i { flex: none; display: inline-block; width: 9px; height: 9px; border-radius: 50%; }
b i { margin-right: 7px; }
.card .four { display: grid; grid-template-columns: repeat(auto-fit, minmax(60px, 1fr)); }
.card .four .btn { min-width: 0; padding: 0; }
</style>
