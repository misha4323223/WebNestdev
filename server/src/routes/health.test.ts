import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerHealthRoutes } from "./health.js";

/** Публичный health в тестах не должен трогать общий файл счётчиков. */
const allowHealth = { consumePublicHealth: async () => ({ allowed: true, retryAfter: 0 }) };

/**
 * Публичный health не должен быть картой внутреннего устройства: пути песочниц, очереди и
 * адреса предпросмотров остаются только для запроса с loopback. Заодно проверяется, что
 * `build` — по-прежнему в обоих ответах: на нём держится сверка выкатки.
 */
/**
 * Почта в health: откуда взят ключ, чем представляется письмо и настроена ли рассылка. Разбор
 * «ответ из админки не уходит» начинался с чтения .env на ВМ — теперь эти ответы видны снаружи.
 */
// Чистятся и ключи рассылки: на машине разработчика может быть свой ключ сервисного аккаунта,
// и тогда «каким ключом подписано» проверяло бы окружение, а не тест.
const MAIL_ENV = [
  "MAIL_SMTP_HOST", "MAIL_SMTP_PORT", "MAIL_SMTP_USER", "MAIL_SMTP_PASSWORD", "MAIL_FROM", "MAIL_FROM_NAME",
  "POSTBOX_KEY_ID", "POSTBOX_SECRET", "POSTBOX_SENDER", "POSTBOX_FROM_NAME",
  "POSTBOX_IAM_TOKEN", "POSTBOX_STATIC_KEY_ID", "POSTBOX_STATIC_SECRET",
  "POSTBOX_SA_KEY", "POSTBOX_SA_KEY_FILE", "YANDEX_SA_KEY", "YANDEX_SA_KEY_FILE",
] as const;

async function withMailEnv<T>(values: Partial<Record<(typeof MAIL_ENV)[number], string>>, run: () => Promise<T>): Promise<T> {
  const previous = new Map(MAIL_ENV.map(name => [name, process.env[name]]));
  try {
    for (const name of MAIL_ENV) delete process.env[name];
    for (const [name, value] of Object.entries(values)) process.env[name] = value;
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("health отличает ключ SMTP от ключа рассылки и говорит, готова ли почта", async () => {
  const app = Fastify();
  try {
    await registerHealthRoutes(app, allowHealth);
    await app.ready();

    await withMailEnv({ POSTBOX_KEY_ID: "aje-key", POSTBOX_SECRET: "aje-secret", POSTBOX_SENDER: "noreply@nestdev.ru" }, async () => {
      const response = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "127.0.0.1" });
      const mail = (response.json() as { mail: Record<string, unknown> }).mail;
      assert.equal(mail.provider, "postbox");
      assert.equal(mail.sender, "noreply@nestdev.ru");
      assert.equal(mail.credentialKind, "smtp-key", "пара POSTBOX_KEY_ID/SECRET — ключ SMTP, а не рассылки");
      assert.equal(mail.ready, true, "письма платформы на этом ключе работают");
      assert.equal(mail.senderSource, "environment", "без записи в панели значение берётся из .env выкатки");
      assert.equal(mail.senderIsAddress, true);

      const campaigns = mail.campaigns as { configured: boolean; reason?: string };
      assert.equal(campaigns.configured, false, "для REST нужен другой ключ — иначе Postbox ответит 403");
      assert.match(campaigns.reason ?? "", /403|SMTP/);
    });

    await withMailEnv({ MAIL_SMTP_HOST: "postbox.cloud.yandex.net", MAIL_SMTP_USER: "key", MAIL_SMTP_PASSWORD: "secret", MAIL_FROM: "noreply@nestdev.ru" }, async () => {
      const response = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "127.0.0.1" });
      const mail = (response.json() as { mail: Record<string, unknown> }).mail;
      assert.equal(mail.credentialKind, "smtp-credentials");
      assert.equal(mail.credentialSource, "MAIL_SMTP");
      assert.equal(mail.ready, true);
    });

    // Ровно тот разбор, из-за которого ответ из админки не уходил: в POSTBOX_SENDER лежит домен.
    await withMailEnv({ POSTBOX_KEY_ID: "aje-key", POSTBOX_SECRET: "aje-secret", POSTBOX_SENDER: "nestdev.ru" }, async () => {
      const response = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "127.0.0.1" });
      const mail = (response.json() as { mail: Record<string, unknown> }).mail;
      assert.equal(mail.sender, "nestdev.ru");
      assert.equal(mail.senderIsAddress, false, "домен вместо адреса — это будущий 550 на шаге from");
    });

    await withMailEnv({}, async () => {
      const response = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "127.0.0.1" });
      const mail = (response.json() as { mail: Record<string, unknown> }).mail;
      assert.equal(mail.ready, false, "без ключей почта честно не готова");
      assert.equal(mail.sender, null);
    });
  } finally {
    await app.close();
  }
});

