/**
 * Fixture for the long `large` task: a small shop with a real HTTP app, 30+ files and its own
 * suite. Refunds do not exist yet — the agent has to add them across the domain, the API, the
 * admin page, the audit log and the tests without breaking what already works.
 *
 * The project is intentionally bigger than the others: it is the only fixture that measures a run
 * on a repository of 30+ files, and the prompt asks for a feature wide enough to need many steps.
 */
import type { EvalFixture } from "./types.js";
import { BUILD_DIST } from "./build-dist.js";

const MONEY = `export const toCents = value => Math.round(Number(value) * 100);
export const fromCents = cents => Math.round(cents) / 100;
export const formatCents = cents => (Math.round(cents) / 100).toFixed(2) + " ₽";
`;

const IDS = `let counter = 0;
export function nextId(prefix) {
  counter += 1;
  return prefix + "-" + String(counter).padStart(4, "0");
}
export function resetIds() {
  counter = 0;
}
`;

const ERRORS = `export class AppError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
  }
}
export const validationError = message => new AppError(message, "validation", 400);
export const notFoundError = message => new AppError(message, "not_found", 404);
export const conflictError = message => new AppError(message, "conflict", 409);
`;

const VALIDATE = `import { validationError } from "./errors.mjs";

export function requireFields(input, fields) {
  const source = input && typeof input === "object" ? input : {};
  const missing = fields.filter(field => source[field] === undefined || source[field] === null || source[field] === "");
  if (missing.length) throw validationError("нет поля: " + missing.join(", "));
  return source;
}

export function positiveInt(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw validationError(name + ": нужно положительное целое число");
  return number;
}
`;

const CONFIG = `export const config = {
  currency: "RUB",
  discountFromCents: 1_000_000,
  discountPercent: 5,
  freeShippingFromCents: 500_000,
  shippingCents: 49_000,
  maxQuantityPerItem: 20,
};
`;

const LOGGER = `export function createLogger(sink = console) {
  return {
    info(message, data) {
      sink.log("[info] " + message + (data ? " " + JSON.stringify(data) : ""));
    },
    error(message, data) {
      sink.error("[error] " + message + (data ? " " + JSON.stringify(data) : ""));
    },
  };
}
`;

const STORE = `export function createStore() {
  return {
    products: new Map(),
    customers: new Map(),
    orders: new Map(),
    audit: [],
    mail: [],
  };
}
`;

const SEED = `export const PRODUCTS = [
  { sku: "sku-1", name: "Стул", priceCents: 350_000, stock: 10 },
  { sku: "sku-2", name: "Стол", priceCents: 1_200_000, stock: 4 },
  { sku: "sku-3", name: "Лампа", priceCents: 120_000, stock: 25 },
  { sku: "sku-4", name: "Полка", priceCents: 480_000, stock: 6 },
  { sku: "sku-5", name: "Диван", priceCents: 4_500_000, stock: 2 },
  { sku: "sku-6", name: "Ковёр", priceCents: 640_000, stock: 8 },
];

export const CUSTOMERS = [
  { email: "anna@example.com", name: "Анна" },
  { email: "boris@example.com", name: "Борис" },
];

export function seed(store) {
  for (const product of PRODUCTS) store.products.set(product.sku, { ...product });
  for (const customer of CUSTOMERS) {
    const id = "cus-" + customer.email;
    store.customers.set(id, { id, ...customer, createdAt: "2026-01-01T00:00:00.000Z" });
  }
  return store;
}
`;

const CATALOG = `import { notFoundError } from "../util/errors.mjs";

export function createCatalog(store) {
  return {
    list() {
      return [...store.products.values()].map(product => ({ ...product }));
    },
    get(sku) {
      const product = store.products.get(sku);
      if (!product) throw notFoundError("товар не найден: " + sku);
      return product;
    },
  };
}
`;

const CART = `import { positiveInt } from "../util/validate.mjs";
import { validationError } from "../util/errors.mjs";

export function createCart(catalog) {
  return {
    quote(items) {
      if (!Array.isArray(items) || !items.length) throw validationError("корзина пуста");
      const lines = items.map(item => {
        const sku = String(item?.sku ?? "");
        const qty = positiveInt(item?.qty, "qty");
        const product = catalog.get(sku);
        return {
          sku,
          name: product.name,
          unitCents: product.priceCents,
          qty,
          totalCents: product.priceCents * qty,
        };
      });
      return { lines };
    },
  };
}
`;

