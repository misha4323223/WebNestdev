import { decryptSecret, encryptSecret, isEncryptedSecret } from "../storage/secret-crypto.js";

/**
 * Короткоживущий тикет для первого сообщения WebSocket.
 *
 * Cookie сессии браузер прикладывает к рукопожатию сам, поэтому одной проверки Origin мало:
 * это второй барьер от CSWSH. Тикет выпускает только same-origin API по cookie, а страница
 * злого сайта не может прочитать ответ. Внутри — id пользователя, срок и назначение; тикет
 * шифруется общим ключом платформы (`WEBNESTDEV_ENCRYPTION_KEY`), поэтому его проверяет любая
 * нода, включая владельца проекта при owner-routing.
 */
const PURPOSE = "ws";
const DEFAULT_TTL_MS = 120_000;

export function wsTicketTtlMs(): number {
  const raw = Number(process.env.WS_TICKET_TTL_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_TTL_MS;
}

type WsTicketPayload = { purpose: typeof PURPOSE; userId: string; expiresAt: number };

export function mintWsTicket(userId: string, now = Date.now()): string {
  const payload: WsTicketPayload = { purpose: PURPOSE, userId, expiresAt: now + wsTicketTtlMs() };
  return encryptSecret(JSON.stringify(payload));
}

/** Тикет действителен только для того же пользователя и только до срока. */
export function verifyWsTicket(ticket: unknown, userId: string, now = Date.now()): boolean {
  if (typeof ticket !== "string") return false;
  const value = ticket.trim();
  if (!value || value.length > 4096 || !isEncryptedSecret(value)) return false;
  let parsed: Partial<WsTicketPayload>;
  try {
    parsed = JSON.parse(decryptSecret(value)) as Partial<WsTicketPayload>;
  } catch {
    return false;
  }
  return (
    parsed.purpose === PURPOSE &&
    typeof parsed.userId === "string" &&
    parsed.userId === userId &&
    typeof parsed.expiresAt === "number" &&
    parsed.expiresAt > now
  );
}