test("metrics отдаёт Prometheus только loopback-запросу", async () => {
  const app = Fastify();
  try {
    await registerHealthRoutes(app, allowHealth);
    await app.ready();

    const internal = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "127.0.0.1" });
    assert.equal(internal.statusCode, 200, internal.body);
    assert.match(internal.headers["content-type"] ?? "", /text\/plain/);
    assert.match(internal.body, /webnestdev_build_info\{build="[^"]+",node="[^"]+"\} 1/);
    assert.match(internal.body, /webnestdev_agent_runs_active \d+/);
    assert.match(internal.body, /webnestdev_agent_runs_queued \d+/);
    // Песочница видна эксплуатации так же, как агент: глубина ожидания, места и отказы по причине.
    // Пользователю эти числа не показываются (см. agent/wait-activity.ts).
    assert.match(internal.body, /webnestdev_sandbox_active_containers \d+/);
    assert.match(internal.body, /webnestdev_sandbox_commands_waiting \d+/);
    assert.match(internal.body, /webnestdev_sandbox_rejected_total\{reason="queue_full"\} \d+/);
    assert.match(internal.body, /webnestdev_sandbox_rejected_total\{reason="wait_timeout"\} \d+/);
    // Долгие задания терминала держат контейнер до получаса: их число видно отдельно от очереди.
    assert.match(internal.body, /webnestdev_sandbox_jobs_running \d+/);
    assert.match(internal.body, /webnestdev_sandbox_job_slots \d+/);
    assert.match(internal.body, /webnestdev_sandbox_memory_used_mb \d+/);
    assert.match(internal.body, /webnestdev_sandbox_memory_budget_mb \d+/);
    assert.match(internal.body, /webnestdev_sandbox_memory_waiting \d+/);
    assert.match(internal.body, /webnestdev_process_resident_memory_bytes \d+/);

    const external = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "203.0.113.10" });
    assert.equal(external.statusCode, 404, "снаружи метрик нет");
    assert.doesNotMatch(external.body, /webnestdev_build_info/);
  } finally {
    await app.close();
  }
});

test("health отдаёт подробности только loopback-запросу", async () => {
  const app = Fastify();
  try {
    await registerHealthRoutes(app, allowHealth);
    await app.ready();

    const external = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "203.0.113.10" });
    assert.equal(external.statusCode, 200, external.body);
    const publicBody = external.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(publicBody).sort(), ["mail", "ok", "sms"], "публичный health отдаёт только готовность почты и SMS");
    assert.deepEqual(Object.keys(publicBody.mail as Record<string, unknown>), ["ready"]);
    assert.deepEqual(Object.keys(publicBody.sms as Record<string, unknown>), ["ready"]);
    assert.equal(publicBody.build, undefined, "build и внутренние детали не отдаются наружу");
    assert.equal(publicBody.sandbox, undefined);
    assert.equal(publicBody.activity, undefined);

    const internal = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "127.0.0.1" });
    assert.equal(internal.statusCode, 200, internal.body);
    const internalBody = internal.json() as Record<string, unknown>;
    assert.equal(typeof internalBody.build, "string");
    assert.ok(internalBody.sandbox, "loopback-ответ содержит состояние песочницы");
    const sandbox = internalBody.sandbox as { runtime?: string };
    assert.ok(sandbox.runtime === "docker" || sandbox.runtime === "runsc", "sandbox.runtime называет реально выбранный рантайм");
    assert.ok(internalBody.activity, "loopback-ответ содержит метрики хоста");
    assert.ok(internalBody.hosting, "loopback-ответ содержит срез хостинга");
    assert.equal(publicBody.hosting, undefined, "публичный ответ не раскрывает сайты и пути");
    const activity = internalBody.activity as {
      process?: { uid: number | null; gid: number | null };
      functions?: { requests?: number; cache?: { hits?: number }; cacheInvalidation?: string };
      previews?: { starts?: unknown[] };
    };
    assert.ok(activity.process, "activity.process показывает реального пользователя процесса");
    assert.equal(typeof activity.process?.uid, "number");
    assert.equal(typeof activity.process?.gid, "number");
    assert.ok(activity.functions, "activity.functions показывает счётчики двери функций");
    assert.equal(typeof activity.functions?.requests, "number");
    assert.equal(typeof activity.functions?.cache?.hits, "number");
    assert.ok(["pg_notify", "local"].includes(activity.functions?.cacheInvalidation ?? ""), "health называет режим инвалидации кеша");
    assert.ok(Array.isArray(activity.previews?.starts), "activity.previews.starts — история запусков preview");
  } finally {
    await app.close();
  }
});