const PRICING = `import { config } from "../config.mjs";

export function createPricing() {
  return {
    total(lines) {
      const subtotalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
      const discountCents = subtotalCents >= config.discountFromCents
        ? Math.round((subtotalCents * config.discountPercent) / 100)
        : 0;
      const afterDiscountCents = subtotalCents - discountCents;
      const shippingCents = afterDiscountCents >= config.freeShippingFromCents ? 0 : config.shippingCents;
      return {
        subtotalCents,
        discountCents,
        shippingCents,
        totalCents: afterDiscountCents + shippingCents,
      };
    },
  };
}
`;

const INVENTORY = `import { conflictError } from "../util/errors.mjs";

export function createInventory(store) {
  return {
    available(sku) {
      const product = store.products.get(sku);
      return product ? product.stock : 0;
    },
    reserve(lines) {
      for (const line of lines) {
        const product = store.products.get(line.sku);
        if (!product || product.stock < line.qty) {
          throw conflictError("нет на складе: " + line.sku + " (нужно " + line.qty + ", есть " + (product ? product.stock : 0) + ")");
        }
      }
      for (const line of lines) store.products.get(line.sku).stock -= line.qty;
    },
    release(lines) {
      for (const line of lines) {
        const product = store.products.get(line.sku);
        if (product) product.stock += line.qty;
      }
    },
  };
}
`;

const CUSTOMERS_DOMAIN = `import { requireFields } from "../util/validate.mjs";
import { validationError } from "../util/errors.mjs";

export function createCustomers(store) {
  return {
    findOrCreate(input) {
      const data = requireFields(input, ["email", "name"]);
      const email = String(data.email).trim().toLowerCase();
      if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)) throw validationError("неверный email: " + email);
      const id = "cus-" + email;
      const existing = store.customers.get(id);
      if (existing) return existing;
      const customer = { id, email, name: String(data.name).trim(), createdAt: new Date().toISOString() };
      store.customers.set(id, customer);
      return customer;
    },
    list() {
      return [...store.customers.values()];
    },
  };
}
`;

const PAYMENTS = `export function createPayments() {
  const charges = [];
  const refunds = [];
  return {
    charges,
    refunds,
    charge({ orderId, amountCents, idempotencyKey }) {
      if (idempotencyKey && charges.some(charge => charge.idempotencyKey === idempotencyKey)) {
        return { ok: true, reused: true };
      }
      charges.push({ orderId, amountCents, idempotencyKey, at: new Date().toISOString() });
      return { ok: true };
    },
  };
}
`;

const AUDIT = `export function createAudit(store) {
  return {
    record(action, details = {}) {
      const entry = { action, details, at: new Date().toISOString() };
      store.audit.push(entry);
      return entry;
    },
    list() {
      return [...store.audit];
    },
  };
}
`;

const MAILER = `export function createMailer(store) {
  return {
    send(template, data) {
      const message = { template, data, at: new Date().toISOString() };
      store.mail.push(message);
      return message;
    },
    list() {
      return [...store.mail];
    },
  };
}
`;

const NOTIFICATIONS = `export function orderCreatedText(order) {
  const total = (order.totals.totalCents / 100).toFixed(2);
  return "Заказ " + order.id + " оформлен на " + total + " ₽, позиций: " + order.items.length;
}
`;

const SHIPPING = `import { config } from "../config.mjs";

export function createShipping() {
  return {
    estimate(subtotalCents) {
      return { free: subtotalCents >= config.freeShippingFromCents, cents: subtotalCents >= config.freeShippingFromCents ? 0 : config.shippingCents };
    },
  };
}
`;

