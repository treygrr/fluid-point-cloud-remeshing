<script setup lang="ts">
// Asked before something that the user made is taken away.
import { ref, watch } from 'vue'
import { useAppStore } from './store'

const store = useAppStore()
const dialog = ref<HTMLDialogElement | null>(null)
watch(() => store.warning, warning => {
  if (warning && !dialog.value?.open) dialog.value?.showModal()
  if (!warning && dialog.value?.open) dialog.value.close()
}, { flush: 'post' })
const listed = (losses: readonly string[]): string => losses.length < 2 ? losses.join() : `${losses.slice(0, -1).join(', ')} and ${losses.at(-1)}`
</script>

<template>
  <dialog ref="dialog" class="ask" data-role="warning" aria-labelledby="ask-title" @cancel.prevent="store.answer(false)" @click.self="store.answer(false)">
    <form v-if="store.warning" method="dialog" @submit.prevent>
      <b id="ask-title">{{ store.warning.title }}</b>
      <p>This removes {{ listed(store.warning.losses) }}.</p>
      <span class="answers">
        <button type="button" class="btn big" data-action="stay" autofocus @click="store.answer(false)">Stay</button>
        <button type="button" class="btn big primary" data-action="go" @click="store.answer(true)">{{ store.warning.yes }}</button>
      </span>
    </form>
  </dialog>
</template>

<style scoped>
.ask { width: min(380px, calc(100vw - 32px)); padding: 0; color: var(--text); background: var(--panel-raised); border: 1px solid var(--accent); border-radius: 9px; box-shadow: 0 14px 44px #000a; }
.ask::backdrop { background: #0c0e1299; }
form { display: grid; gap: 9px; padding: 17px 18px 16px; line-height: 1.5; }
b { font-size: 15px; font-weight: 600; }
p { color: var(--text-dim); }
.answers { display: flex; gap: 8px; margin-top: 6px; }
.answers .btn { flex: 1; }
</style>
