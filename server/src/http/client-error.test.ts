import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { clientHttpError } from "./client-error.js";

test("ошибка Fastify 4xx остаётся ошибкой клиента", () => {
  const error = Object.assign(new Error("Body cannot be empty when content-type is set to 'application/json'"), {
    name: "FastifyError",
    code: "FST_ERR_CTP_EMPTY_JSON_BODY",
    statusCode: 400,
  });
  assert.deepEqual(clientHttpError(error), {
    statusCode: 400,
    code: "FST_ERR_CTP_EMPTY_JSON_BODY",
    message: "Body cannot be empty when content-type is set to 'application/json'",
  });
});

test("5xx и посторонние объекты не считаются клиентской ошибкой", () => {
  assert.equal(clientHttpError(Object.assign(new Error("boom"), { statusCode: 500 })), null);
  assert.equal(clientHttpError(new Error("обычная")), null);
  assert.equal(clientHttpError({ statusCode: 400 }), null);
  assert.equal(clientHttpError(null), null);
});

test("пустое JSON-тело даёт 400, а не 500", async () => {
  // Проверка на живом Fastify: ровно тот запрос, который на проде отвечал 500.
  const app = Fastify();
  app.post("/api/ping", async () => ({ ok: true }));
  app.setErrorHandler((error, _request, reply) => {
    const client = clientHttpError(error);
    if (client) return reply.code(client.statusCode).send({ error: client.message, code: client.code });
    return reply.code(500).send({ error: "Внутренняя ошибка сервера" });
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/ping",
      headers: { "content-type": "application/json" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().code, "FST_ERR_CTP_EMPTY_JSON_BODY");
  } finally {
    await app.close();
  }
});