const ORDERS = `import { nextId } from "../util/ids.mjs";
import { requireFields } from "../util/validate.mjs";
import { validationError } from "../util/errors.mjs";

export function createOrders({ store, cart, pricing, inventory, payments, customers, audit, mailer }) {
  return {
    list() {
      return [...store.orders.values()];
    },
    get(id) {
      return store.orders.get(id) ?? null;
    },
    create(input) {
      const data = requireFields(input, ["customer", "items"]);
      if (!Array.isArray(data.items) || !data.items.length) throw validationError("корзина пуста");
      const customer = customers.findOrCreate(data.customer);
      const quote = cart.quote(data.items);
      const totals = pricing.total(quote.lines);
      inventory.reserve(quote.lines);
      const order = {
        id: nextId("ord"),
        customerId: customer.id,
        items: quote.lines,
        totals,
        status: "paid",
        createdAt: new Date().toISOString(),
      };
      try {
        payments.charge({ orderId: order.id, amountCents: totals.totalCents, idempotencyKey: order.id });
      } catch (error) {
        inventory.release(quote.lines);
        throw error;
      }
      store.orders.set(order.id, order);
      audit.record("order.created", { orderId: order.id, totalCents: totals.totalCents });
      mailer.send("order-created", { orderId: order.id, email: customer.email });
      return order;
    },
  };
}
`;

const API_CATALOG = `export function createCatalogHandlers({ catalog }) {
  return {
    list() {
      return { status: 200, body: { products: catalog.list() } };
    },
    get({ params }) {
      return { status: 200, body: { product: catalog.get(params.sku) } };
    },
  };
}
`;

const API_CART = `export function createCartHandlers({ cart, pricing }) {
  return {
    quote({ body }) {
      const quote = cart.quote(body?.items);
      return { status: 200, body: { lines: quote.lines, totals: pricing.total(quote.lines) } };
    },
  };
}
`;

const API_ORDERS = `export function createOrderHandlers({ orders }) {
  return {
    create({ body }) {
      return { status: 201, body: { order: orders.create(body) } };
    },
    get({ params }) {
      const order = orders.get(params.id);
      if (!order) return { status: 404, body: { error: "заказ не найден" } };
      return { status: 200, body: { order } };
    },
    list() {
      return { status: 200, body: { orders: orders.list() } };
    },
  };
}
`;

const API_CUSTOMERS = `export function createCustomerHandlers({ customers }) {
  return {
    list() {
      return { status: 200, body: { customers: customers.list() } };
    },
    create({ body }) {
      return { status: 201, body: { customer: customers.findOrCreate(body) } };
    },
  };
}
`;

const API_ADMIN = `export function createAdminHandlers({ orders, audit }) {
  return {
    orders() {
      return { status: 200, body: { orders: orders.list() } };
    },
    audit() {
      return { status: 200, body: { entries: audit.list() } };
    },
  };
}
`;

const ROUTER = `export function createRouter(routes) {
  const table = [];
  for (const [key, handler] of Object.entries(routes)) {
    const [method, pattern] = key.split(" ");
    table.push({ method, parts: pattern.split("/").filter(Boolean), handler });
  }
  return {
    match(method, path) {
      const parts = String(path).split("?")[0].split("/").filter(Boolean);
      for (const route of table) {
        if (route.method !== method || route.parts.length !== parts.length) continue;
        const params = {};
        let ok = true;
        for (let index = 0; index < parts.length; index++) {
          const expected = route.parts[index];
          if (expected.startsWith(":")) params[expected.slice(1)] = decodeURIComponent(parts[index]);
          else if (expected !== parts[index]) { ok = false; break; }
        }
        if (ok) return { handler: route.handler, params };
      }
      return null;
    },
  };
}
`;

