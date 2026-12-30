import assert from "node:assert/strict";
import test from "node:test";
import { adminConnectionString, clientDatabaseConfig, describeClientDatabase } from "./config.js";

const ENV = {
  CLIENT_DB_ADMIN_URL: "postgres://admin:secret@127.0.0.1:5433/app",
  CLIENT_DB_PUBLIC_HOST: "db.nestdev.ru",
};
test("без обоих адресов фича выключена", () => {
  assert.equal(clientDatabaseConfig({}), null);
  assert.equal(clientDatabaseConfig({ CLIENT_DB_ADMIN_URL: ENV.CLIENT_DB_ADMIN_URL }), null);
  assert.equal(clientDatabaseConfig({ CLIENT_DB_PUBLIC_HOST: ENV.CLIENT_DB_PUBLIC_HOST }), null);
});

test("по умолчанию порт PgBouncer 6432, база app, TLS выключен", () => {
  const config = clientDatabaseConfig(ENV);
  assert.ok(config);
  assert.equal(config.port, 6432);
  assert.equal(config.database, "app");
  assert.equal(config.ssl, false);
  assert.equal(config.caFile, "/var/lib/webnestdev/secrets/pg-ca.crt");
});

test("TLS включается только значением 1 и берёт CA из CLIENT_DB_CA_FILE", () => {
  const config = clientDatabaseConfig({
    ...ENV,
    CLIENT_DB_PORT: "5433",
    CLIENT_DB_NAME: "tenants",
    CLIENT_DB_SSL: "1",
    CLIENT_DB_CA_FILE: "/srv/pki/ca.crt",
  });
  assert.equal(config?.port, 5433);
  assert.equal(config?.database, "tenants");
  assert.equal(config?.ssl, true);
  assert.equal(config?.caFile, "/srv/pki/ca.crt");
  // Прежняя семантика (`≠ 0`) включала бы TLS на любом значении, включая опечатку.
  assert.equal(clientDatabaseConfig({ ...ENV, CLIENT_DB_SSL: "0" })?.ssl, false);
  assert.equal(clientDatabaseConfig({ ...ENV, CLIENT_DB_SSL: "true" })?.ssl, false);
});

test("кривой административный адрес и хост со схемой отклоняются", () => {
  assert.throws(() => clientDatabaseConfig({ ...ENV, CLIENT_DB_ADMIN_URL: "mysql://x" }));
  assert.throws(() => clientDatabaseConfig({ ...ENV, CLIENT_DB_PUBLIC_HOST: "https://db.nestdev.ru" }));
});

test("административная строка получает TLS-параметры, а уже подписанная не меняется", () => {
  const plain = clientDatabaseConfig(ENV);
  assert.ok(plain);
  // Без TLS ничего не дописываем: установка без PgBouncer должна работать как раньше.
  assert.equal(adminConnectionString(plain), ENV.CLIENT_DB_ADMIN_URL);
  const tls = clientDatabaseConfig({
    ...ENV,
    CLIENT_DB_ADMIN_URL: "postgres://admin:secret@127.0.0.1:6432/app?application_name=webnestdev",
    CLIENT_DB_SSL: "1",
    CLIENT_DB_CA_FILE: "/srv/pki/ca.crt",
  });
  assert.ok(tls);
  const url = adminConnectionString(tls);
  // Именно этого не хватало 03–04.12.2026: пул администратора ходил без `sslmode` и получал
  // «SSL required» от PgBouncer, поэтому квоты и выдача баз падали молча.
  assert.match(url, /[?&]sslmode=verify-full/);
  assert.match(url, /sslrootcert=\/srv\/pki\/ca\.crt/);
  assert.match(url, /application_name=webnestdev/);
  const signed = clientDatabaseConfig({
    ...ENV,
    CLIENT_DB_ADMIN_URL: "postgres://admin:secret@127.0.0.1:6432/app?sslmode=require",
    CLIENT_DB_SSL: "1",
  });
  assert.ok(signed);
  assert.equal(adminConnectionString(signed), signed.adminUrl);
});

test("административная строка без sslmode переводится на хост этой ноды", () => {
  const n3 = clientDatabaseConfig({
    ...ENV,
    CLIENT_DB_ADMIN_URL: "postgres://admin:secret@10.0.0.4:6432/app",
    CLIENT_DB_SSL: "1",
  });
  assert.ok(n3);
  const url = new URL(adminConnectionString(n3));
  assert.equal(url.hostname, "db.nestdev.ru");
  assert.equal(url.port, "6432");
  assert.equal(url.searchParams.get("sslmode"), "verify-full");
  const n1 = clientDatabaseConfig({
    ...ENV,
    CLIENT_DB_PUBLIC_HOST: "10.0.0.4",
    CLIENT_DB_ADMIN_URL: "postgres://admin:secret@10.0.0.4:6432/app",
    CLIENT_DB_SSL: "1",
  });
  assert.ok(n1);
  assert.equal(new URL(adminConnectionString(n1)).hostname, "10.0.0.4");
  const otherPort = clientDatabaseConfig({
    ...ENV,
    CLIENT_DB_ADMIN_URL: "postgres://admin:secret@127.0.0.1:5433/app",
    CLIENT_DB_SSL: "1",
  });
  assert.ok(otherPort);
  assert.equal(new URL(adminConnectionString(otherPort)).hostname, "127.0.0.1");
});

test("описание для лога не содержит пароля и полной строки", () => {
  const text = describeClientDatabase(clientDatabaseConfig(ENV));
  assert.match(text, /db\.nestdev\.ru:6432\/app/);
  assert.match(text, /без TLS/);
  assert.doesNotMatch(text, /secret/);
  assert.doesNotMatch(text, /postgres:\/\//);
  assert.match(describeClientDatabase(clientDatabaseConfig({ ...ENV, CLIENT_DB_SSL: "1" })), /TLS с проверкой CA/);
  assert.match(describeClientDatabase(null), /выключена/);
});
