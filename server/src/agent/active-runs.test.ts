import test from "node:test";
import assert from "node:assert/strict";
import { abortConversationRun, activeRunTotal, beginRun, endRun, isConversationRunning, isRunActive, registerConversationRunAbort } from "./active-runs.js";

test("a project counts as busy only while a run is in flight", () => {
  assert.equal(isRunActive("p1"), false);
  beginRun("p1");
  assert.equal(isRunActive("p1"), true);
  endRun("p1");
  assert.equal(isRunActive("p1"), false);
});

test("two runs on one project keep it busy until the last one ends", () => {
  beginRun("p2");
  beginRun("p2");
  endRun("p2");
  assert.equal(isRunActive("p2"), true);
  endRun("p2");
  assert.equal(isRunActive("p2"), false);
});

test("ending a run that never started does not mark the project busy", () => {
  endRun("p3");
  assert.equal(isRunActive("p3"), false);
});

test("the process-wide counter follows every started and finished run", () => {
  const before = activeRunTotal();
  beginRun("p6");
  beginRun("p7", "c4");
  assert.equal(activeRunTotal(), before + 2);
  endRun("p6");
  assert.equal(activeRunTotal(), before + 1);
  endRun("p7", "c4");
  assert.equal(activeRunTotal(), before);
});

test("a chat is busy only while its own run is in flight", () => {
  beginRun("p4", "c1");
  assert.equal(isConversationRunning("c1"), true);
  assert.equal(isConversationRunning("c2"), false);
  endRun("p4", "c1");
  assert.equal(isConversationRunning("c1"), false);
});

test("two runs on one chat keep it busy until the last one ends", () => {
  beginRun("p5", "c3");
  beginRun("p5", "c3");
  endRun("p5", "c3");
  assert.equal(isConversationRunning("c3"), true);
  endRun("p5", "c3");
  assert.equal(isConversationRunning("c3"), false);
});

test("a queued run is busy and can be stopped without a socket", () => {
  let stopped = 0;
  const unregister = registerConversationRunAbort("c5", () => { stopped++; });
  assert.equal(isConversationRunning("c5"), true);
  assert.equal(abortConversationRun("c5"), true);
  assert.equal(stopped, 1);
  unregister();
  assert.equal(isConversationRunning("c5"), false);
  assert.equal(abortConversationRun("c5"), false);
});
