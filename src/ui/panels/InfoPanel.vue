<script setup lang="ts">
// The figures of the view that is shown.
import { computed } from 'vue'
import type { ViewName } from '../steps'
import { useAppStore } from '../store'
import Facts from './Facts.vue'
import { viewSections } from './results'

const props = defineProps<{ view: ViewName }>()
const store = useAppStore()
const sections = computed(() => viewSections(props.view, store.source, store.stats, store.mesh !== null, store.baked, store.status === 'running'))
</script>

<template><Facts :sections="sections" data-role="info" :data-of="props.view" /></template>
