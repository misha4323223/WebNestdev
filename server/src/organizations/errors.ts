/** Ошибка биллинга компании с HTTP-статусом и машинным кодом для интерфейса. */
export class BillingError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) {
    super(message);
    this.name = "BillingError";
  }
}
