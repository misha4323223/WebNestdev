import { test } from "node:test";
import assert from "node:assert/strict";
import { SERVICE_CATEGORIES, SERVICES, findService } from "./catalog.js";
import { EXTRA_SERVICES } from "./catalog-extra.js";

test("новые карточки: уникальные id, известные категории, заполненные поля", () => {
  assert.equal(EXTRA_SERVICES.length, 8);
  const ids = new Set<string>();
  for (const service of EXTRA_SERVICES) {
    assert.ok(!ids.has(service.id), "повтор id: " + service.id);
    ids.add(service.id);
    assert.ok(SERVICE_CATEGORIES.some(category => category.id === service.category), "неизвестная категория: " + service.id);
    assert.ok(service.tagline.length > 0, "пустой tagline: " + service.id);
    assert.ok(service.steps.length >= 2, "мало шагов: " + service.id);
    for (const field of service.fields) {
      assert.ok(field.key && field.label && field.placeholder, "неполное поле: " + service.id);
    }
    for (const entry of service.env) {
      assert.match(entry.name, /^[A-Z][A-Z0-9_]*$/, "плохое имя переменной: " + entry.name);
    }
  }
  assert.equal(SERVICES.length, 22 + EXTRA_SERVICES.length);
});

test("капча и Jivo честно сохраняются без проверки", () => {
  for (const id of ["yandex-smartcaptcha", "jivo"]) {
    const service = findService(id);
    assert.ok(service);
    assert.equal(service.verification, "store");
    assert.match(service.verificationNote, /без проверки/);
  }
});

test("SMS-карточки описывают уведомления приложения, а не вход", () => {
  for (const id of ["sms-ru", "smsaero"]) {
    const service = findService(id);
    assert.ok(service);
    assert.match(service.verificationNote, /не вход в NestDev/);
  }
});
