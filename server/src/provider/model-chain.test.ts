import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MODEL_CHAIN_MAX,
  ModelChainProvider,
  createModelChainProvider,
  parseModelChain,
  type ModelChainEntry,
} from "./model-chain.js";
import { ProviderHttpError } from "./provider-errors.js";
import type { Provider, ProviderChunk } from "./provider-types.js";

function entry(id: string): ModelChainEntry {
  return {
    id,
    name: id,
    config: { provider: "test", baseUrl: "https://gateway.example/v1", model: id },
    builtin: false,
    enabled: true,
    plans: ["pro", "team"],
  };
}

function providerThat(run: (id: string) => Promise<ProviderChunk[]>): Provider {
  return {
    async *stream(_messages, model) {
      for (const chunk of await run(model)) yield chunk;
    },
  };
}

test("пустое значение — цепочки нет, ошибки нет", () => {
  assert.deepEqual(parseModelChain(undefined), { ids: [], problem: null });
  assert.deepEqual(parseModelChain("   "), { ids: [], problem: null });
});

test("порядок моделей сохраняется, повторы схлопываются", () => {
  assert.deepEqual(parseModelChain('["max","mini","max"]'), { ids: ["max", "mini"], problem: null });
});

test("битый JSON не роняет запуск: пустая цепочка и причина для админки", () => {
  const parsed = parseModelChain("[max,mini]");
  assert.deepEqual(parsed.ids, []);
  assert.match(parsed.problem ?? "", /JSON-массив/);
});

test("не массив, не строки и больше восьми моделей отклоняются", () => {
  assert.deepEqual(parseModelChain('{"ids":["max"]}').ids, []);
  assert.equal(parseModelChain('["max",5]').problem !== null, true);
  const many = JSON.stringify(Array.from({ length: MODEL_CHAIN_MAX + 1 }, (_, index) => "m" + index));
  assert.deepEqual(parseModelChain(many).ids, []);
  assert.match(parseModelChain(many).problem ?? "", /не больше 8/);
});

test("отказ первой модели переключает на следующую до первого байта", async () => {
  const calls: string[] = [];
  const chain = new ModelChainProvider([entry("one"), entry("two")], {
    create: () => providerThat(async id => {
      calls.push(id);
      if (id === "one") throw new ProviderHttpError(503, "gateway down");
      return [{ type: "text", text: "ok" }, { type: "done" }];
    }),
    log: () => {},
  });

  const chunks: ProviderChunk[] = [];
  for await (const chunk of chain.stream([], "one")) chunks.push(chunk);
  assert.deepEqual(calls, ["one", "two"]);
  assert.deepEqual(chunks, [{ type: "text", text: "ok" }, { type: "done" }]);
});

test("после первого байта модель не меняется: ответ уже показан", async () => {
  const calls: string[] = [];
  const failing: Provider = {
    async *stream() {
      yield { type: "text", text: "partial" } satisfies ProviderChunk;
      throw new ProviderHttpError(503, "gateway down");
    },
  };
  const second: Provider = { async *stream() { yield { type: "done" } satisfies ProviderChunk; } };
  const chain = new ModelChainProvider([entry("one"), entry("two")], {
    create: item => {
      calls.push(item.id);
      return item.id === "one" ? failing : second;
    },
    log: () => {},
  });

  const seen: ProviderChunk[] = [];
  await assert.rejects(async () => {
    for await (const chunk of chain.stream([], "one")) seen.push(chunk);
  }, (error: unknown) => {
    assert.equal(error instanceof ProviderHttpError, true);
    assert.equal((error as ProviderHttpError).status, 503);
    return true;
  });
  assert.deepEqual(seen, [{ type: "text", text: "partial" }]);
  // Второй провайдер не создавался: переключение после первого байта запрещено.
  assert.deepEqual(calls, ["one"]);
});

test("ошибка, которая не лечится сменой модели, не переключает", async () => {
  const calls: string[] = [];
  const chain = new ModelChainProvider([entry("one"), entry("two")], {
    create: () => providerThat(async id => {
      calls.push(id);
      throw new Error("boom");
    }),
    log: () => {},
  });
  await assert.rejects(async () => {
    for await (const _chunk of chain.stream([], "one")) void _chunk;
  }, /boom/);
  assert.deepEqual(calls, ["one"]);
});

test("резерв не поднимает модель выше тарифа пользователя", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "model-chain-"));
  const previous = process.env.WEBNESTDEV_DATA_DIR;
  process.env.WEBNESTDEV_DATA_DIR = root;
  try {
    await mkdir(path.join(root, "platform"), { recursive: true });
    await writeFile(path.join(root, "platform", "models.json"), JSON.stringify({
      version: 1,
      models: [{
        id: "premium",
        name: "Premium only",
        description: "",
        provider: "test",
        baseUrl: "https://gateway.example/v1",
        model: "premium-model",
        plans: ["team"],
        enabled: true,
        creditRates: { inputPerMillion: 1, outputPerMillion: 1, minimumPerRun: 1 },
        createdAt: "2026-11-29T09:00:00.000Z",
        updatedAt: "2026-11-29T09:00:00.000Z",
      }],
    }));
    const main = { provider: "test", baseUrl: "https://gateway.example/v1", model: "nestdev" };

    // На «Плюсе» резерв из одной запрещённой модели не создаётся: работает основная модель.
    const forPro = await createModelChainProvider({ id: "nestdev", config: main, plan: "pro", chain: ["premium"] });
    assert.equal(forPro instanceof ModelChainProvider, false);

    // На «Премиуме» та же цепочка применяется.
    const forTeam = await createModelChainProvider({ id: "nestdev", config: main, plan: "team", chain: ["premium"] });
    assert.equal(forTeam instanceof ModelChainProvider, true);
  } finally {
    if (previous === undefined) delete process.env.WEBNESTDEV_DATA_DIR;
    else process.env.WEBNESTDEV_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("когда все модели в паузе, шаг получает 429 с реальным сроком", async () => {
  const chain = new ModelChainProvider([entry("one")], {
    create: () => providerThat(async () => {
      throw new ProviderHttpError(503, "gateway down");
    }),
    log: () => {},
  });
  await assert.rejects(async () => {
    for await (const _chunk of chain.stream([], "one")) void _chunk;
  }, (error: unknown) => {
    assert.equal(error instanceof ProviderHttpError, true);
    assert.equal((error as ProviderHttpError).status, 503);
    return true;
  });
  await assert.rejects(async () => {
    for await (const _chunk of chain.stream([], "one")) void _chunk;
  }, (error: unknown) => {
    assert.equal(error instanceof ProviderHttpError, true);
    assert.equal((error as ProviderHttpError).status, 429);
    return true;
  });
});
