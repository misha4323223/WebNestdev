import { describe, expect, it } from "vitest";
import { appendDelta, type PendingDelta } from "./delta-buffer";

describe("appendDelta", () => {
  it("склеивает соседние куски одного ответа в один", () => {
    const queue = appendDelta(appendDelta([], { kind: "message", delta: "При" }), { kind: "message", delta: "вет" });
    expect(queue).toEqual([{ kind: "message", delta: "Привет" }]);
  });

  it("не склеивает куски разных видов и сохраняет порядок", () => {
    const queue: PendingDelta[] = [];
    const first = appendDelta(queue, { kind: "message", delta: "Смотрю" });
    const next = appendDelta(first, { kind: "reasoning", delta: "думаю", blockId: "b1", step: 1 });
    const result = appendDelta(next, { kind: "message", delta: "файлы" });
    expect(result.map(item => item.kind)).toEqual(["message", "reasoning", "message"]);
    expect(result[0]).toEqual({ kind: "message", delta: "Смотрю" });
    expect(result[2]).toEqual({ kind: "message", delta: "файлы" });
  });

  it("склеивает размышление одного блока и берёт свежие подписи", () => {
    const first = appendDelta([], { kind: "reasoning", delta: "а", blockId: "b1", step: 2, label: "чтение", runId: "r1" });
    const second = appendDelta(first, { kind: "reasoning", delta: "б", blockId: "b1", step: 2, label: "правка" });
    expect(second).toHaveLength(1);
    expect(second[0]).toEqual({ kind: "reasoning", delta: "аб", blockId: "b1", step: 2, label: "правка", runId: "r1" });
  });

  it("не склеивает размышления разных блоков и разных шагов", () => {
    const first = appendDelta([], { kind: "reasoning", delta: "а", blockId: "b1", step: 1 });
    const otherBlock = appendDelta(first, { kind: "reasoning", delta: "б", blockId: "b2", step: 1 });
    const otherStep = appendDelta(otherBlock, { kind: "reasoning", delta: "в", blockId: "b2", step: 2 });
    expect(otherStep.map(item => item.kind === "reasoning" ? item.delta : "")).toEqual(["а", "б", "в"]);
  });

  it("не меняет переданную очередь", () => {
    const queue: PendingDelta[] = [{ kind: "message", delta: "а" }];
    const next = appendDelta(queue, { kind: "message", delta: "б" });
    expect(queue).toEqual([{ kind: "message", delta: "а" }]);
    expect(next).toEqual([{ kind: "message", delta: "аб" }]);
  });
});
