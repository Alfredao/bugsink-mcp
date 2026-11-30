import { BugsinkApiError } from "./api.js";
import { cursorFrom, matchesState, toRow, type SurveyRow } from "./survey.js";
import type { Issue, Paginated } from "./types.js";

export interface SweepOptions {
  /** An open issue whose last event is older than this is stale. */
  olderThanDays: number;
  /** false = report only. Nothing changes unless the caller says so. */
  apply: boolean;
  /** Most issues resolved in one call, so a single call stays short. */
  limit: number;
  /** Hard stop on paging. */
  maxPages: number;
  /** Injected so the caller decides "now"; tests do not depend on the clock. */
  now?: Date;
}

export interface SweepResult {
  older_than_days: number;
  cutoff: string;
  applied: boolean;
  scanned: number;
  pages: number;
  /** false when the page cap stopped the scan before the cutoff: there may be more. */
  complete: boolean;
  /** Open (neither resolved nor muted) issues last seen before the cutoff. */
  matched: number;
  by_type: Record<string, number>;
  /** Up to 20 of the matched issues, most events first. */
  sample: SurveyRow[];
  resolved: number;
  /** The server answered "already resolved": the goal was already true. */
  declined: number;
  failed: { id: string; error: string }[];
  /** Matched but not processed in this call (over `limit`, or report-only). */
  remaining: number;
}

const SAMPLE = 20;
const TOP_TYPES = 12;
const MAX_FAILURES_LISTED = 20;

/**
 * Collect the open issues that stopped firing before the cutoff.
 *
 * The fetch is ordered by `last_seen` ascending, so the scan stops at the first
 * issue seen after the cutoff: every later one is newer. The API ignores state
 * filters (see `surveyIssues`), so the state is checked here, row by row.
 */
export async function findStaleOpen(
  fetchPage: (cursor?: string) => Promise<Paginated<Issue>>,
  { olderThanDays, maxPages, now = new Date() }: Pick<SweepOptions, "olderThanDays" | "maxPages" | "now">,
): Promise<{ cutoff: Date; stale: Issue[]; scanned: number; pages: number; complete: boolean }> {
  const cutoff = new Date(now.getTime() - olderThanDays * 86_400_000);
  const stale: Issue[] = [];
  let cursor: string | undefined;
  let scanned = 0;
  let pages = 0;
  let reachedCutoff = false;

  while (pages < maxPages) {
    const page = await fetchPage(cursor);
    pages += 1;
    scanned += page.results.length;

    for (const issue of page.results) {
      if (new Date(issue.last_seen) >= cutoff) {
        reachedCutoff = true;
        break;
      }
      if (matchesState(issue, "unresolved")) stale.push(issue);
    }

    cursor = cursorFrom(page.next);
    if (reachedCutoff || !cursor) break;
  }

  return { cutoff, stale, scanned, pages, complete: reachedCutoff || cursor === undefined };
}

/**
 * Resolve the open issues nobody has seen in `olderThanDays`.
 *
 * A plain resolve, never "next release" or "latest release": Bugsink marks a
 * plain resolve as unconditional, and `issue_is_regression` reopens such an
 * issue on its next event whatever release that event carries — including the
 * empty release of an SDK that sets none. The release-bound resolves do not:
 * an event with no release never reopens them. So a stale issue that comes
 * back shows up again as open, and the sweep cannot hide a live one.
 *
 * Sequential on purpose: one request at a time against a shared host.
 */
export async function sweepStale(
  fetchPage: (cursor?: string) => Promise<Paginated<Issue>>,
  resolve: (issueId: string) => Promise<unknown>,
  options: SweepOptions,
): Promise<SweepResult> {
  const { cutoff, stale, scanned, pages, complete } = await findStaleOpen(fetchPage, options);

  const byType: Record<string, number> = {};
  for (const issue of stale) byType[issue.calculated_type] = (byType[issue.calculated_type] ?? 0) + 1;
  const topTypes = Object.fromEntries(
    Object.entries(byType)
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_TYPES),
  );

  const sample = [...stale]
    .sort((a, b) => b.stored_event_count - a.stored_event_count)
    .slice(0, SAMPLE)
    .map(toRow);

  let resolved = 0;
  let declined = 0;
  const failed: { id: string; error: string }[] = [];
  const batch = options.apply ? stale.slice(0, options.limit) : [];

  for (const issue of batch) {
    try {
      await resolve(issue.id);
      resolved += 1;
    } catch (error) {
      if (error instanceof BugsinkApiError && error.isStateRefusal) {
        declined += 1;
        continue;
      }
      if (failed.length < MAX_FAILURES_LISTED) {
        failed.push({ id: issue.friendly_id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  return {
    older_than_days: options.olderThanDays,
    cutoff: cutoff.toISOString(),
    applied: options.apply,
    scanned,
    pages,
    complete,
    matched: stale.length,
    by_type: topTypes,
    sample,
    resolved,
    declined,
    failed,
    remaining: stale.length - batch.length,
  };
}
