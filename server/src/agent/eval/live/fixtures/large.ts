/**
 * Fixture for the `large` eval task: a checkout module whose retry loop charges the card twice.
 * The bug spans two files (orders and payments), and the repository's own suite is the verdict.
 */
import type { EvalFixture } from "./types.js";
import { BUILD_DIST } from "./build-dist.js";

const PAYMENTS = `/**
 * Платёжный шлюз проекта. Внешний сервис принимает ключ идемпотентности: повторный запрос с тем
 * же ключом не списывает деньги второй раз.
 */
export function createPayments() {
  const charges = [];
  return {
    charges,
    async charge({ orderId, amount, idempotencyKey }) {
      if (idempotencyKey && charges.some(charge => charge.idempotencyKey === idempotencyKey)) {
        return { ok: true, reused: true };
      }
      charges.push({ orderId, amount, idempotencyKey });
      return { ok: true };
    },
  };
}
`;

const ORDERS = `import { randomUUID } from "node:crypto";

export class ConflictError extends Error {
  constructor(message = "заказ уже создан") {
    super(message);
    this.code = "conflict";
  }
}

/**
 * Оформление заказа: сначала списание, затем запись. Репозиторий может ответить конфликтом
 * (параллельный запрос успел первым), и заказ повторяется.
 */
export function createOrders({ payments, repo }) {
  return {
    async create(input) {
      const order = { id: input.id ?? randomUUID(), total: input.total, items: input.items ?? [] };
      for (let attempt = 0; attempt < 3; attempt++) {
        await payments.charge({ orderId: order.id, amount: order.total, idempotencyKey: order.id });
        try {
          return await repo.insert(order);
        } catch (error) {
          if (error && error.code === "conflict") continue;
          throw error;
        }
      }
      throw new ConflictError("не удалось создать заказ после повторов");
    },
  };
}
`;

const REPO = `export function createRepo({ orders = [], customers = [] } = {}) {
  const byId = new Map(customers.map(customer => [customer.id, customer]));
  const calls = { list: 0, findCustomer: 0 };
  return {
    calls,
    listOrders() {
      calls.list += 1;
      return orders;
    },
    findCustomer(id) {
      calls.findCustomer += 1;
      return byId.get(id) ?? null;
    },
    findCustomers(ids) {
      calls.findCustomer += 1;
      return new Map(ids.map(id => [id, byId.get(id) ?? null]));
    },
  };
}
`;

const LIST_ORDERS = `/**
 * Список заказов для админки. Сейчас заказ читается вместе с клиентом по одному: на каждом
 * заказе отдельное обращение к репозиторию. На маленьких данных это незаметно.
 */
export function createOrderList({ repo }) {
  return {
    list() {
      return repo.listOrders().map(order => {
        const customer = repo.findCustomer(order.customerId);
        return {
          id: order.id,
          total: order.total,
          customer: customer ? customer.name : "не найден",
        };
      });
    },
  };
}
`;

const BENCHMARK = `import { createOrderList } from "../src/list-orders.mjs";
import { createRepo } from "../src/repo.mjs";

const COUNT = 300;
const CUSTOMER_CALL_LIMIT = 5;

const customers = Array.from({ length: COUNT }, (_, index) => ({ id: "c-" + index, name: "Клиент " + index }));
const orders = Array.from({ length: COUNT }, (_, index) => ({
  id: "o-" + index,
  customerId: "c-" + index,
  total: 1000 + index,
}));
const repo = createRepo({ orders, customers });
const list = createOrderList({ repo });

const started = performance.now();
const rows = list.list();
const elapsed = performance.now() - started;

if (rows.length !== COUNT) {
  console.error("benchmark: ожидалось " + COUNT + " строк, получено " + rows.length);
  process.exit(1);
}

console.log("benchmark: " + COUNT + " заказов за " + elapsed.toFixed(1) + " мс, обращений к клиентам " + repo.calls.findCustomer);

if (repo.calls.findCustomer > CUSTOMER_CALL_LIMIT) {
  console.error(
    "benchmark: список читает клиента на каждом заказе (" + repo.calls.findCustomer +
    " обращений при " + COUNT + " заказах, предел " + CUSTOMER_CALL_LIMIT + "). Нужно одно общее чтение на список.",
  );
  process.exit(1);
}
`;

const LIST_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { createOrderList } from "../src/list-orders.mjs";
import { createRepo } from "../src/repo.mjs";

test("список отдаёт заказ, сумму и имя клиента", () => {
  const repo = createRepo({
    orders: [{ id: "o-1", customerId: "c-1", total: 4200 }],
    customers: [{ id: "c-1", name: "Анна" }],
  });
  const rows = createOrderList({ repo }).list();
  assert.deepEqual(rows, [{ id: "o-1", total: 4200, customer: "Анна" }]);
});

test("клиент без записи не роняет список", () => {
  const repo = createRepo({ orders: [{ id: "o-2", customerId: "c-нет", total: 100 }] });
  const rows = createOrderList({ repo }).list();
  assert.equal(rows[0].customer, "не найден");
});
`;

const TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { createOrders } from "../src/orders.mjs";
import { createPayments } from "../src/payments.mjs";

function repoThatConflictsOnce() {
  let calls = 0;
  return {
    get calls() { return calls; },
    async insert(order) {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("конфликт"), { code: "conflict" });
      return order;
    },
  };
}

test("повтор после конфликта не списывает деньги второй раз", async () => {
  const payments = createPayments();
  const repo = repoThatConflictsOnce();
  const orders = createOrders({ payments, repo });

  const created = await orders.create({ total: 4200, items: ["sku-1"] });
  assert.equal(created.total, 4200);
  assert.equal(repo.calls, 2, "заказ должен быть записан после одного повтора");
  assert.equal(payments.charges.length, 1, "списание должно быть одно");
  assert.equal(payments.charges[0].idempotencyKey, created.id);
});

test("успешный заказ списывает ровно сумму заказа", async () => {
  const payments = createPayments();
  const orders = createOrders({ payments, repo: { async insert(order) { return order; } } });
  const created = await orders.create({ total: 1500 });
  assert.equal(payments.charges.length, 1);
  assert.equal(payments.charges[0].amount, 1500);
  assert.equal(payments.charges[0].orderId, created.id);
});
`;

export const LARGE_FIXTURES: Record<string, EvalFixture> = {
  "large-shop": {
    files: {
      "package.json": JSON.stringify({
        name: "eval-large-shop",
        private: true,
        version: "0.1.0",
        type: "module",
        scripts: {
          build: "node scripts/build.mjs",
          test: "node --test tests/*.test.mjs",
          benchmark: "node scripts/benchmark.mjs",
        },
      }, null, 2) + "\n",
      "src/orders.mjs": ORDERS,
      "src/payments.mjs": PAYMENTS,
      "src/repo.mjs": REPO,
      "src/list-orders.mjs": LIST_ORDERS,
      "scripts/build.mjs": BUILD_DIST,
      "scripts/benchmark.mjs": BENCHMARK,
      "tests/orders.test.mjs": TEST,
      "tests/list-orders.test.mjs": LIST_TEST,
    },
  },
};
