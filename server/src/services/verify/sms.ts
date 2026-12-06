import { asJson, detail, fail, request, type ServiceVerifyDeps } from "./http.js";

/** SMS.RU: auth/check подтверждает api_id и ничего не отправляет. */
export function parseSmsRu(payload: unknown): string {
  const root = payload as { status?: unknown; status_text?: unknown } | null;
  if (!root || root.status !== "OK") {
    const message = root && typeof root.status_text === "string"
      ? root.status_text
      : root && typeof root.status === "string"
        ? root.status
        : JSON.stringify(payload);
    throw new Error("SMS.RU отклонил api_id: " + detail(message));
  }
  return "SMS.RU · ключ принят";
}

export async function verifySmsRu(fields: Record<string, string>, deps: ServiceVerifyDeps) {
  const url = "https://sms.ru/auth/check?api_id=" + encodeURIComponent(fields.apiId) + "&json=1";
  const response = await request(url, { headers: { Accept: "application/json" } }, "SMS.RU", deps);
  if (!response.ok) throw fail("SMS.RU", response.status, response.text);
  return parseSmsRu(asJson(response.text, "SMS.RU"));
}

/** SMS Aero: метод auth подтверждает пару e-mail + API-ключ. */
export function parseSmsAero(payload: unknown): string {
  const root = payload as { success?: unknown; message?: unknown } | null;
  if (!root || root.success !== true) {
    const message = root && typeof root.message === "string" ? root.message : JSON.stringify(payload);
    throw new Error("SMS Aero отклонил ключ: " + detail(message));
  }
  return "SMS Aero · ключ принят";
}

export async function verifySmsAero(fields: Record<string, string>, deps: ServiceVerifyDeps) {
  const basic = Buffer.from(fields.email + ":" + fields.apiKey, "utf8").toString("base64");
  const response = await request("https://gate.smsaero.ru/v2/auth", {
    headers: { Authorization: "Basic " + basic, Accept: "application/json" },
  }, "SMS Aero", deps);
  if (!response.ok) throw fail("SMS Aero", response.status, response.text);
  return parseSmsAero(asJson(response.text, "SMS Aero"));
}
