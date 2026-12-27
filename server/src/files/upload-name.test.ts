import test from "node:test";
import assert from "node:assert/strict";
import { isInvalidUploadName } from "./upload-name.js";

test("обычные имена файлов допустимы", () => {
  for (const name of ["report.pdf", "photo 1.png", "отчёт.docx", "archive.tar.gz", "_notes.txt"]) {
    assert.equal(isInvalidUploadName(name), false, name);
  }
});

test("пути, переходы вверх, ведущие точки и управляющие символы запрещены", () => {
  for (const name of ["testdir/x", "/etc/x", "../x", "..", ".", ".hidden", ".git/x", "a\\b", "", "   ", "a\0b", "a\nb"]) {
    assert.equal(isInvalidUploadName(name), true, JSON.stringify(name));
  }
});
