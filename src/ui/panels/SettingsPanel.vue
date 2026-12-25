<script setup lang="ts">
// Every field of Params, built from PARAM_META: a new setting shows up here without any change to this file.
import { DEFAULT_PARAMS } from '../../engine/defaults'
import type { Params } from '../../engine/types'
import { PARAM_GROUPS, metaOf, paramDisabled } from '../params'
import type { ParamKey } from '../params'
import { useAppStore } from '../store'
import NumberControl from './NumberControl.vue'
import ShapePanel from './ShapePanel.vue'

const store = useAppStore()

const groups = PARAM_GROUPS.map(group => ({ ...group, fields: group.keys.map(key => ({ key, meta: metaOf(key) })) }))

const set = (key: ParamKey, value: unknown): void => store.setParams({ [key]: value } as Partial<Params>)

const disabled = (key: ParamKey): boolean => paramDisabled(key, store.params)
</script>

<template>
  <div class="settings">
    <ShapePanel />
    <details v-for="(group, at) in groups" :key="group.id" class="group" open>
      <summary>{{ group.title }}</summary>
      <template v-for="{ key, meta } in group.fields" :key="key">
        <NumberControl
          v-if="meta.kind === 'number'" v-bind="meta"
          :model-value="(store.params[key] as number)" :reset-to="(DEFAULT_PARAMS[key] as number)"
          :disabled="disabled(key)" :data-param="key" @update:model-value="set(key, $event)"
        />
        <label v-else-if="meta.kind === 'enum'" class="row" :title="meta.help">
          <span class="label">{{ meta.label }}</span>
          <select
            class="wide" :value="store.params[key]" :data-param="key"
            @change="set(key, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="option in meta.options" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label v-else class="row" :title="meta.help">
          <span class="label">{{ meta.label }}</span>
          <span class="wide check">
            <input
              type="checkbox" :checked="Boolean(store.params[key])" :data-param="key"
              @change="set(key, ($event.target as HTMLInputElement).checked)"
            >
          </span>
        </label>
      </template>
      <button v-if="at === groups.length - 1" class="btn small reset" @click="store.resetParams()">
        Reset Settings
      </button>
    </details>
  </div>
</template>

<style scoped>
.reset { margin-top: 6px; }
</style>
