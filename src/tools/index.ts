import type { AnyToolDefinition } from "./define.js";
import { eventTools } from "./events.js";
import { issueTools } from "./issues.js";
import { metaTools } from "./meta.js";
import { projectTools } from "./projects.js";
import { surveyTools } from "./survey.js";
import { sweepTools } from "./sweep.js";

/**
 * The one place a tool becomes reachable. A tool that is not in this array does
 * not exist, which is what keeps registration from drifting per file.
 */
export const tools: AnyToolDefinition[] = [
  ...metaTools,
  ...projectTools,
  ...surveyTools,
  ...issueTools,
  ...sweepTools,
  ...eventTools,
];

export { defineTool, registerTools, render } from "./define.js";
export type { AnyToolDefinition, ToolContext, ToolDefinition } from "./define.js";
