import { test } from "node:test";
import assert from "node:assert/strict";
import { stationCoordinates, locationSettings, evaluateLocation } from "../lib/meetup/location";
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
      200,
    );
  const north = to(25.003, 121),
    east = to(25, 121.003);
  assert.ok(north.kind === "direction" && north.angle === 0 && north.metres === 330);
  assert.ok(east.kind === "direction" && Math.abs(east.angle - 90) < 0.001);
  assert.equal(to(25, 121).kind, "near");
  assert.equal(to(25.0005, 121, 0, 40).kind, "near");
  assert.equal(to(25.00045, 121, 0, 5).kind, "near", "50 m away is already inside the station area");
  assert.equal(to(25.001, 121).kind, "near");
  assert.equal(to(25.002, 121, 0, 30).kind, "near", "uncertainty overlaps the station area");
  assert.equal(to(25.002, 121, 0, 5).kind, "direction");
  assert.equal(to(25.01, 121, 29999, 50).kind, "direction");
  assert.deepEqual(to(25.01, 121, 30000), { kind: "weak", reason: "stale" });
  assert.deepEqual(to(25.01, 121, 0, 79.5), { kind: "weak", reason: "accuracy", metres: 80 });
  assert.deepEqual(to(25.01, 121, 0, NaN), { kind: "weak", reason: "unavailable" });
  for (const bad of [to(26, 121, 30001), to(26, 121, -5001), to(26, 121, 0, 51), to(26, 121, 0, NaN)])
    assert.equal(bad.kind, "weak");
  const { google, apple } = mapLinks(origin);
  assert.equal(new URL(google).searchParams.get("destination"), "25,121");
  assert.equal(new URL(apple).searchParams.get("daddr"), "25,121");
  assert.doesNotMatch(google + apple, /origin|saddr|booking|userId/);
});

test("switch from outdoor guidance to signs across the station catalogue without implying check-in", () => {
  const now = 1_000_000;
  let tested = 0;
  for (const { id, latitude, longitude } of stationCoordinates) {
    if (latitude == null || longitude == null) continue;
    const { radiusMeters } = locationSettings(id);
    const pin = { latitude, longitude };
    const reading = (southMetres: number, accuracy = 10) => ({
      coords: { latitude: latitude - southMetres / 111195, longitude, accuracy },
      timestamp: now,
    });
    const guide = (sample: ReturnType<typeof reading>) => directionToStation(pin, sample, now, radiusMeters);
    assert.equal(guide(reading(50)).kind, "near", id);
    assert.equal(guide(reading(50, 85)).kind, "weak", id);
    const edge = reading(radiusMeters + 5);
    assert.equal(guide(edge).kind, "near", id);
    assert.equal(evaluateLocation(id, { ...edge.coords, timestamp: now }, now).outcome, "OUTSIDE", id);
    const far = guide(reading(radiusMeters + 100));
    assert.ok(far.kind === "direction" && far.angle === 0, id);
    tested++;
  }
  assert.equal(tested, 109);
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
