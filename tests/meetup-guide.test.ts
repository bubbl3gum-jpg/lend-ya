import { test } from "node:test";
import assert from "node:assert/strict";
import { checkedDetails } from "../lib/meetup/counter";
import { appointmentFor, countdownParts } from "../lib/meetup/appointment";
import { compassHeading, directionToStation, mapLinks } from "../lib/meetup/guidance";

test("both sessions count the booked stage and only a mutually agreed replacement", () => {
  const startAt = new Date("2035-02-18T00:00:00Z");
  const endAt = new Date("2035-02-18T04:00:00Z");
  const plan = { version: 2, accepted: true, declined: false, at: "2035-02-18T10:00:00.000Z" };
  for (const status of ["CONFIRMED", "HANDOFF_PENDING"])
    assert.deepEqual(appointmentFor({ status, startAt, endAt }, plan), {
      stage: "PICKUP",
      at: startAt.toISOString(),
    });
  for (const status of ["IN_USE", "RETURN_PENDING"]) {
    const booking = { status, startAt, endAt };
    for (const unconfirmed of [
      null,
      { ...plan, accepted: false },
      { ...plan, declined: true },
      { ...plan, missed: true },
    ])
      assert.deepEqual(appointmentFor(booking, unconfirmed), { stage: "RETURN", at: endAt.toISOString() });
    assert.deepEqual(appointmentFor(booking, plan), { stage: "RETURN", at: plan.at });
  }
  for (const status of ["PENDING", "CANCELLED", "COMPLETED", "DISPUTED", "RETURNED"])
    assert.equal(appointmentFor({ status, startAt, endAt }, plan), null);
});

test("countdown never rounds down early, and uses a neutral due minute even after sleeping", () => {
  const parts = (delta: number, compact = false) => countdownParts(delta, 0, compact);
  assert.deepEqual(parts(1), { phase: "until", days: 0, time: "00:00:01", next: 1 });
  assert.deepEqual(parts(86400000 + 61000), { phase: "until", days: 1, time: "00:01:01", next: 1000 });
  assert.equal(parts(60001, true).time, "00:02");
  assert.equal(parts(0).phase, "now");
  assert.equal(parts(-59999).next, 1);
  assert.equal(parts(-60000).phase, "since");
  assert.equal(parts(-3600001).next, 999);
  assert.equal(parts(-3600001, true).next, 59999);
});

test("directions are advisory and use only accurate fresh horizontal samples", () => {
  const origin = { latitude: 25, longitude: 121 };
  const to = (latitude: number, longitude: number, age = 0, accuracy = 10) =>
    directionToStation(
      { latitude, longitude },
      { coords: { ...origin, accuracy }, timestamp: 100000 - age },
      100000,
    );
  const north = to(25.001, 121),
    east = to(25, 121.001);
  assert.ok(north.kind === "direction" && north.angle === 0 && north.metres === 110);
  assert.ok(east.kind === "direction" && Math.abs(east.angle - 90) < 0.001);
  assert.equal(to(25, 121).kind, "near");
  assert.equal(to(25.0005, 121, 0, 40).kind, "near");
  for (const bad of [to(26, 121, 30001), to(26, 121, -5001), to(26, 121, 0, 51), to(26, 121, 0, NaN)])
    assert.equal(bad.kind, "weak");
  const { google, apple } = mapLinks(origin);
  assert.equal(new URL(google).searchParams.get("destination"), "25,121");
  assert.equal(new URL(apple).searchParams.get("daddr"), "25,121");
  assert.doesNotMatch(google + apple, /origin|saddr|booking|userId/);
});

test("private review sources, paid areas, arbitrary images and impossible coordinates never become directions", () => {
  const station = { latitude: 25, longitude: 121 };
  const data = {
    name: "Fixture",
    nameZh: "測試",
    floor: "Fixture floor",
    exits: "Fixture gate",
    walk: "From street",
    walkZh: "步行",
    train: "From platform",
    trainZh: "搭車",
    area: "UNPAID",
    pin: null,
    photo: null,
  };
  assert.deepEqual(checkedDetails(data, null, 200), data);
  const pin = { latitude: 25.0001, longitude: 121 };
  assert.deepEqual(checkedDetails({ ...data, pin }, station, 200)?.pin, pin);
  for (const invalid of [
    { area: "PAID" },
    { exits: "" },
    { pin: { ...pin, latitude: 26 } },
    { pin: { latitude: 25 } },
    { reason: "private" },
    { photo: "https://example.org/tracker.webp" },
    { photo: "../private" },
    { walk: "<script>" },
  ])
    assert.equal(checkedDetails({ ...data, ...invalid }, station, 200), null);
  assert.equal(checkedDetails({ ...data, pin }, null, 200), null);
});

test("valid absolute compass only, iOS accuracy and screen rotation", () => {
  const relative = { absolute: false, alpha: 270 };
  assert.equal(compassHeading(relative, 0), null);
  assert.equal(compassHeading({ ...relative, absolute: true }, 0), 90);
  assert.equal(compassHeading({ ...relative, absolute: true, alpha: null }, 0), null);
  assert.equal(compassHeading({ ...relative, webkitCompassHeading: 350 }, 90), 80);
  assert.equal(compassHeading({ ...relative, webkitCompassHeading: 90, webkitCompassAccuracy: -1 }, 0), null);
});