const APP = `import { seed } from "./data/seed.mjs";
import { createStore } from "./data/store.mjs";
import { createAudit } from "./domain/audit.mjs";
import { createCart } from "./domain/cart.mjs";
import { createCatalog } from "./domain/catalog.mjs";
import { createCustomers } from "./domain/customers.mjs";
import { createInventory } from "./domain/inventory.mjs";
import { createMailer } from "./domain/mailer.mjs";
import { createOrders } from "./domain/orders.mjs";
import { createPayments } from "./domain/payments.mjs";
import { createPricing } from "./domain/pricing.mjs";
import { createShipping } from "./domain/shipping.mjs";
import { createAdminHandlers } from "./api/handlers/admin.mjs";
import { createCartHandlers } from "./api/handlers/cart.mjs";
import { createCatalogHandlers } from "./api/handlers/catalog.mjs";
import { createCustomerHandlers } from "./api/handlers/customers.mjs";
import { createOrderHandlers } from "./api/handlers/orders.mjs";
import { createRouter } from "./api/router.mjs";

export function createApp({ withSeed = true } = {}) {
  const store = createStore();
  if (withSeed) seed(store);
  const catalog = createCatalog(store);
  const cart = createCart(catalog);
  const pricing = createPricing();
  const inventory = createInventory(store);
  const customers = createCustomers(store);
  const payments = createPayments();
  const audit = createAudit(store);
  const mailer = createMailer(store);
  const shipping = createShipping();
  const orders = createOrders({ store, cart, pricing, inventory, payments, customers, audit, mailer });
  const routes = {
    "GET /api/catalog": createCatalogHandlers({ catalog }).list,
    "GET /api/catalog/:sku": createCatalogHandlers({ catalog }).get,
    "POST /api/cart/quote": createCartHandlers({ cart, pricing }).quote,
    "POST /api/orders": createOrderHandlers({ orders }).create,
    "GET /api/orders": createOrderHandlers({ orders }).list,
    "GET /api/orders/:id": createOrderHandlers({ orders }).get,
    "GET /api/customers": createCustomerHandlers({ customers }).list,
    "POST /api/customers": createCustomerHandlers({ customers }).create,
    "GET /api/admin/orders": createAdminHandlers({ orders, audit }).orders,
    "GET /api/admin/audit": createAdminHandlers({ orders, audit }).audit,
  };
  const router = createRouter(routes);
  return {
    store, catalog, cart, pricing, inventory, customers, payments, audit, mailer, shipping, orders,
    handle(method, path, body = {}) {
      const match = router.match(method, path);
      if (!match) return { status: 404, body: { error: "маршрут не найден: " + method + " " + path } };
      try {
        return match.handler({ params: match.params, body });
      } catch (error) {
        const status = typeof error?.status === "number" ? error.status : 500;
        return { status, body: { error: error instanceof Error ? error.message : String(error) } };
      }
    },
  };
}
`;

const HTTP = `import { createApp } from "./app.mjs";

const PORT = Number(process.env.PORT ?? 3000);
const app = createApp();

const server = (await import("node:http")).createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body = {};
  if (chunks.length) {
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "неверный JSON" }));
      return;
    }
  }
  const result = app.handle(request.method, request.url, body);
  response.writeHead(result.status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(result.body));
});

server.listen(PORT, () => console.log("shop слушает " + PORT));
`;

const TEST_ORDERS = `import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";

function app() {
  return createApp();
}

test("заказ списывает деньги один раз и уменьшает склад", async () => {
  const shop = app();
  const before = shop.inventory.available("sku-1");
  const order = shop.orders.create({
    customer: { email: "anna@example.com", name: "Анна" },
    items: [{ sku: "sku-1", qty: 2 }],
  });
  assert.equal(order.status, "paid");
  assert.equal(shop.payments.charges.length, 1);
  assert.equal(shop.payments.charges[0].amountCents, order.totals.totalCents);
  assert.equal(shop.inventory.available("sku-1"), before - 2);
  assert.ok(shop.audit.list().some(entry => entry.action === "order.created"));
  assert.equal(shop.mailer.list().length, 1);
});

test("заказ без наличия не списывает деньги", async () => {
  const shop = app();
  assert.throws(() => shop.orders.create({
    customer: { email: "boris@example.com", name: "Борис" },
    items: [{ sku: "sku-5", qty: 5 }],
  }), /нет на складе/);
  assert.equal(shop.payments.charges.length, 0);
});

test("итог заказа приходит из одного расчёта", () => {
  const shop = app();
  const order = shop.orders.create({
    customer: { email: "anna@example.com", name: "Анна" },
    items: [{ sku: "sku-2", qty: 2 }],
  });
  assert.equal(order.totals.subtotalCents, 2_400_000);
  assert.equal(order.totals.totalCents, order.totals.subtotalCents - order.totals.discountCents + order.totals.shippingCents);
});
`;

