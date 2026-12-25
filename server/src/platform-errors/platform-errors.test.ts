import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Внутренний канал ошибок платформы: очистка секретов, дедупликация по отпечатку, статусы
 * разбора и фильтры админского списка. Хранилище — временный JSON-каталог, без базы.
 */
process.env.WEBNESTDEV_STORAGE = "json";
process.env.WEBNESTDEV_DATA_DIR = await mkdtemp(path.join(tmpdir(), "platform-errors-core-"));

const { redactSensitiveText, platformErrorFingerprint } = await import("./redact.js");
const { reportPlatformError } = await import("./service.js");
const { getPlatformError, listPlatformErrors, updatePlatformError } = await import("./store.js");
const { platformErrorPushInput } = await import("../push/platform-error-events.js");

const SUMMARY_A = "preview.start: сборка падает с кодом 500 на https://pv.example/one";
const SUMMARY_B = "preview.start: сборка падает с кодом 502 на https://pv.example/two";

test("секреты вычищаются из текста отчёта, а отпечаток не зависит от id, чисел и URL", () => {
  const raw = [
    "Authorization: Bearer abcdefghijklmnop",
    "DATABASE_URL=postgres://user:supersecret@db.example.com/app",
    '{"password":"hunter2","apiKey":"sk-1234567890abcdef"}',
    "mail user@example.com token=ghp_1234567890abcdefghij",
  ].join("\n");
  const redacted = redactSensitiveText(raw);
  assert.doesNotMatch(redacted, /abcdefghijklmnop|supersecret|hunter2|sk-1234567890abcdef|ghp_1234567890abcdefghij|user@example\.com/);
  assert.match(redacted, /\[скрыто\]/);
  assert.match(redacted, /\[email\]/);
  assert.match(redacted, /Authorization/);

  const first = platformErrorFingerprint({ area: "preview", tool: "preview.start", summary: SUMMARY_A });
  const second = platformErrorFingerprint({ area: "preview", tool: "preview.start", summary: SUMMARY_B });
  const otherArea = platformErrorFingerprint({ area: "browser", tool: "preview.start", summary: SUMMARY_A });
  assert.equal(first, second);
  assert.notEqual(first, otherArea);
  assert.match(first, /^[0-9a-f]{64}$/);
});

const base = Date.now();
let groupId = "";

test("одинаковая ошибка дедуплицируется, сохраняет оба случая и очищает секреты", async () => {
  const first = await reportPlatformError({
    source: "agent",
    area: "preview",
    tool: "preview.start",
    summary: SUMMARY_A,
    expected: "Предпросмотр запускается и отдаёт страницу",
    actual: "HTTP 500 Authorization: Bearer supersecret12345",
    workaround: "проверяю preview.logs",
    userId: "user-1",
    projectId: "proj-1",
    conversationId: "conv-1",
    runId: "run-1",
    severity: "degraded",
    now: new Date(base - 3 * 60 * 60 * 1000),
  });
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  assert.equal(first.reopened, false);
  assert.equal(first.occurrences, 1);
  assert.ok(first.id);
  groupId = first.id;

  const second = await reportPlatformError({
    source: "agent",
    area: "preview",
    tool: "preview.start",
    summary: SUMMARY_B,
    expected: "Предпросмотр запускается и отдаёт страницу",
    actual: "HTTP 502: gateway error, cookie: sessionid=topsecret",
    workaround: "пробую повторный запуск",
    userId: "user-2",
    projectId: "proj-2",
    conversationId: "conv-2",
    runId: "run-2",
    severity: "blocker",
    now: new Date(base - 2 * 60 * 60 * 1000),
  });
  assert.equal(second.ok, true);
  assert.equal(second.id, groupId);
  assert.equal(second.created, false);
  assert.equal(second.deduplicated, true);
  assert.equal(second.occurrences, 2);

  const detail = await getPlatformError(groupId);
  assert.ok(detail);
  assert.equal(detail.item.occurrences, 2);
  assert.equal(detail.item.affectedUsers, 2);
  assert.equal(detail.item.affectedProjects, 2);
  assert.equal(detail.item.severity, "blocker", "более серьёзная оценка сохраняется");
  assert.equal(detail.item.area, "preview");
  assert.equal(detail.item.tool, "preview.start");
  assert.equal(detail.item.source, "agent");
  assert.equal(detail.item.workaround, "пробую повторный запуск");
  assert.equal(detail.item.firstSeenAt, new Date(base - 3 * 60 * 60 * 1000).toISOString());
  assert.equal(detail.item.lastSeenAt, new Date(base - 2 * 60 * 60 * 1000).toISOString());
  assert.equal(detail.occurrencesTotal, 2);
  assert.equal(detail.occurrences.length, 2);
  assert.equal(detail.occurrences[0]?.userId, "user-2", "последний случай идёт первым");
  assert.ok(detail.occurrences.every(item => item.errorId === groupId));
  assert.doesNotMatch(JSON.stringify(detail), /supersecret12345|sessionid=topsecret|topsecret/);
  assert.match(detail.occurrences[1]?.message ?? "", /\[скрыто\]/);
});

