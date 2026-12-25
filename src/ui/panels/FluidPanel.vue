<script setup lang="ts">
// Every field of Params, built from PARAM_META: a new setting shows up here without any change to this file.
import { DEFAULT_PARAMS } from '../../engine/defaults'
import type { Params } from '../../engine/types'
import { PARAM_GROUPS, metaOf, paramDisabled } from '../params'
import type { ParamKey } from '../params'
import { useAppStore } from '../store'
import NumberControl from './NumberControl.vue'

const store = useAppStore()
const groups = PARAM_GROUPS.map(group => ({ ...group, fields: group.keys.map(key => ({ key, meta: metaOf(key) })) }))
const set = (key: ParamKey, value: unknown): void => store.setParams({ [key]: value } as Partial<Params>)
const disabled = (key: ParamKey): boolean => paramDisabled(key, store.params)
</script>

<template>
  <div>
    <details v-for="group in groups" :key="group.id" class="group" open>
      <summary>{{ group.title }}</summary>
      <template v-for="{ key, meta } in group.fields" :key="key">
        <NumberControl
          v-if="meta.kind === 'number'" v-bind="meta"
          :model-value="(store.params[key] as number)" :reset-to="(DEFAULT_PARAMS[key] as number)"
          :disabled="disabled(key)" :data-param="key" @update:model-value="set(key, $event)"
        />
        <label v-else-if="meta.kind === 'enum'" class="row" :title="meta.help">
          <span class="label">{{ meta.label }}</span>
          <select class="wide" :value="store.params[key]" :data-param="key" @change="set(key, ($event.target as HTMLSelectElement).value)">
            <option v-for="option in meta.options" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <label v-else class="row" :title="meta.help">
          <span class="label">{{ meta.label }}</span>
          <span class="wide check"><input type="checkbox" :checked="Boolean(store.params[key])" :data-param="key" @change="set(key, ($event.target as HTMLInputElement).checked)"></span>
        </label>
      </template>
    </details>
    <section class="group last">
      <label class="check" title="Simulates again after every change of a setting. Once you have brushed the bubbles it waits for the button.">
        <input v-model="store.autoRun" type="checkbox" data-role="auto-run">Simulate as I Change Settings
      </label>
      <button class="btn small" @click="store.resetParams()">Reset Settings</button>
    </section>
  </div>
</template>

<style scoped>
.last { display: grid; justify-items: start; gap: 9px; padding-top: 10px; }
</style>
