import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BugsinkApiError } from "../src/api.js";
import { findStaleOpen, sweepStale } from "../src/sweep.js";
import type { Issue, Paginated } from "../src/types.js";

const NOW = new Date("2026-11-30T12:00:00Z");
const NEXT = "https://b.test/api/canonical/0/issues/?cursor=next";

function issue(over: Partial<Issue> = {}): Issue {
  return {
    id: "uuid",
    friendly_id: "P-1",
    project: 1,
    digest_order: 1,
    first_seen: "2026-08-01T00:00:00Z",
    last_seen: "2026-09-01T00:00:00Z",
    digested_event_count: 1,
    stored_event_count: 1,
    calculated_type: "TypeError",
    calculated_value: "boom",
    transaction: "",
    is_resolved: false,
    is_resolved_by_next_release: false,
    is_muted: false,
    ...over,
  };
}

function page(results: Issue[], next: string | null = null): Paginated<Issue> {
  return { next, previous: null, results };
}

const OPTIONS = { olderThanDays: 30, apply: false, limit: 200, maxPages: 20, now: NOW };

describe("findStaleOpen", () => {
  it("keeps only open issues last seen before the cutoff", async () => {
    // The API ignores state filters, so resolved and muted rows arrive mixed in.
    const result = await findStaleOpen(
      async () =>
        page([
          issue({ id: "a", friendly_id: "P-1" }),
          issue({ id: "b", friendly_id: "P-2", is_resolved: true }),
          issue({ id: "c", friendly_id: "P-3", is_muted: true }),
          issue({ id: "d", friendly_id: "P-4", last_seen: "2026-11-29T00:00:00Z" }),
        ]),
      OPTIONS,
    );
    assert.deepEqual(
      result.stale.map((i) => i.friendly_id),
      ["P-1"],
    );
    assert.equal(result.complete, true);
  });

  it("stops paging at the first issue seen after the cutoff, because the fetch is oldest-first", async () => {
    let calls = 0;
    const result = await findStaleOpen(async () => {
      calls += 1;
      return page([issue({ friendly_id: `P-${calls}`, last_seen: calls === 1 ? "2026-09-01T00:00:00Z" : "2026-11-29T00:00:00Z" })], NEXT);
    }, OPTIONS);
    assert.equal(calls, 2);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.stale.map((i) => i.friendly_id),
      ["P-1"],
    );
  });

  it("says the scan is partial when the page cap stops it before the cutoff", async () => {
    const result = await findStaleOpen(async () => page([issue()], NEXT), { ...OPTIONS, maxPages: 2 });
    assert.equal(result.complete, false);
    assert.equal(result.pages, 2);
  });
});

describe("sweepStale", () => {
  it("changes nothing unless apply is true", async () => {
    const resolved: string[] = [];
    const result = await sweepStale(
      async () => page([issue({ id: "a" }), issue({ id: "b" })]),
      async (id) => resolved.push(id),
      OPTIONS,
    );
    assert.deepEqual(resolved, []);
    assert.equal(result.matched, 2);
    assert.equal(result.resolved, 0);
    assert.equal(result.remaining, 2);
  });

  it("resolves up to the limit and reports what is left", async () => {
    const resolved: string[] = [];
    const result = await sweepStale(
      async () => page([issue({ id: "a" }), issue({ id: "b" }), issue({ id: "c" })]),
      async (id) => resolved.push(id),
      { ...OPTIONS, apply: true, limit: 2 },
    );
    assert.deepEqual(resolved, ["a", "b"]);
    assert.equal(result.resolved, 2);
    assert.equal(result.remaining, 1);
  });

  it("counts an 'already resolved' refusal as declined, not as a failure", async () => {
    const result = await sweepStale(
      async () => page([issue({ id: "a", friendly_id: "P-1" }), issue({ id: "b", friendly_id: "P-2" })]),
      async (id) => {
        if (id === "a") throw new BugsinkApiError(400, '{"detail":"Issue is already resolved."}');
        if (id === "b") throw new BugsinkApiError(503, "unavailable");
      },
      { ...OPTIONS, apply: true },
    );
    assert.equal(result.declined, 1);
    assert.deepEqual(
      result.failed.map((f) => f.id),
      ["P-2"],
    );
    assert.equal(result.resolved, 0);
  });

  it("groups the matched issues by type", async () => {
    const result = await sweepStale(
      async () =>
        page([
          issue({ calculated_type: "ChunkLoadError" }),
          issue({ calculated_type: "ChunkLoadError" }),
          issue({ calculated_type: "Log Message" }),
        ]),
      async () => undefined,
      OPTIONS,
    );
    assert.deepEqual(result.by_type, { ChunkLoadError: 2, "Log Message": 1 });
  });
});
