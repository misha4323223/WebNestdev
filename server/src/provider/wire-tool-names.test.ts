import assert from "node:assert/strict";
import test from "node:test";
import { createToolNameCodec, encodeToolDefinitions, toolNamesFromDefinitions, wireSafeName } from "./wire-tool-names.js";

test("точка в имени становится подчёркиванием, обратное отображение возвращает исходное", () => {
  const codec = createToolNameCodec(["fs.grep", "terminal.exec", "git.diff"]);
  assert.equal(codec.encode("fs.grep"), "fs_grep");
  assert.equal(codec.encode("terminal.exec"), "terminal_exec");
  assert.equal(codec.decode("fs_grep"), "fs.grep");
  assert.equal(codec.decode("terminal_exec"), "terminal.exec");
});

test("имя на проводе состоит только из допустимых символов", () => {
  for (const name of ["fs.grep", "net.request", "browser.scenario", "a b", "weird/name:v1"]) {
    assert.match(wireSafeName(name), /^[a-zA-Z0-9_-]+$/);
  }
  // Имя, начинающееся с цифры, тоже отвергается частью валидаторов.
  assert.match(wireSafeName("1tool"), /^[a-zA-Z0-9_-]+$/);
  assert.equal(wireSafeName("1tool"), "t_1tool");
});

test("два разных инструмента не склеиваются в одно имя", () => {
  const codec = createToolNameCodec(["fs.read", "fs_read"]);
  const first = codec.encode("fs.read");
  const second = codec.encode("fs_read");
  assert.notEqual(first, second);
  assert.equal(codec.decode(first), "fs.read");
  assert.equal(codec.decode(second), "fs_read");
});

test("длинное имя укорачивается до предела и остаётся читаемым обратно", () => {
  const long = "very.long.tool.name." + "x".repeat(80);
  const codec = createToolNameCodec([long]);
  const wire = codec.encode(long);
  assert.ok(wire.length <= 48, "имя на проводе должно укладываться в 48 символов");
  assert.equal(codec.decode(wire), long);
});

test("незнакомое имя не ломается и проходит как есть", () => {
  const codec = createToolNameCodec(["fs.grep"]);
  assert.equal(codec.decode("something_else"), "something_else");
  assert.equal(codec.encode("unknown.tool"), "unknown_tool");
});

test("определения инструментов переименовываются, описания и схемы не трогаются", () => {
  const tools = [
    { type: "function", function: { name: "fs.grep", description: "поиск", parameters: { type: "object", properties: {} } } },
  ];
  const codec = createToolNameCodec(toolNamesFromDefinitions(tools));
  const wire = encodeToolDefinitions(tools, codec) as typeof tools;
  assert.equal(wire[0]?.function.name, "fs_grep");
  assert.equal(wire[0]?.function.description, "поиск");
  assert.deepEqual(wire[0]?.function.parameters, { type: "object", properties: {} });
});
