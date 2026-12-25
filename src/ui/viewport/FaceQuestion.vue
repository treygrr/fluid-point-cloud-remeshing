<script setup lang="ts">
// Asked in the step of the face when none was found: should loops be laid by hand?
import { useAppStore } from '../store'

const store = useAppStore()
</script>

<template>
  <div class="card" role="dialog" aria-label="Face loops" data-role="face-question">
    <b>No face found</b>
    <p>Do you want to add face loops yourself?</p>
    <span class="answers">
      <button class="btn big primary" data-action="face-skip" @click="store.goTo('mesh')">Skip</button>
    </span>
  </div>
</template>
