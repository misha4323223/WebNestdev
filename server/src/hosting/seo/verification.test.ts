import test from "node:test";
import assert from "node:assert/strict";
import {
  googleVerificationBody, googleVerificationFile,
  normalizeSeoSettings,
  yandexVerificationBody, yandexVerificationFile,
} from "./settings.js";

test("файл Google называется google<токен>.html и содержит одну строку проверки", () => {
  assert.equal(googleVerificationFile("abc123"), "googleabc123.html");
  assert.equal(googleVerificationBody("abc123"), "google-site-verification: googleabc123.html\n");
});

test("файл Яндекса называется yandex_<код>.html и содержит точное тело", () => {
  assert.equal(yandexVerificationFile("2f58d72c1d49b677"), "yandex_2f58d72c1d49b677.html");
  const body = yandexVerificationBody("2f58d72c1d49b677");
  assert.equal(body, [
    "<html>",
    "    <head>",
    '        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">',
    "    </head>",
    "    <body>Verification: 2f58d72c1d49b677</body>",
    "</html>",
    "",
  ].join("\n"));
});

test("токен Яндекса хранится в настройках и мусор отбрасывается", () => {
  assert.equal(normalizeSeoSettings({ yandexVerification: " 2f58d72c1d49b677 " }).yandexVerification, "2f58d72c1d49b677");
  assert.equal(normalizeSeoSettings({ yandexVerification: "../etc/passwd" }).yandexVerification, undefined);
  assert.equal(normalizeSeoSettings({ yandexVerification: "" }).yandexVerification, undefined);
});
