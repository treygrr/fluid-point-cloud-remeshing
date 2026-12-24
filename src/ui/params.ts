// What the page does to Params before the engine sees them: limits, storage, and the groups of the settings panel.
import { DEFAULT_PARAMS, PARAM_META, makeParams } from '../engine/defaults'
import type { EnumMeta, NumberMeta, ToggleMeta } from '../engine/defaults'
import type { Params } from '../engine/types'

export type ParamKey = keyof typeof PARAM_META
export type AnyMeta = NumberMeta | EnumMeta<string> | ToggleMeta

/** The meta of a field as any of the three kinds, whatever kinds Params has fields of at the moment. */
export function metaOf(key: ParamKey): AnyMeta {
  return PARAM_META[key]
}

export interface ParamGroup { id: string; title: string; keys: ParamKey[] }

const LISTED: ParamGroup[] = [
  { id: 'cloud', title: 'Cloud', keys: ['density'] },
  { id: 'gaps', title: 'Long Gaps', keys: ['fillGaps', 'gapLength'] },
  { id: 'relax', title: 'Relax', keys: ['relaxPasses'] },
]

/** Every field of Params with a control. One that is missing from the list above ends up under Other. */
export const PARAM_GROUPS: ParamGroup[] = (() => {
  const listed = new Set(LISTED.flatMap(group => group.keys))
  const rest = (Object.keys(PARAM_META) as ParamKey[]).filter(key => !listed.has(key))
  return rest.length > 0 ? [...LISTED, { id: 'other', title: 'Other', keys: rest }] : LISTED
})()

/** Whether a setting is shown greyed, because the one it belongs to is off: Long From while Fill Long Gaps is off. */
export function paramDisabled(key: ParamKey, params: Params): boolean {
  return key === 'gapLength' && !params.fillGaps
}

export function clampNumber(value: number, meta: NumberMeta): number {
  const v = Math.min(meta.max, Math.max(meta.min, value))
  return meta.integer ? Math.round(v) : v
}

/** `params` with `partial` laid over it. Rules between settings, such as a smallest that may not pass a largest,
 *  belong here: the one that was not changed gives way. */
export function mergeParams(params: Params, partial: Partial<Params>): Params {
  return makeParams({ ...params, ...partial })
}

/** What of a stored text can be used: the fields that `meta` knows, with values that fit their kind, numbers brought
 *  within their limits. Everything else is left behind, so settings saved by an older build bring in no stale
 *  fields. */
export function readStored(text: string | null, meta: Record<string, AnyMeta>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  let stored: Record<string, unknown> = {}
  try {
    const value: unknown = JSON.parse(text ?? '{}')
    if (value && typeof value === 'object') stored = value as Record<string, unknown>
  } catch { /* damaged storage: nothing */ }
  for (const [key, field] of Object.entries(meta)) {
    const value = stored[key]
    if (field.kind === 'number' && typeof value === 'number' && Number.isFinite(value)) {
      result[key] = clampNumber(value, field)
    } else if (field.kind === 'toggle' && typeof value === 'boolean') {
      result[key] = value
    } else if (field.kind === 'enum' && field.options.some(option => option.value === value)) {
      result[key] = value
    }
  }
  return result
}

/** Reads stored parameters; anything that is missing or makes no sense gets its default. */
export function parseParams(text: string | null): Params {
  return mergeParams(DEFAULT_PARAMS, readStored(text, PARAM_META) as Partial<Params>)
}
