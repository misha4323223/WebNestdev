import assert from "node:assert/strict";
import test from "node:test";
import { useLocalClientDatabaseHost } from "./runtime-env.js";

const env = {
  CLIENT_DB_ADMIN_URL: "postgres://admin:secret@127.0.0.1:6432/app",
  CLIENT_DB_PUBLIC_HOST: "10.0.0.4",
  CLIENT_DB_PORT: "6432",
};

const platformUrl = (host: string) =>
  "postgres://tenant_x:a%2Fb%2Bc%3D@" + host + ":6432/app?sslmode=verify-full&sslrootcert=/workspace/.webnestdev-db-ca.crt";

test("переводит платформенную строку на PgBouncer этой ноды", () => {
  const result = useLocalClientDatabaseHost(platformUrl("10.0.0.5"), env);
  const url = new URL(result);
  assert.equal(url.hostname, "10.0.0.4");
  assert.equal(url.port, "6432");
  assert.equal(url.username, "tenant_x");
  assert.equal(url.password, "a%2Fb%2Bc%3D");
  assert.equal(url.pathname, "/app");
  assert.equal(url.searchParams.get("sslmode"), "verify-full");
  assert.equal(url.searchParams.get("sslrootcert"), "/workspace/.webnestdev-db-ca.crt");
});

test("не меняет строку уже на локальный PgBouncer", () => {
  const value = platformUrl("10.0.0.4");
  assert.equal(useLocalClientDatabaseHost(value, env), value);
});

test("не трогает базу проекта, которая не является клиентской БД платформы", () => {
  const own = "postgres://user:pass@10.0.0.5:5432/shop?sslmode=require";
  assert.equal(useLocalClientDatabaseHost(own, env), own);
  const dns = "postgres://user:pass@db.example.com:6432/shop?sslmode=verify-full&sslrootcert=/workspace/.webnestdev-db-ca.crt";
  assert.equal(useLocalClientDatabaseHost(dns, env), dns);
});

test("на ноде без PgBouncer переводит строку на db.nestdev.ru", () => {
  const n3env = { ...env, CLIENT_DB_PUBLIC_HOST: "db.nestdev.ru" };
  for (const from of ["10.0.0.4", "10.0.0.5"]) {
    const url = new URL(useLocalClientDatabaseHost(platformUrl(from), n3env));
    assert.equal(url.hostname, "db.nestdev.ru");
    assert.equal(url.port, "6432");
    assert.equal(url.searchParams.get("sslmode"), "verify-full");
  }
  const already = platformUrl("db.nestdev.ru");
  assert.equal(useLocalClientDatabaseHost(already, n3env), already);
});

test("без настроек клиентской БД строку не меняет", () => {
  const value = platformUrl("10.0.0.5");
  assert.equal(useLocalClientDatabaseHost(value, {}), value);
  assert.equal(useLocalClientDatabaseHost("not a url", env), "not a url");
});
