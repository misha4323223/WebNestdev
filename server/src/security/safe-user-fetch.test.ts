import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { assertSafeUserUrl, createSafeUserFetch, nodeTransport, UnsafeUserUrlError } from "./safe-user-fetch.js";
import { OpenAICompatibleProvider } from "../provider/openai-compatible-provider.js";
import { createProvider } from "../provider/index.js";
import type { ChatMessage } from "../types.js";

const PUBLIC_IP = "93.184.216.34";
const resolvePublic = async () => [PUBLIC_IP];

test("публичный домен проходит проверку, внутренние адреса и имена отклоняются", async () => {
  const ok = await assertSafeUserUrl("https://api.example.com/v1", { resolve: resolvePublic });
  assert.deepEqual(ok.addresses, [PUBLIC_IP]);

  for (const raw of [
    "http://[::1]/v1",
    "http://localhost./v1",
    "http://db/v1",
    "http://127.0.0.1:8080/v1",
    "http://169.254.169.254/latest",
    "http://10.1.2.3/v1",
  ]) {
    await assert.rejects(() => assertSafeUserUrl(raw), UnsafeUserUrlError, raw);
  }

  await assert.rejects(
    () => assertSafeUserUrl("https://internal.example/v1", { resolve: async () => ["10.0.0.5"] }),
    /внутренний адрес/,
  );
  await assert.rejects(
    () => assertSafeUserUrl("https://mixed.example/v1", { resolve: async () => [PUBLIC_IP, "192.168.1.10"] }),
    /внутренний адрес/,
  );
});

test("safeUserFetch закрепляет проверенный IP и запрещает перенаправления", async () => {
  const calls: Array<{ url: string; addresses: string[] | null; body?: string }> = [];
  const fetchSafe = createSafeUserFetch({
    resolve: resolvePublic,
    transport: async (url, addresses, init) => {
      calls.push({ url: url.href, addresses, ...(init.body ? { body: init.body.toString("utf8") } : {}) });
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
    },
  });
  await assert.rejects(
    () => fetchSafe("https://api.example.com/v1/models"),
    /перенаправлением/,
  );
  assert.equal(calls[0]?.url, "https://api.example.com/v1/models");
  assert.deepEqual(calls[0]?.addresses, [PUBLIC_IP]);
  await assert.rejects(
    () => fetchSafe("https://api.example.com/v1/models"),
    (error: unknown) => error instanceof UnsafeUserUrlError,
  );
});

test("safeUserFetch пропускает успешный поток и тело запроса", async () => {
  let seen: { addresses: string[] | null; body: string; auth: string | undefined } | null = null;
  const fetchSafe = createSafeUserFetch({
    resolve: resolvePublic,
    transport: async (_url, addresses, init) => {
      seen = { addresses, body: init.body?.toString("utf8") ?? "", auth: init.headers.authorization };
      return new Response('data: {"ok":true}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  const response = await fetchSafe("https://api.example.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer secret" },
    body: '{"model":"m"}',
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'data: {"ok":true}\n\n');
  assert.deepEqual(seen, { addresses: [PUBLIC_IP], body: '{"model":"m"}', auth: "Bearer secret" });
});

test("при AI_PROXY_URL проверяется адрес назначения, а внутренний прокси остаётся доступен", async () => {
  const calls: Array<{ url: string; addresses: string[] | null }> = [];
  const fetchSafe = createSafeUserFetch({
    env: { AI_PROXY_URL: "http://10.0.0.7:8080" },
    resolve: async () => [PUBLIC_IP],
    transport: async (url, addresses) => {
      calls.push({ url: url.href, addresses });
      return new Response('data: {"ok":true}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  const response = await fetchSafe("http://10.0.0.7:8080/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ai-proxy-target": "https://api.example.com/v1" },
    body: "{}",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ url: "http://10.0.0.7:8080/v1/chat/completions", addresses: null }]);

  await assert.rejects(
    () => fetchSafe("http://10.0.0.7:8080/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ai-proxy-target": "http://db:8000/v1" },
      body: "{}",
    }),
    /запрещены/,
  );
});

test("провайдер пользователя стримит через safeUserFetch, а модель платформы — как раньше", async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"го"}}]}',
    'data: {"choices":[{"delta":{"content":"тово"}}]}',
    "data: [DONE]",
    "",
  ].join("\n\n");
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"content":"плат"}}]}\n\n');
    response.write('data: {"choices":[{"delta":{"content":"форма"}}]}\n\n');
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    // Модель платформы без userAddress ходит обычным fetch и может жить на внутреннем адресе.
    const platform = createProvider({ provider: "platform", baseUrl: "http://127.0.0.1:" + port, model: "m" });
    let platformText = "";
    for await (const chunk of platform.stream([{ role: "user", content: "привет" }] as ChatMessage[], "m")) {
      if (chunk.type === "text") platformText += chunk.text;
    }
    assert.equal(platformText, "платформа");

    // Адрес пользователя на loopback запрещён ещё до запроса.
    const userLocal = createProvider({ provider: "own", baseUrl: "http://127.0.0.1:" + port, model: "m" }, { userAddress: true });
    await assert.rejects(async () => {
      for await (const _chunk of userLocal.stream([{ role: "user", content: "привет" }] as ChatMessage[], "m")) { /* пусто */ }
    }, /запрещены/);

    // Пользовательский провайдер с публичным адресом идёт через safeUserFetch и сохраняет стриминг.
    const fetchSafe = createSafeUserFetch({
      resolve: resolvePublic,
      transport: async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    });
    const own = new OpenAICompatibleProvider("https://api.example.com/v1", "key", fetchSafe);
    let ownText = "";
    for await (const chunk of own.stream([{ role: "user", content: "привет" }] as ChatMessage[], "m")) {
      if (chunk.type === "text") ownText += chunk.text;
    }
    assert.equal(ownText, "готово");
  } finally {
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test("транспорт safeUserFetch подключается к закреплённому IP и передаёт поток ответа", async () => {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: " + request.method + " " + body + "\n\n");
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    // Имя не существует: соединение возможно только через закреплённый lookup.
    const response = await nodeTransport(
      new URL("http://pinned.invalid:" + port + "/v1/chat/completions"),
      ["127.0.0.1"],
      { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.from('{"model":"m"}') },
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'data: POST {"model":"m"}\n\ndata: [DONE]\n\n');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
