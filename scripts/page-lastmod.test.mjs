import { test } from "node:test";
import assert from "node:assert/strict";
import { blockRanges, mergeLastmod, parseBlameDates } from "./page-lastmod.mjs";

const SHA = "a".repeat(40);

function blameLine(line, time) {
  return [SHA + " 1 " + line + " 1", "committer-time " + time, "\tтекст"].join("\n");
}

test("parseBlameDates раскладывает время коммита по строкам", () => {
  const output = [blameLine(1, 1000), blameLine(2, 2000)].join("\n");
  assert.deepEqual(parseBlameDates(output), [1000, 2000]);
});

test("blockRanges ограничивает блок следующим якорем и уважает границы", () => {
  const lines = ["const x = [", '  path: "/a",', "  text: 1,", '  path: "/b",', "  text: 2,", "];"];
  const ranges = blockRanges(lines, /^\s*path: "([^"]+)"/);
  assert.deepEqual(ranges, [
    { key: "/a", start: 1, end: 2 },
    { key: "/b", start: 3, end: 5 },
  ]);
});

test("mergeLastmod берёт более позднюю дату и не трогает страницы без коммита", () => {
  const pages = [
    { path: "/", lastmod: "2026-12-23" },
    { path: "/blog", lastmod: "2026-12-20" },
    { path: "/status", lastmod: "2026-12-22" },
  ];
  const merged = mergeLastmod(pages, { "/": "2026-12-26", "/blog": "2026-12-21" });
  assert.equal(merged[0].lastmod, "2026-12-26");
  assert.equal(merged[1].lastmod, "2026-12-21");
  assert.equal(merged[2].lastmod, "2026-12-22");
  assert.notEqual(merged[2], pages[2]);
});
