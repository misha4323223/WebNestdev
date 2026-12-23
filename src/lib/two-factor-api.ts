import { apiJson } from "./api";

const jsonHeaders = { "content-type": "application/json" };

export type TwoFactorStatus = { enabled: boolean; pending: boolean; recoveryCodesLeft: number; required?: boolean };

export const getTwoFactorStatus = () => apiJson<TwoFactorStatus>("/api/account/2fa");
export const setupTwoFactor = () =>
  apiJson<{ secret: string; otpauthUri: string }>("/api/account/2fa/setup", { method: "POST" });
export const enableTwoFactor = (code: string) =>
  apiJson<{ enabled: boolean; recoveryCodes: string[] }>("/api/account/2fa/enable", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ code }) });
export const disableTwoFactor = (code: string) =>
  apiJson<{ enabled: boolean }>("/api/account/2fa/disable", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ code }) });
