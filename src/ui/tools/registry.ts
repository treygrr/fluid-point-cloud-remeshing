// The tools of the top bar. A tool is an object; registerTool() adds it, and the bar, the shortcuts, the settings
// strip and the pointer handling follow from it. See tools/index.ts for where to register one.
import { computed, shallowReactive, shallowRef } from 'vue'
import type { Component } from 'vue'
import type { AppStore } from '../store'
import type { SurfaceHit, Viewport } from '../viewport/Viewport'

export interface ToolContext {
  store: AppStore
  viewport: Viewport
}

export interface ToolPointer {
  hit: SurfaceHit | null     // the surface of the model under the cursor
  x: number                  // pixels from the top left of the viewport
  y: number
  pressed: boolean           // between this tool's onDown and onUp
  ctrl: boolean
  shift: boolean
  alt: boolean
  pressure: number           // 0 to 1; 0.5 for a mouse
  event: PointerEvent
}

/** The keys held with a pointer event, as tools see them: Cmd counts as Ctrl. */
export function modifiersOf(
  event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
): Pick<ToolPointer, 'ctrl' | 'shift' | 'alt'> {
  return { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey, alt: event.altKey }
}

export interface Tool {
  id: string
  label: string
  icon: string               // the `d` of an SVG path in a 24 by 24 box, drawn as a line
  shortcut: string           // one letter or digit, lower case; '' for none
  hint?: string              // shown in the settings strip while the tool is active
  settings?: Component       // shown in the settings strip while the tool is active
  hidden?: boolean           // not in the bar: started by a control elsewhere
  cursor?: string            // CSS cursor over the viewport
  /** Without onDown the left button orbits, as it does for the Orbit tool. With it, the left button belongs to the
   *  tool; right orbits, middle pans, the wheel zooms. Return false to let a press go. */
  onDown?(pointer: ToolPointer, context: ToolContext): boolean | void
  /** Every move over the viewport, pressed or not. */
  onMove?(pointer: ToolPointer, context: ToolContext): void
  onUp?(pointer: ToolPointer, context: ToolContext): void
  /** The pointer has left the viewport: hide the brush circle. */
  onLeave?(context: ToolContext): void
  /** A press that ends without onUp: Escape, or the system took the pointer. */
  onCancel?(context: ToolContext): void
  /** A key without Ctrl, Cmd or Alt, before the shortcuts of the tools get it. True when the tool has used it. */
  onKey?(key: string, context: ToolContext): boolean
  onActivate?(context: ToolContext): void
  onDeactivate?(context: ToolContext): void
}

const ORBIT: Tool = {
  id: 'orbit', label: 'Orbit', shortcut: 'q',
  icon: 'M12 4a8 8 0 1 0 8 8M12 4c-2.5 2-3.8 4.7-3.8 8s1.3 6 3.8 8M4 12c2 2.2 4.7 3.3 8 3.3M20 4v5h-5M20 9a8 8 0 0 0-3-3.5',
}

const tools = shallowReactive<Tool[]>([ORBIT])
const active = shallowRef<Tool>(ORBIT)

/** Tools appear in the bar in the order they are registered. One with a known id replaces the earlier one. */
export function registerTool(tool: Tool): void {
  const at = tools.findIndex(t => t.id === tool.id)
  if (at < 0) tools.push(tool)
  else tools[at] = tool
  if (active.value.id === tool.id) active.value = tool
}

export const visibleTools = computed(() => tools.filter(tool => !tool.hidden))
export const activeTool = computed(() => active.value)

/** The viewport pane calls onDeactivate and onActivate when this changes. */
export function activateTool(id: string): void {
  const tool = tools.find(t => t.id === id)
  if (tool) active.value = tool
}

export function toolForShortcut(key: string): Tool | undefined {
  return tools.find(tool => !tool.hidden && tool.shortcut !== '' && tool.shortcut === key.toLowerCase())
}
