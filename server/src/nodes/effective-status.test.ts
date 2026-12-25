import test from "node:test";
import assert from "node:assert/strict";
import { effectiveNodeStatus } from "./effective-status.js";

const NOW = Date.parse("2026-12-25T23:30:00.000Z");

test("online-узел без свежего heartbeat для админки offline", () => {
  assert.equal(effectiveNodeStatus({ status: "online", lastSeenAt: "2026-12-25T23:29:00.000Z" }, NOW), "online");
  assert.equal(effectiveNodeStatus({ status: "online", lastSeenAt: "2026-12-18T10:35:50.000Z" }, NOW), "offline");
});

test("явные статусы оператора не переопределяются свежестью", () => {
  const stale = "2026-12-18T10:35:50.000Z";
  assert.equal(effectiveNodeStatus({ status: "draining", lastSeenAt: stale }, NOW), "draining");
  assert.equal(effectiveNodeStatus({ status: "offline", lastSeenAt: stale }, NOW), "offline");
});
