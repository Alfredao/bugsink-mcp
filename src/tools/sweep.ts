import { z } from "zod";
import { defineTool } from "./define.js";
import { sweepStale } from "../sweep.js";

export const sweepTools = [
  defineTool({
    name: "sweep_stale_issues",
    description:
      "Find, and with apply=true resolve, the open issues (neither resolved nor muted) whose last event is older than older_than_days. Use it to keep the open list meaning 'still happening': an issue that fired once and stopped otherwise stays open forever. It uses a plain resolve, which Bugsink reopens on the next event whatever its release, so a stale issue that comes back is open again. Call it first without apply to read the count, the types and a sample; then with apply=true, repeating while `remaining` is above zero.",
    inputSchema: {
      project_id: z.number().int().describe("Project ID — call list_projects if you only have the name"),
      older_than_days: z
        .number()
        .int()
        .min(14)
        .max(365)
        .optional()
        .describe("Stale when the last event is older than this many days (default 30, minimum 14)"),
      apply: z.boolean().optional().describe("false (default) only reports; true resolves up to `limit` of them"),
      limit: z.number().int().min(1).max(500).optional().describe("Most issues resolved in this call (default 200)"),
      max_pages: z.number().int().min(1).max(50).optional().describe("Cap on pages fetched (default 20)"),
    },
    annotations: { idempotentHint: true, destructiveHint: false },
    handler: async ({ project_id, older_than_days, apply, limit, max_pages }, { client }) =>
      sweepStale(
        (cursor) =>
          client.listIssues({
            project: project_id,
            sort: "last_seen",
            order: "asc",
            ...(cursor ? { cursor } : {}),
          }),
        (issueId) => client.issueAction(issueId, "resolve"),
        {
          olderThanDays: older_than_days ?? 30,
          apply: apply ?? false,
          limit: limit ?? 200,
          maxPages: max_pages ?? 20,
        },
      ),
  }),
];
