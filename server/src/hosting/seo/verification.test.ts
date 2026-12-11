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

test("токен Google очищается от строки проверки и имени файла", () => {
  assert.equal(normalizeSeoSettings({ googleVerification: "google-site-verification: google9c820dd2256e29ba.html" }).googleVerification, "9c820dd2256e29ba");
  assert.equal(normalizeSeoSettings({ googleVerification: "google9c820dd2256e29ba" }).googleVerification, "9c820dd2256e29ba");
  assert.equal(normalizeSeoSettings({ googleVerification: "yLrH5pSgy9qDf5oBHAnCvsqiUzk0Zh2pEBKgW-gpdIk" }).googleVerification, "yLrH5pSgy9qDf5oBHAnCvsqiUzk0Zh2pEBKgW-gpdIk");
});

test("код Яндекса очищается от имени файла и TXT-записи", () => {
  assert.equal(normalizeSeoSettings({ yandexVerification: "yandex_60bc65da917edf6c.html" }).yandexVerification, "60bc65da917edf6c");
  assert.equal(normalizeSeoSettings({ yandexVerification: "yandex-verification: 60bc65da917edf6c" }).yandexVerification, "60bc65da917edf6c");
});

test("токен Яндекса хранится в настройках и мусор отбрасывается", () => {
  assert.equal(normalizeSeoSettings({ yandexVerification: " 2f58d72c1d49b677 " }).yandexVerification, "2f58d72c1d49b677");
  assert.equal(normalizeSeoSettings({ yandexVerification: "../etc/passwd" }).yandexVerification, undefined);
  assert.equal(normalizeSeoSettings({ yandexVerification: "" }).yandexVerification, undefined);
});