test("sandbox/status снаружи не существует, изнутри показывает состояние узла", async () => {
  const app = Fastify();
  try {
    await registerHealthRoutes(app, allowHealth);
    await app.ready();

    // Тот же приём, что у /metrics: внешний запрос получает 404, а не карту Docker, памяти
    // и путей монтирования.
    const external = await app.inject({ method: "GET", url: "/api/sandbox/status", remoteAddress: "203.0.113.10" });
    assert.equal(external.statusCode, 404, "снаружи маршрута нет");
    assert.equal(external.body, "", "ответ ничего не рассказывает о песочнице");

    const internal = await app.inject({ method: "GET", url: "/api/sandbox/status", remoteAddress: "127.0.0.1" });
    assert.equal(internal.statusCode, 200, internal.body);
    const status = internal.json() as { mode?: unknown; available?: unknown };
    assert.equal(typeof status.mode, "string", "оператор видит режим песочницы");
    assert.equal(typeof status.available, "boolean", "оператор видит, доступен ли Docker");
  } finally {
    await app.close();
  }
});

test("скрейп со второй ноды разрешается явным списком, а не любым приватным адресом", async () => {
  const app = Fastify();
  const previous = process.env.METRICS_SCRAPE_ALLOW;
  try {
    await registerHealthRoutes(app, allowHealth);
    await app.ready();

    process.env.METRICS_SCRAPE_ALLOW = "10.0.0.5";
    const node2 = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "10.0.0.5" });
    assert.equal(node2.statusCode, 200, "явно разрешённый адрес скрейпера получает метрики");

    // Публичный трафик приходит через Caddy, и его socket.remoteAddress — адрес docker-моста.
    // Он приватный, но в списке его нет: подробности остаются закрытыми.
    const throughCaddy = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "172.18.0.7" });
    assert.equal(throughCaddy.statusCode, 404, "приватный адрес без явного разрешения — по-прежнему 404");

    const internet = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "203.0.113.10" });
    assert.equal(internet.statusCode, 404);

    // На node-2 Caddy проксирует в host-порт, и посетитель приходит с того же адреса
    // docker-моста, что и скрейп (172.30.0.1). Заголовок прокси отличает их: без этой
    // проверки /metrics и /api/sandbox/status отдавались всему интернету (02.12.2026).
    process.env.METRICS_SCRAPE_ALLOW = "172.30.0.1";
    const proxied = await app.inject({
      method: "GET",
      url: "/metrics",
      remoteAddress: "172.30.0.1",
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(proxied.statusCode, 404, "запрос через прокси не получает метрики даже с разрешённого адреса");
    const proxiedStatus = await app.inject({
      method: "GET",
      url: "/api/sandbox/status",
      remoteAddress: "172.30.0.1",
      headers: { "x-real-ip": "203.0.113.10" },
    });
    assert.equal(proxiedStatus.statusCode, 404, "и диагностика песочницы тоже");
    const directScrape = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "172.30.0.1" });
    assert.equal(directScrape.statusCode, 200, "скрейп без заголовков прокси с разрешённого адреса проходит");

    process.env.METRICS_SCRAPE_ALLOW = "10.0.0.0/24";
    const subnet = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "10.0.0.42" });
    assert.equal(subnet.statusCode, 200, "CIDR-правило работает для адресов подсети");

    const outsideSubnet = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "10.0.1.42" });
    assert.equal(outsideSubnet.statusCode, 404, "адрес вне подсети не проходит");

    process.env.METRICS_SCRAPE_ALLOW = "";
    const disabled = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "10.0.0.5" });
    assert.equal(disabled.statusCode, 404, "пустой список возвращает прежнее поведение");
  } finally {
    if (previous === undefined) delete process.env.METRICS_SCRAPE_ALLOW;
    else process.env.METRICS_SCRAPE_ALLOW = previous;
    await app.close();
  }
});

test("metrics отдаёт ответы по классам и соединения пула", async () => {
  const app = Fastify();
  try {
    await registerHealthRoutes(app, allowHealth);
    await app.ready();
    const internal = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "127.0.0.1" });
    assert.equal(internal.statusCode, 200, internal.body);
    // По этим двум рядам ставятся алерты «сервер отвечает 5xx» и «пул ждёт слот».
    assert.match(internal.body, /webnestdev_http_responses_total\{class="5xx"\} \d+/);
    assert.match(internal.body, /webnestdev_http_responses_total\{class="2xx"\} \d+/);
  } finally {
    await app.close();
  }
});

test("публичный health ограничен 30 запросами в минуту с адреса, loopback — нет", async () => {
  const app = Fastify();
  let count = 0;
  try {
    await registerHealthRoutes(app, {
      consumePublicHealth: async (_key, limit) => {
        count += 1;
        return count <= limit ? { allowed: true, retryAfter: 0 } : { allowed: false, retryAfter: 42 };
      },
    });
    await app.ready();
    for (let index = 0; index < 30; index++) {
      const response = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "203.0.113.10" });
      assert.equal(response.statusCode, 200, "первые 30 запросов проходят");
    }
    const limited = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "203.0.113.10" });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.headers["retry-after"], "42");
    assert.equal(limited.json().code, "RATE_LIMITED");
    const internal = await app.inject({ method: "GET", url: "/api/health", remoteAddress: "127.0.0.1" });
    assert.equal(internal.statusCode, 200, "внутренняя проверка не упирается в публичный лимит");
    assert.equal(count, 31, "loopback не расходует публичный счётчик");
  } finally {
    await app.close();
  }
});
