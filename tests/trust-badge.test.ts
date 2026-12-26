import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TrustBadge } from "../components/trust-badge";
import { trustTier } from "../lib/trust/badge";
import { scoreHistory } from "../lib/trust/policy";

function render(score: number | null | undefined, zh = false) {
  return renderToStaticMarkup(
    createElement(TrustBadge, { tier: trustTier(score), zh }),
  );
}

test("missing, malformed and below-threshold scores leave no badge or placeholder", () => {
  for (const score of [
    undefined,
    null,
    NaN,
    Infinity,
    -1,
    0,
    80,
    89,
    99.5,
    101,
  ]) {
    assert.equal(render(score), "");
  }
});

test("90 through 99 earn Trusted, 100 replaces it with one Trust Champion badge", () => {
  for (let score = 90; score < 100; score++) {
    assert.equal(trustTier(score), "trusted");
    assert.match(render(score), />Trusted<\/span>/);
  }
  assert.equal(trustTier(100), "champion");
  assert.match(render(100), />Trust Champion<\/span>/);
  assert.doesNotMatch(render(100), /Trusted/);
  assert.match(render(90, true), /值得信賴/);
  assert.match(render(100, true), /信任之星/);
});

test("ledger events promote and demote the current badge without saved awards", () => {
  const events = [2, 2, -10, -7];
  const tiers = events.map((_, index) =>
    trustTier(scoreHistory(97, events.slice(0, index + 1)).score),
  );
  assert.deepEqual(tiers, ["trusted", "champion", "trusted", null]);
});

test("missed pickups affect badges and retain a separate breakdown from disputes", () => {
  const history = scoreHistory(94, [
    { stage: "PICKUP", points: -2 },
    { stage: "PICKUP", points: -3 },
    { stage: "DISPUTE", points: -2 },
  ]);
  assert.equal(history.score, 87);
  assert.equal(history.autoPickupMisses, 2);
  assert.equal(history.autoPickupPoints, 5);
  assert.equal(history.disputePoints, 2);
  assert.equal(render(history.score), "");
});
