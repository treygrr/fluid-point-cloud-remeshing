// The tabs on the right. To add one, register it here.
import { ref, shallowReactive } from 'vue'
import type { Component } from 'vue'
import BakePanel from './BakePanel.vue'
import ResultsPanel from './ResultsPanel.vue'

export interface PanelTab {
  id: string
  label: string
  component: Component       // fills the tab area, which scrolls; it stays alive while another tab is shown
}

/** The id of the tab that is shown. */
export const openTab = ref('results')

export const panelTabs = shallowReactive<PanelTab[]>([])

export function registerTab(tab: PanelTab): void {
  const at = panelTabs.findIndex(t => t.id === tab.id)
  if (at < 0) panelTabs.push(tab)
  else panelTabs[at] = tab
}

registerTab({ id: 'results', label: 'Results', component: ResultsPanel })
registerTab({ id: 'bake', label: 'Bake', component: BakePanel })