test("исправленная ошибка открывается при повторе, игнорируемая остаётся игнорируемой", async () => {
  const resolved = await updatePlatformError(groupId, {
    status: "resolved",
    note: "исправлено в выкатке 42",
    now: new Date(base - 90 * 60 * 1000),
  });
  assert.equal(resolved?.item.status, "resolved");
  assert.equal(resolved?.item.adminNote, "исправлено в выкатке 42");
  assert.equal(resolved?.item.resolvedAt, new Date(base - 90 * 60 * 1000).toISOString());

  const active = await listPlatformErrors({ status: "active" });
  assert.ok(!active.items.some(item => item.id === groupId), "исправленная ошибка не в активных");
  const resolvedList = await listPlatformErrors({ status: "resolved" });
  assert.ok(resolvedList.items.some(item => item.id === groupId));

  const again = await reportPlatformError({
    source: "agent",
    area: "preview",
    tool: "preview.start",
    summary: SUMMARY_A,
    expected: "Предпросмотр запускается и отдаёт страницу",
    actual: "HTTP 500 снова",
    workaround: "пробую ещё раз",
    userId: "user-3",
    projectId: "proj-3",
    conversationId: "conv-3",
    runId: "run-3",
    now: new Date(base - 30 * 60 * 1000),
  });
  assert.equal(again.id, groupId);
  assert.equal(again.reopened, true);
  assert.equal(again.occurrences, 3);
  const reopened = await getPlatformError(groupId);
  assert.equal(reopened?.item.status, "open");
  assert.equal(reopened?.item.resolvedAt, "");
  assert.equal(reopened?.item.adminNote, "исправлено в выкатке 42", "заметка администратора переживает повтор");
  assert.equal(reopened?.item.affectedUsers, 3);

  await updatePlatformError(groupId, { status: "ignored", now: new Date(base - 20 * 60 * 1000) });
  const ignoredAgain = await reportPlatformError({
    source: "agent",
    area: "preview",
    tool: "preview.start",
    summary: SUMMARY_B,
    expected: "Предпросмотр запускается и отдаёт страницу",
    actual: "HTTP 500 в четвёртый раз",
    workaround: "проверяю preview.logs",
    userId: "user-4",
    projectId: "proj-4",
    conversationId: "conv-4",
    runId: "run-4",
    now: new Date(base - 10 * 60 * 1000),
  });
  assert.equal(ignoredAgain.id, groupId);
  assert.equal(ignoredAgain.reopened, false);
  assert.equal(ignoredAgain.occurrences, 4);
  const ignored = await getPlatformError(groupId);
  assert.equal(ignored?.item.status, "ignored");
  assert.equal(ignored?.item.affectedUsers, 4);
});

