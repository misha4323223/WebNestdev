import assert from "node:assert/strict";
import test from "node:test";
import { checkContentWithAi } from "./ai.js";

const config = { provider: "openai", baseUrl: "https://ai.example.test/v1", model: "test-model", token: "test-token" } as unknown as NonNullable<Parameters<typeof checkContentWithAi>[0]["config"]>;

function answer(content: string): typeof fetch {
  return (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })) as typeof fetch;
}

test("ИИ-вердикт block даёт критическую находку и корректный запрос к модели", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    seenUrl = String(input);
    seenInit = init;
    return new Response(JSON.stringify({ choices: [{ message: { content: "```json\n{\"verdict\":\"block\",\"category\":\"phishing\",\"reason\":\"Собирает пароли под видом банка\"}\n```" } }] }), { status: 200 });
  }) as typeof fetch;
  const result = await checkContentWithAi({
    text: "Введите пароль от Сбербанк Онлайн",
    urls: ["https://site.host.nestdev.ru/"],
    fetchImpl,
    config,
  });
  assert.equal(result.source.state, "ok");
  assert.equal(result.finding?.severity, "critical");
  assert.equal(result.finding?.source, "ai");
  assert.equal(result.finding?.category, "phishing");
  assert.match(result.finding?.evidence ?? "", /Собирает пароли/);
  assert.equal(seenUrl, "https://ai.example.test/v1/chat/completions");
  const headers = seenInit?.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer test-token");
  const body = JSON.parse(String(seenInit?.body)) as { model: string; temperature: number; messages: Array<{ content: string }> };
  assert.equal(body.model, "test-model");
  assert.equal(body.temperature, 0);
  assert.match(body.messages[1]?.content ?? "", /<page_content>/);
});

test("вердикты suspect и allow дают предупреждение и отсутствие находки", async () => {
  const suspect = await checkContentWithAi({
    text: "Сомнительный текст",
    urls: [],
    fetchImpl: answer("{\"verdict\":\"suspect\",\"category\":\"fraud\",\"reason\":\"Обещает доход без риска\"}"),
    config,
  });
  assert.equal(suspect.source.state, "ok");
  assert.equal(suspect.finding?.severity, "warning");
  assert.equal(suspect.finding?.category, "fraud");

  const allow = await checkContentWithAi({
    text: "Кофейня, меню, часы работы",
    urls: [],
    fetchImpl: answer("{\"verdict\":\"allow\",\"category\":\"other\",\"reason\":\"Обычный сайт\"}"),
    config,
  });
  assert.equal(allow.source.state, "ok");
  assert.equal(allow.finding, null);
});

test("ответ не по схеме и сетевая ошибка дают состояние error, а не исключение", async () => {
  const malformed = await checkContentWithAi({
    text: "Текст",
    urls: [],
    fetchImpl: answer("не JSON"),
    config,
  });
  assert.equal(malformed.source.state, "error");
  assert.equal(malformed.finding, null);

  const failed = await checkContentWithAi({
    text: "Текст",
    urls: [],
    fetchImpl: (async () => {
      throw new Error("connection refused");
    }) as typeof fetch,
    config,
  });
  assert.equal(failed.source.state, "error");
  assert.match(failed.source.detail ?? "", /connection refused/);
});

test("без настроенной модели и при HOSTING_ABUSE_AI=0 проверка пропускается", async () => {
  const previous = process.env.HOSTING_ABUSE_AI;
  try {
    process.env.HOSTING_ABUSE_AI = "0";
    const disabled = await checkContentWithAi({ text: "Текст", urls: [], config });
    assert.equal(disabled.source.state, "skipped");
    assert.equal(disabled.finding, null);

    delete process.env.HOSTING_ABUSE_AI;
    const noConfig = await checkContentWithAi({ text: "Текст", urls: [], config: null });
    assert.equal(noConfig.source.state, "skipped");
    assert.equal(noConfig.finding, null);
  } finally {
    if (previous === undefined) delete process.env.HOSTING_ABUSE_AI;
    else process.env.HOSTING_ABUSE_AI = previous;
  }
});
