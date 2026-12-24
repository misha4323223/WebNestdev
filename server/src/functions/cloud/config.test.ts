import assert from "node:assert/strict";
import test from "node:test";
import { cloudFunctionsConfig, cloudFunctionsSiteEnabled } from "./config.js";

const NAMES = [
  "YANDEX_FUNCTIONS_ENABLED", "YANDEX_FUNCTIONS_FOLDER_ID", "YANDEX_FOLDER_ID",
  "YANDEX_FUNCTIONS_SA_KEY", "YANDEX_FUNCTIONS_SA_KEY_FILE", "YANDEX_FUNCTIONS_BUCKET",
  "PLATFORM_S3_BUCKET", "YANDEX_FUNCTIONS_PREFIX", "YANDEX_FUNCTIONS_SITE_SLUGS",
  "YANDEX_FUNCTIONS_FALLBACK_LOCAL", "CLIENT_DB_CLOUD_HOST", "CLIENT_DB_CA_FILE",
] as const;

function withEnv(values: Partial<Record<(typeof NAMES)[number], string>>, action: () => void) {
  const saved = new Map<string, string | undefined>();
  for (const name of NAMES) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) process.env[name] = value;
  }
  try {
    action();
  } finally {
    for (const name of NAMES) {
      const value = saved.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("облако по умолчанию выключено, локальный fallback включён", () => {
  withEnv({}, () => {
    const config = cloudFunctionsConfig();
    assert.equal(config.enabled, false);
    assert.equal(config.fallbackLocal, true);
    assert.equal(config.prefix, "functions-packages");
    assert.deepEqual(config.siteSlugs, []);
    assert.equal(cloudFunctionsSiteEnabled("demo", config), false);
  });
});

test("хост клиентской базы для облака по умолчанию db.nestdev.ru и переопределяется", () => {
  withEnv({}, () => {
    const config = cloudFunctionsConfig();
    assert.equal(config.dbPublicHost, "db.nestdev.ru");
    assert.equal(config.dbCaFile, "/var/lib/webnestdev/secrets/pg-ca.crt");
  });
  withEnv({ CLIENT_DB_CLOUD_HOST: "db.example.test", CLIENT_DB_CA_FILE: "/run/ca.crt" }, () => {
    const config = cloudFunctionsConfig();
    assert.equal(config.dbPublicHost, "db.example.test");
    assert.equal(config.dbCaFile, "/run/ca.crt");
  });
});

test("Folder ID берётся из YANDEX_FUNCTIONS_FOLDER_ID, иначе из YANDEX_FOLDER_ID", () => {
  withEnv({ YANDEX_FOLDER_ID: "b1g-old" }, () => {
    assert.equal(cloudFunctionsConfig().folderId, "b1g-old");
  });
  withEnv({ YANDEX_FOLDER_ID: "b1g-old", YANDEX_FUNCTIONS_FOLDER_ID: "b1g-functions" }, () => {
    assert.equal(cloudFunctionsConfig().folderId, "b1g-functions");
  });
});

test("allowlist сайтов: пустой список — все сайты, заполненный — только перечисленные", () => {
  withEnv({ YANDEX_FUNCTIONS_ENABLED: "1", YANDEX_FUNCTIONS_SITE_SLUGS: "Demo, shop-2" }, () => {
    const config = cloudFunctionsConfig();
    assert.equal(config.enabled, true);
    assert.deepEqual(config.siteSlugs, ["demo", "shop-2"]);
    assert.equal(cloudFunctionsSiteEnabled("demo", config), true);
    assert.equal(cloudFunctionsSiteEnabled("other", config), false);
  });
  withEnv({ YANDEX_FUNCTIONS_ENABLED: "1" }, () => {
    const config = cloudFunctionsConfig();
    assert.equal(cloudFunctionsSiteEnabled("any-site", config), true);
  });
});

test("бакет по умолчанию — PLATFORM_S3_BUCKET, fallback можно выключить", () => {
  withEnv({
    YANDEX_FUNCTIONS_ENABLED: "1",
    PLATFORM_S3_BUCKET: "webnestdev-bucket",
    YANDEX_FUNCTIONS_FALLBACK_LOCAL: "0",
    YANDEX_FUNCTIONS_PREFIX: "/custom/prefix/",
  }, () => {
    const config = cloudFunctionsConfig();
    assert.equal(config.bucket, "webnestdev-bucket");
    assert.equal(config.fallbackLocal, false);
    assert.equal(config.prefix, "custom/prefix");
  });
});
