<script setup lang="ts">
// Groups of lines, each a name and a figure.
import type { ResultSection } from './results'

defineProps<{ sections: ResultSection[] }>()
</script>

<template>
  <div class="sections">
    <section v-for="section in sections" :key="section.title">
      <h3 v-if="sections.length > 1">{{ section.title }}</h3>
      <dl class="facts">
        <div v-for="item in section.lines" :key="item.label" :title="item.help"><dt>{{ item.label }}</dt><dd class="num" :class="{ warn: item.warn }">{{ item.value }}</dd></div>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.sections { display: grid; gap: 11px; }
h3 { margin-bottom: 2px; font-size: 12px; font-weight: 600; }
</style>