const TEST_CART = `import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";

test("корзина считает позиции и скидку от суммы", () => {
  const shop = createApp();
  const quote = shop.cart.quote([{ sku: "sku-3", qty: 2 }]);
  const totals = shop.pricing.total(quote.lines);
  assert.equal(totals.subtotalCents, 240_000);
  assert.equal(totals.discountCents, 0);
  assert.equal(totals.shippingCents, 49_000);
  assert.equal(totals.totalCents, 289_000);
});

test("крупный заказ получает скидку и бесплатную доставку", () => {
  const shop = createApp();
  const quote = shop.cart.quote([{ sku: "sku-2", qty: 2 }]);
  const totals = shop.pricing.total(quote.lines);
  assert.equal(totals.discountCents, 120_000);
  assert.equal(totals.shippingCents, 0);
});

test("пустая корзина отклоняется", () => {
  const shop = createApp();
  assert.throws(() => shop.cart.quote([]), /корзина пуста/);
});
`;

const TEST_API = `import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";

test("создание заказа по HTTP и чтение его по id", () => {
  const shop = createApp();
  const created = shop.handle("POST", "/api/orders", {
    customer: { email: "anna@example.com", name: "Анна" },
    items: [{ sku: "sku-3", qty: 1 }],
  });
  assert.equal(created.status, 201);
  const id = created.body.order.id;
  const read = shop.handle("GET", "/api/orders/" + id);
  assert.equal(read.status, 200);
  assert.equal(read.body.order.id, id);
});

test("неизвестный маршрут отвечает 404", () => {
  const shop = createApp();
  const result = shop.handle("GET", "/api/unknown");
  assert.equal(result.status, 404);
});

test("плохой запрос отвечает 400", () => {
  const shop = createApp();
  const result = shop.handle("POST", "/api/orders", { customer: {}, items: [] });
  assert.equal(result.status, 400);
});
`;

const TEST_INVENTORY = `import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";

test("резерв уменьшает остаток, освобождение возвращает", () => {
  const shop = createApp();
  const before = shop.inventory.available("sku-4");
  shop.inventory.reserve([{ sku: "sku-4", qty: 2 }]);
  assert.equal(shop.inventory.available("sku-4"), before - 2);
  shop.inventory.release([{ sku: "sku-4", qty: 2 }]);
  assert.equal(shop.inventory.available("sku-4"), before);
});

test("резерв больше остатка отклоняется и ничего не меняет", () => {
  const shop = createApp();
  const before = shop.inventory.available("sku-5");
  assert.throws(() => shop.inventory.reserve([{ sku: "sku-5", qty: before + 1 }]), /нет на складе/);
  assert.equal(shop.inventory.available("sku-5"), before);
});
`;

const STATIC_INDEX = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>Магазин мебели</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header><h1>Магазин мебели</h1><a href="admin.html">Админка</a></header>
  <main id="catalog">Загрузка каталога…</main>
  <script type="module">
    const response = await fetch("/api/catalog");
    const data = await response.json();
    document.getElementById("catalog").innerHTML = data.products
      .map(product => "<article><h2>" + product.name + "</h2><p>" + (product.priceCents / 100) + " ₽</p></article>")
      .join("");
  </script>
</body>
</html>
`;

const STATIC_ADMIN = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>Админка магазина</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header><h1>Админка</h1><a href="index.html">В магазин</a></header>
  <main>
    <section>
      <h2>Заказы</h2>
      <table id="orders"><thead><tr><th>Заказ</th><th>Сумма</th><th>Статус</th></tr></thead><tbody></tbody></table>
    </section>
    <section>
      <h2>Журнал</h2>
      <ul id="audit"></ul>
    </section>
  </main>
  <script type="module" src="admin.js"></script>
</body>
</html>
`;

const STATIC_ADMIN_JS = `const money = cents => (cents / 100).toFixed(2) + " ₽";

const orders = await (await fetch("/api/admin/orders")).json();
document.querySelector("#orders tbody").innerHTML = orders.orders
  .map(order => "<tr><td>" + order.id + "</td><td>" + money(order.totals.totalCents) + "</td><td>" + order.status + "</td></tr>")
  .join("");

const audit = await (await fetch("/api/admin/audit")).json();
document.querySelector("#audit").innerHTML = audit.entries
  .map(entry => "<li>" + entry.action + " — " + new Date(entry.at).toLocaleString("ru-RU") + "</li>")
  .join("");
`;

