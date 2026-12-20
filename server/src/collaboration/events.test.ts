import test from "node:test";
import assert from "node:assert/strict";
import {
  projectEventSubscriberCount,
  publishProjectEvent,
  resetProjectEventsForTests,
  subscribeProjectEvents,
} from "./events.js";

test("события проекта доходят только до подписчиков этого проекта", () => {
  resetProjectEventsForTests();
  const seenA: string[] = [];
  const seenB: string[] = [];
  const unsubscribeA = subscribeProjectEvents("p1", event => seenA.push(event.type));
  subscribeProjectEvents("p2", event => seenB.push(event.type));

  publishProjectEvent("p1", { type: "conversation.changed", conversationId: "c1" });
  assert.deepEqual(seenA, ["conversation.changed"]);
  assert.deepEqual(seenB, []);
  assert.equal(projectEventSubscriberCount("p1"), 1);

  unsubscribeA();
  publishProjectEvent("p1", { type: "conversation.changed", conversationId: "c1" });
  assert.deepEqual(seenA, ["conversation.changed"]);
  assert.equal(projectEventSubscriberCount("p1"), 0);
  resetProjectEventsForTests();
});

test("ошибка одного подписчика не мешает остальным", () => {
  resetProjectEventsForTests();
  const seen: string[] = [];
  subscribeProjectEvents("p1", () => { throw new Error("сломанный сокет"); });
  const unsubscribe = subscribeProjectEvents("p1", event => seen.push(event.type));

  publishProjectEvent("p1", { type: "collaboration.changed" });
  assert.deepEqual(seen, ["collaboration.changed"]);
  unsubscribe();
  resetProjectEventsForTests();
});
