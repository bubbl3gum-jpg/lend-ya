import assert from "node:assert/strict";
import { test } from "node:test";
import { browseOrder, discoveryPage, priorityOwners } from "../lib/marketplace/discovery-order";

test("only owners with an eligible score of at least 90 get priority", () => {
  const owners = priorityOwners(new Map([
    [1, { score: 89 }],
    [2, { score: 90 }],
    [3, { score: 100 }],
  ]));
  assert.deepEqual([...owners], [2, 3]);
  assert.equal(priorityOwners(new Map()).size, 0);
});

test("default Browse preserves recency in both groups, filters and search order", () => {
  const matches = [6, 5, 4, 2, 1].map((id) => ({ id }));
  const priority = [1, 3, 4]; // Listing 3 was already excluded by the filters.
  assert.deepEqual(browseOrder(matches, priority, " ").map(({ id }) => id), [4, 1, 6, 5, 2]);
  assert.equal(browseOrder(matches, priority, "lens"), matches);
  assert.equal(browseOrder(matches, [], ""), matches);
  assert.deepEqual(matches.map(({ id }) => id), [6, 5, 4, 2, 1]);
});

test("discovery includes older qualifying listings before limiting the result to four", async () => {
  const rows = [7, 6, 5, 4, 3, 2, 1].map((id) => ({ id, ownerId: id < 3 ? 20 : 10 }));
  const limits: number[] = [];
  const result = await discoveryPage(new Set([20]), async (filter, take) => {
    limits.push(take);
    return rows.filter(({ ownerId }) => !filter || ("in" in filter
      ? filter.in.includes(ownerId)
      : !filter.notIn.includes(ownerId))).slice(0, take);
  });
  assert.deepEqual(result.listings.map(({ id }) => id), [2, 1, 7, 6]);
  assert.equal(result.featured, true);
  assert.deepEqual(limits, [4, 2]);
});

test("discovery still uses one query without a boost or with a full priority page", async () => {
  for (const featured of [false, true]) {
    let calls = 0;
    const result = await discoveryPage(new Set(featured ? [23] : []), async (filter, take) => {
      calls++;
      assert.deepEqual(filter, featured ? { in: [23] } : undefined);
      assert.equal(take, 4);
      return [4, 3, 2, 1];
    });
    assert.equal(calls, 1);
    assert.deepEqual(result, { listings: [4, 3, 2, 1], featured });
  }
});
