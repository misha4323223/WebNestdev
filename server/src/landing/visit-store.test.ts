import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "landing-visits-"));

const { recordLandingVisit, landingVisitStats } = await import("./visit-store.js");

test("первый заход создаёт запись, повторный только обновляет время", async () => {
  const first = await recordLandingVisit({
    visitorId: "visitor-store-0001",
    ip: "203.0.113.10",
    path: "/",
    referrer: "https://ya.ru/search",
    locale: "ru",
    userAgent: "Test Browser",
    now: new Date("2026-12-29T09:00:00.000Z"),
  });
  assert.equal(first.created, true);
  assert.equal(first.visit.firstSeenAt, "2026-12-29T09:00:00.000Z");
  assert.equal(first.visit.day, "2026-12-29");

  const repeat = await recordLandingVisit({
    visitorId: "visitor-store-0001",
    ip: "203.0.113.99",
    path: "/",
    now: new Date("2026-12-29T11:30:00.000Z"),
  });
  assert.equal(repeat.created, false);
  assert.equal(repeat.visit.firstSeenAt, "2026-12-29T09:00:00.000Z");
  assert.equal(repeat.visit.lastSeenAt, "2026-12-29T11:30:00.000Z");
  assert.equal(repeat.visit.ip, "203.0.113.10");
});

test("счётчики считают уникальных посетителей, сегодняшних и разбивку по дням", async () => {
  await recordLandingVisit({
    visitorId: "visitor-store-0002",
    ip: "203.0.113.11",
    referrer: "",
    now: new Date("2026-12-28T20:00:00.000Z"),
  });
  await recordLandingVisit({
    visitorId: "visitor-store-0003",
    ip: "203.0.113.12",
    referrer: "",
    now: new Date("2026-12-29T12:00:00.000Z"),
  });

  const stats = await landingVisitStats({
    days: 3,
    limit: 2,
    now: new Date("2026-12-29T13:00:00.000Z"),
  });
  assert.equal(stats.total, 3);
  assert.equal(stats.today, 2);
  assert.equal(stats.days, 3);
  assert.deepEqual(stats.byDay, [
    { date: "2026-12-27", count: 0 },
    { date: "2026-12-28", count: 1 },
    { date: "2026-12-29", count: 2 },
  ]);
  assert.equal(stats.recent.length, 2);
  assert.equal(stats.recent[0]!.visitorId, "visitor-store-0003");
  assert.equal(stats.recent[1]!.visitorId, "visitor-store-0001");
});
