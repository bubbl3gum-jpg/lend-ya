import assert from "node:assert/strict";
import test from "node:test";
import { CameraHold } from "../lib/identity/camera-hold";

test("only a full second of fresh, aligned camera samples allows a shot", () => {
  const hold = new CameraHold();
  for (const time of [0, 250, 500, 750, 999]) {
    assert.equal(hold.due(time), false);
    assert.equal(hold.observe(time, time + 10, time, true), time / 1000);
  }
  assert.equal(hold.due(1000), true);
  assert.equal(hold.observe(1000, 1010, 1000, true), 1);
});

test("lost alignment, bad last frame, frozen video, slow worker or a pause cancels the hold", () => {
  for (const interruption of ["missing", "frozen", "late", "gap", "pause"]) {
    const hold = new CameraHold();
    for (const time of [0, 250, 500, 750]) hold.observe(time, time + 10, time, true);
    if (interruption === "pause") hold.reset();
    const time = interruption === "gap" ? 1500 : 1000;
    if (interruption === "gap") assert.equal(hold.due(time), false);
    assert.equal(hold.observe(time, time + (interruption === "late" ? 700 : 10),
      interruption === "frozen" ? 750 : time, interruption !== "missing"), 0, interruption);
    assert.equal(hold.due(time + 250), false);
    assert.ok(hold.observe(time + 250, time + 260, time + 250, true) < 1);
  }
});