test("список фильтрует по статусу, области, источнику, поиску и давности", async () => {
  const auto = await reportPlatformError({
    source: "auto",
    area: "browser",
    tool: "browser.runtime",
    summary: "browser.runtime: Chromium завершился с кодом 137",
    actual: "internal_error: chromium unavailable",
    userId: "user-auto-1",
    projectId: "proj-auto-1",
    now: new Date(base - 5 * 1000),
  });
  assert.equal(auto.ok, true);
  const old = await reportPlatformError({
    source: "agent",
    area: "hosting",
    tool: "hosting.publish",
    summary: "hosting.publish: старый сбой публикации",
    actual: "HTTP 500",
    userId: "user-old-1",
    projectId: "proj-old-1",
    now: new Date(base - 40 * 24 * 60 * 60 * 1000),
  });
  assert.equal(old.ok, true);

  const all = await listPlatformErrors({ status: "all", limit: 50 });
  assert.equal(all.total, 3);
  assert.equal(all.summary.total, 3);
  assert.equal(all.summary.open, 2, "открыты автоматическая и старая ошибки");
  assert.equal(all.summary.ignored, 1);
  assert.equal(all.summary.active, 2);
  assert.equal(all.summary.resolved, 0);
  assert.equal(all.summary.autoCaptured, 1);
  assert.equal(all.summary.affectedUsers, 6);

  const autoOnly = await listPlatformErrors({ status: "all", source: "auto" });
  assert.deepEqual(autoOnly.items.map(item => item.id), [auto.id]);
  assert.equal(autoOnly.items[0]?.source, "auto");
  assert.equal(autoOnly.items[0]?.area, "browser");
  assert.equal(autoOnly.total, 1, "total считается по фильтру, а summary — по всем группам");

  const browserOnly = await listPlatformErrors({ status: "all", area: "browser" });
  assert.deepEqual(browserOnly.items.map(item => item.id), [auto.id]);
  const search = await listPlatformErrors({ status: "all", query: "chromium" });
  assert.deepEqual(search.items.map(item => item.id), [auto.id]);

  const recent = await listPlatformErrors({ status: "all", days: 7 });
  assert.ok(recent.items.some(item => item.id === auto.id));
  assert.ok(!recent.items.some(item => item.id === old.id), "старая ошибка не попадает в окно 7 дней");

  const byOccurrences = await listPlatformErrors({ status: "all", sort: "occurrences" });
  assert.equal(byOccurrences.items[0]?.id, groupId, "самая частая группа идёт первой");
  const byFirstSeen = await listPlatformErrors({ status: "all", sort: "first_seen" });
  assert.equal(byFirstSeen.items[0]?.id, auto.id, "сортировка по первому появлению: новые сверху");
  const paged = await listPlatformErrors({ status: "all", limit: 1, offset: 1 });
  assert.equal(paged.total, 3);
  assert.equal(paged.items.length, 1);
});

test("push описывает новую или вернувшуюся ошибку и не содержит пользовательских данных", () => {
  const fresh = platformErrorPushInput({ id: "err-1", title: "preview.start: HTTP 500", area: "preview", severity: "blocker" });
  assert.equal(fresh.topic, "incidents");
  assert.equal(fresh.event, "platform.error.reported");
  assert.equal(fresh.title, "Ошибка платформы");
  assert.equal(fresh.route, "/failures");
  assert.equal(fresh.key, "platform.error:err-1");
  assert.match(fresh.body, /Предпросмотр/);
  assert.match(fresh.body, /Блокирует работу/);
  const reopened = platformErrorPushInput({ id: "err-1", title: "preview.start: HTTP 500", area: "preview", severity: "blocker", reopened: true });
  assert.equal(reopened.event, "platform.error.reopened");
  assert.equal(reopened.title, "Ошибка платформы вернулась");
});