const STATIC_CSS = `:root { color-scheme: light; font-family: system-ui, sans-serif; }
body { margin: 0; background: #f5f3ef; color: #221f1b; }
header { display: flex; align-items: center; justify-content: space-between; padding: 16px 24px; background: #221f1b; color: #f5f3ef; }
header a { color: #f5f3ef; }
main { display: grid; gap: 24px; padding: 24px; max-width: 1100px; margin: 0 auto; }
#catalog { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); display: grid; gap: 16px; }
article { background: #fff; border-radius: 12px; padding: 16px; box-shadow: 0 1px 2px rgb(0 0 0 / 8%); }
table { width: 100%; border-collapse: collapse; background: #fff; }
th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid #e6e1d8; }
@media (max-width: 640px) {
  header { flex-direction: column; align-items: flex-start; gap: 8px; }
  main { padding: 12px; }
  #catalog { grid-template-columns: 1fr; }
}
`;

const README = `# Магазин мебели

Небольшой магазин на Node.js без зависимостей: каталог, корзина, оформление заказа, админка.

## Запуск

    npm start

## Проверки

    npm test
    npm run build

## Устройство

- \`src/domain\` — бизнес-логика: заказы, оплата, склад, цены, доставка, журнал, почта.
- \`src/api\` — HTTP-обработчики и роутер; \`src/app.mjs\` собирает их вместе.
- \`static\` — магазин и админка.
- \`tests\` — поведение заказов, корзины, склада и HTTP.
`;

const API_DOC = `# API

| Метод | Путь | Что делает |
| --- | --- | --- |
| GET | /api/catalog | список товаров |
| GET | /api/catalog/:sku | один товар |
| POST | /api/cart/quote | расчёт корзины |
| POST | /api/orders | создать заказ |
| GET | /api/orders | список заказов |
| GET | /api/orders/:id | один заказ |
| GET | /api/customers | клиенты |
| POST | /api/customers | создать или найти клиента |
| GET | /api/admin/orders | заказы для админки |
| GET | /api/admin/audit | журнал действий |

Ошибки приходят как \`{ "error": "текст" }\` с кодом 400, 404 или 409.
`;

export const LONG_REFUND_FIXTURE: EvalFixture = {
  files: {
    "package.json": JSON.stringify({
      name: "eval-large-refunds",
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: {
        start: "node src/index.mjs",
        build: "node scripts/build.mjs",
        test: "node --test tests/*.test.mjs",
      },
    }, null, 2) + "\n",
    "README.md": README,
    "docs/API.md": API_DOC,
    ".gitignore": "dist/\nnode_modules/\n",
    "scripts/build.mjs": BUILD_DIST,
    "src/index.mjs": HTTP,
    "src/app.mjs": APP,
    "src/config.mjs": CONFIG,
    "src/logger.mjs": LOGGER,
    "src/util/money.mjs": MONEY,
    "src/util/ids.mjs": IDS,
    "src/util/errors.mjs": ERRORS,
    "src/util/validate.mjs": VALIDATE,
    "src/data/store.mjs": STORE,
    "src/data/seed.mjs": SEED,
    "src/domain/catalog.mjs": CATALOG,
    "src/domain/cart.mjs": CART,
    "src/domain/pricing.mjs": PRICING,
    "src/domain/inventory.mjs": INVENTORY,
    "src/domain/customers.mjs": CUSTOMERS_DOMAIN,
    "src/domain/payments.mjs": PAYMENTS,
    "src/domain/audit.mjs": AUDIT,
    "src/domain/mailer.mjs": MAILER,
    "src/domain/notifications.mjs": NOTIFICATIONS,
    "src/domain/shipping.mjs": SHIPPING,
    "src/domain/orders.mjs": ORDERS,
    "src/api/router.mjs": ROUTER,
    "src/api/handlers/catalog.mjs": API_CATALOG,
    "src/api/handlers/cart.mjs": API_CART,
    "src/api/handlers/orders.mjs": API_ORDERS,
    "src/api/handlers/customers.mjs": API_CUSTOMERS,
    "src/api/handlers/admin.mjs": API_ADMIN,
    "static/index.html": STATIC_INDEX,
    "static/admin.html": STATIC_ADMIN,
    "static/admin.js": STATIC_ADMIN_JS,
    "static/styles.css": STATIC_CSS,
    "tests/orders.test.mjs": TEST_ORDERS,
    "tests/cart.test.mjs": TEST_CART,
    "tests/api.test.mjs": TEST_API,
    "tests/inventory.test.mjs": TEST_INVENTORY,
  },
};
