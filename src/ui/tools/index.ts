// Registers the tools. To add some, write a module that exports Tool objects (see registry.ts) and list them here, in
// the order of the bar. The brushes for density, merging, magnetism and direction are in brush.ts (docs/DESIGN.md, section 1);
// what they paint is drawn on the model by the viewport. The point edit is in point.ts (section 1, item 12), the seams
// and the flow in seam.ts (item 15).
import { makeBrush } from './brush'
import { pointTool } from './point'
import { registerTool } from './registry'
import type { Tool } from './registry'
import { seamTools } from './seam'

const TOOLS: Tool[] = [
  makeBrush('density'), makeBrush('density-lower'), makeBrush('merge'), makeBrush('magnetism'), makeBrush('direction'),
  pointTool, ...seamTools,
]

for (const tool of TOOLS) registerTool(tool)
