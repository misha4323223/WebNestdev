import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const key = "0123456789abcdef".repeat(4);
const previousKey = process.env.WEBNESTDEV_ENCRYPTION_KEY;
const previousTtl = process.env.WS_TICKET_TTL_MS;
process.env.WEBNESTDEV_ENCRYPTION_KEY = key;
const dataRoot = await mkdtemp(path.join(tmpdir(), "wnd-ws-ticket-"));
process.env.WEBNESTDEV_DATA_DIR = dataRoot;

const { mintWsTicket, verifyWsTicket, wsTicketTtlMs } = await import("./ws-ticket.js");
const { encryptSecret } = await import("../storage/secret-crypto.js");

after(async () => {
  if (previousKey === undefined) delete process.env.WEBNESTDEV_ENCRYPTION_KEY;
  else process.env.WEBNESTDEV_ENCRYPTION_KEY = previousKey;
  if (previousTtl === undefined) delete process.env.WS_TICKET_TTL_MS;
  else process.env.WS_TICKET_TTL_MS = previousTtl;
  await rm(dataRoot, { recursive: true, force: true });
});

test("тикет WS принимается только для своего пользователя и до срока", () => {
  const now = 1_800_000_000_000;
  const ticket = mintWsTicket("user-1", now);
  assert.equal(verifyWsTicket(ticket, "user-1", now), true);
  assert.equal(verifyWsTicket(ticket, "user-2", now), false, "чужой пользователь не проходит");
  assert.equal(verifyWsTicket(ticket, "user-1", now + wsTicketTtlMs() + 1), false, "срок истёк");
  assert.equal(verifyWsTicket("", "user-1", now), false);
  assert.equal(verifyWsTicket("plain-user-1", "user-1", now), false, "незашифрованная строка не тикет");
  assert.equal(verifyWsTicket(ticket.slice(0, -2) + (ticket.endsWith("AA") ? "BB" : "AA"), "user-1", now), false);
});

test("чужой зашифрованный payload без назначения ws не подходит", () => {
  const now = 1_800_000_000_000;
  const foreign = encryptSecret(JSON.stringify({ projectId: "p1", expiresAt: now + 60_000 }));
  assert.equal(verifyWsTicket(foreign, "p1", now), false);
});

test("срок тикета настраивается через WS_TICKET_TTL_MS", () => {
  assert.equal(wsTicketTtlMs(), 120_000);
  process.env.WS_TICKET_TTL_MS = "5000";
  assert.equal(wsTicketTtlMs(), 5000);
  process.env.WS_TICKET_TTL_MS = "0";
  assert.equal(wsTicketTtlMs(), 120_000);
});
