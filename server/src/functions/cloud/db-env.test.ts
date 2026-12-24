import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cloudDatabaseEnv } from "./db-env.js";

const PEM = "-----BEGIN CERTIFICATE-----\nMIIBtest\n-----END CERTIFICATE-----\n";
const DATABASE_URL = "postgres://tenant_x:password@10.0.0.4:6432/app?sslmode=verify-full&sslrootcert=/workspace/.webnestdev-db-ca.crt";

function caFile(content: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wnd-db-env-"));
  const file = path.join(dir, "pg-ca.crt");
  writeFileSync(file, content);
  return file;
}

test("cloudDatabaseEnv: без DATABASE_URL env не меняется", () => {
  const source = { SECRET_TOKEN: "x" };
  assert.equal(cloudDatabaseEnv(source, { host: "db.nestdev.ru", caFile: caFile(PEM) }), source);
  assert.equal(cloudDatabaseEnv(undefined, { host: "db.nestdev.ru" }), undefined);
  assert.deepEqual(cloudDatabaseEnv({}, { host: "db.nestdev.ru" }), {});
});

test("cloudDatabaseEnv: с DATABASE_URL добавляет публичный хост и CA", () => {
  const file = caFile(PEM);
  const env = cloudDatabaseEnv({ DATABASE_URL, SECRET_TOKEN: "x" }, { host: " db.nestdev.ru ", caFile: file });
  assert.ok(env);
  assert.equal(env.DATABASE_URL, DATABASE_URL, "строка подключения не переписывается здесь — это делает адаптер");
  assert.equal(env.CLIENT_DB_PUBLIC_HOST, "db.nestdev.ru");
  assert.equal(Buffer.from(env.CLIENT_DB_CA_PEM_B64, "base64").toString("utf8"), PEM);
  assert.equal(env.SECRET_TOKEN, "x");
});

test("cloudDatabaseEnv: нет файла CA или хоста — добавляется только то, что есть", () => {
  const noCa = cloudDatabaseEnv({ DATABASE_URL }, { host: "db.nestdev.ru", caFile: "/nonexistent/pg-ca.crt" });
  assert.equal(noCa?.CLIENT_DB_PUBLIC_HOST, "db.nestdev.ru");
  assert.equal(noCa?.CLIENT_DB_CA_PEM_B64, undefined);

  const noHost = cloudDatabaseEnv({ DATABASE_URL }, { host: "", caFile: caFile(PEM) });
  assert.equal(noHost?.CLIENT_DB_PUBLIC_HOST, undefined);
  assert.ok(noHost?.CLIENT_DB_CA_PEM_B64);

  const notPem = cloudDatabaseEnv({ DATABASE_URL }, { host: "db.nestdev.ru", caFile: caFile("not a certificate") });
  assert.equal(notPem?.CLIENT_DB_CA_PEM_B64, undefined);
});
