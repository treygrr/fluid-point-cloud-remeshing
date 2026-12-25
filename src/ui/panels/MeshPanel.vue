<script setup lang="ts">
// The mesh is made when the step is entered: there is nothing to set, only what came of it.
import { count, percent } from '../format'
import { useAppStore } from '../store'

const store = useAppStore()
</script>

<template>
  <section v-if="store.mesh && store.stats && store.source" class="group">
    <h3>New Mesh</h3>
    <dl class="facts">
      <div><dt>Quads</dt><dd class="num">{{ count(store.stats.quads) }}</dd></div>
      <div title="The triangles of the model that was opened."><dt>Triangles Before</dt><dd class="num">{{ count(store.source.triangles) }}</dd></div>
      <div title="Inner vertices with four edges."><dt>Regular</dt><dd class="num">{{ percent(store.stats.regular) }}</dd></div>
    </dl>
  </section>
</template>
