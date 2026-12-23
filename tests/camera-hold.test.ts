import assert from "node:assert/strict";
import test from "node:test";
import { CameraHold, maxDetectorMs } from "../lib/identity/camera-hold";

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

test("slow detection with timing jitter still requires three aligned frames across a full second", () => {
  const hold = new CameraHold();
  assert.equal(hold.observe(0, 760, 1, true, 8), 0);
  assert.equal(hold.due(790), false);
  assert.equal(hold.observe(790, 1660, 9, true, 17), 0.5);
  assert.equal(hold.due(1700), true);
  assert.equal(hold.observe(1700, 2410, 18, true, 25), 1);
  hold.reset();
  // A single fast result between slower ones should not shorten the window.
  hold.observe(0, 710, 1, true, 8);
  hold.observe(720, 1020, 9, true, 12);
  assert.ok(hold.due(1030));
  assert.equal(hold.observe(1030, 1850, 13, true, 21), 1);
  hold.reset();
  assert.equal(hold.observe(0, 1050, 1, true, 11), 0);
  assert.equal(hold.due(1080), false);
  assert.ok(hold.observe(1080, 2050, 12, true, 20) < 1);
  assert.equal(hold.due(2070), true);
});

test("slow detection cannot finish on a frozen camera, lost alignment, stale result or resumed tab", () => {
  for (const reason of ["frozen", "unaligned", "late", "pause", "gap"]) {
    const hold = new CameraHold();
    hold.observe(0, 740, 1, true, 8);
    hold.observe(750, 1500, 9, true, 16);
    assert.ok(hold.due(1510));
    if (reason === "pause") hold.reset();
    const sampled = reason === "gap" ? 2400 : 1510;
    const delay = reason === "late" ? maxDetectorMs + 1 : 750;
    assert.equal(hold.observe(sampled, sampled + delay, 17, reason !== "unaligned",
      reason === "frozen" ? 17 : 24), 0, reason);
    assert.equal(hold.due(sampled + 760), false);
  }
});

test("low frame rate duplicates are skipped only briefly and never count as fresh frames", () => {
  const hold = new CameraHold();
  hold.observe(0, 30, 1, true);
  assert.ok(hold.waitingForFrame(250, 1));
  assert.equal(hold.waitingForFrame(500, 2), false);
  assert.equal(hold.observe(500, 530, 2, true), 0.5);
  assert.ok(hold.waitingForFrame(750, 2));
  assert.equal(hold.observe(1000, 1030, 3, true), 1);
  assert.equal(hold.waitingForFrame(1700, 3), false);
  assert.equal(hold.observe(1700, 1730, 3, true), 0);
});
