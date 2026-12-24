import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { cloudFunctionsConfig } from "./config.js";
import { getCloudFunctionsIamToken, resetCloudIamTokenCache } from "./iam.js";

function keyJson() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    id: "aje-key-1",
    service_account_id: "aje-sa-1",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
}

function configWithKey(key: string) {
  return {
    enabled: true,
    folderId: "b1g-folder",
    saKey: key,
    saKeyFile: undefined,
    bucket: "bucket",
    prefix: "functions-packages",
    siteSlugs: [],
    fallbackLocal: true,
  };
}

test("ключ подписывает JWT PS256 и меняет его на IAM-токен; токен кэшируется", async () => {
  resetCloudIamTokenCache();
  const calls: Array<{ body: { jwt?: string } }> = [];
  let now = 1_700_000_000_000;
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push({ body: JSON.parse(String(init?.body)) as { jwt?: string } });
    return new Response(JSON.stringify({ iamToken: "t1.test-token", expiresAt: new Date(now + 3600_000).toISOString() }), { status: 200 });
  }) as typeof fetch;
  const config = configWithKey(keyJson());

  const first = await getCloudFunctionsIamToken(config, { fetch: fakeFetch, now: () => now });
  const second = await getCloudFunctionsIamToken(config, { fetch: fakeFetch, now: () => now + 60_000 });
  assert.equal(first, "t1.test-token");
  assert.equal(second, "t1.test-token");
  assert.equal(calls.length, 1);

  const [header, payload] = String(calls[0]!.body.jwt).split(".");
  const parsedHeader = JSON.parse(Buffer.from(header!, "base64url").toString("utf8")) as { alg: string; kid: string };
  const parsedPayload = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as { iss: string };
  assert.equal(parsedHeader.alg, "PS256");
  assert.equal(parsedHeader.kid, "aje-key-1");
  assert.equal(parsedPayload.iss, "aje-sa-1");
});

test("истёкший токен и force запрашивают новый", async () => {
  resetCloudIamTokenCache();
  let issued = 0;
  let now = 1_700_000_000_000;
  const fakeFetch = (async () => {
    issued += 1;
    return new Response(JSON.stringify({ iamToken: "t1.token-" + issued, expiresAt: new Date(now + 10 * 60_000).toISOString() }), { status: 200 });
  }) as typeof fetch;
  const config = configWithKey(keyJson());

  assert.equal(await getCloudFunctionsIamToken(config, { fetch: fakeFetch, now: () => now }), "t1.token-1");
  // Запас 60 секунд: за минуту до истечения токен уже не используется.
  assert.equal(await getCloudFunctionsIamToken(config, { fetch: fakeFetch, now: () => now + 9 * 60_000 }), "t1.token-2");
  assert.equal(await getCloudFunctionsIamToken(config, { fetch: fakeFetch, now: () => now + 9 * 60_000, force: true }), "t1.token-3");
  assert.equal(issued, 3);
});

test("без ключа и при ошибке IAM — понятная ошибка без секрета", async () => {
  resetCloudIamTokenCache();
  const empty = { ...configWithKey(""), saKey: undefined, saKeyFile: undefined };
  await assert.rejects(() => getCloudFunctionsIamToken(empty), /Не задан ключ сервисного аккаунта/);

  const fakeFetch = (async () => new Response(JSON.stringify({ message: "invalid jwt" }), { status: 400 })) as typeof fetch;
  await assert.rejects(
    () => getCloudFunctionsIamToken(configWithKey(keyJson()), { fetch: fakeFetch }),
    (error: Error) => error.message.includes("Yandex IAM вернул 400") && error.message.includes("invalid jwt"),
  );
  assert.equal(cloudFunctionsConfig().enabled, false);
});
