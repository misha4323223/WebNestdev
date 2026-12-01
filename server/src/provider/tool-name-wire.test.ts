import assert from "node:assert/strict";
import test from "node:test";
import { OpenAICompatibleProvider } from "./openai-compatible-provider.js";
import type { ProviderChunk } from "./provider-types.js";

function sse(chunks: unknown[]) {
  return chunks.map(item => "data: " + JSON.stringify(item) + "\n\n").join("") + "data: [DONE]\n\n";
}

/**
 * Сквозная проверка границы сети: строгий провайдер должен увидеть безопасные имена и в `tools`,
 * и в истории вызовов, а приложение — исходные. Без этого запуск умирал с `400` у 15 провайдеров.
 */
test("на провод уходят безопасные имена, обратно приходят исходные", async () => {
  const original = globalThis.fetch;
  let sent: any = null;
  globalThis.fetch = (async (_url: string, init: any) => {
    sent = JSON.parse(init.body);
    return new Response(sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "fs_grep", arguments: '{"pattern":"x"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const provider = new OpenAICompatibleProvider("https://gateway.test/v1", "test-key");
    const chunks: ProviderChunk[] = [];
    for await (const chunk of provider.stream(
      [
        { role: "user", content: "найди" },
        { role: "assistant", content: "", tool_calls: [{ id: "c0", name: "fs.grep", arguments: { pattern: "old" } }] },
        { role: "tool", tool_call_id: "c0", content: "результат" },
      ],
      "deepseek/deepseek-v4.1-flash-1017",
      [{ type: "function", function: { name: "fs.grep", description: "поиск", parameters: { type: "object", properties: {} } } }],
      undefined,
      {},
    )) chunks.push(chunk);

    assert.equal(sent.tools[0].function.name, "fs_grep");
    assert.equal(sent.messages[1].tool_calls[0].function.name, "fs_grep");
    const call = chunks.find(chunk => chunk.type === "tool_call");
    assert.equal(call?.type === "tool_call" ? call.call.name : null, "fs.grep");
  } finally {
    globalThis.fetch = original;
  }
});
