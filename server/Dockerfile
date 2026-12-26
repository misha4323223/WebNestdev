FROM node:26-bookworm-slim AS build
WORKDIR /app

# Номер сборки — не только в образе выполнения, но и в самом бандле: по нему открытая вкладка панели
# понимает, что на сервере уже другая версия, и перезагружает себя вместе с ассетами новой сборки
# (см. src/lib/app-build.ts). Vite подставляет в `import.meta.env` переменные с префиксом VITE_ из
# окружения сборки, поэтому достаточно ENV — конфигурация Vite не трогается. Тот же ARG объявлен в
# образе выполнения ниже: значения совпадают всегда, включая сборку без переданного SHA (unknown).
ARG GIT_SHA=unknown
ENV VITE_BUILD=${GIT_SHA}

COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
RUN npm ci

COPY tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src
# Сертификаты российского доверенного УЦ читаются из файлов рядом с кодом (server/certs). tsc их
# не копирует, поэтому в сборку и в образ они попадают отдельно: без них GigaChat
# и другие сервисы на этом УЦ падают на проверке TLS.
COPY server/certs ./server/certs

# Пререндер публичных страниц вызывается из `npm run build`, поэтому файл нужен внутри образа:
# без него сборка падает на MODULE_NOT_FOUND, хотя локальная сборка проходит.
COPY scripts/prerender.mjs scripts/page-lastmod.mjs ./scripts/

# Даты изменения страниц из истории git: CI считает их до сборки образа и передаёт сюда.
# Без аргумента (локальная сборка) остаются даты из данных.
ARG PAGE_LASTMOD={}
RUN npm run build

# Только production-зависимости. В образ не должны попадать vite, typescript, tsx и React:
# фронт уже собран в `dist`, сервер работает из `server/dist`, а каждый мегабайт здесь
# умножается на число хранимых версий образа.
FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
# `server/package.json` — workspace: при конфликте версий npm кладёт зависимость в
# `server/node_modules`, а не в корень. Без этой копии production-образ не находит,
# например, `tldts` при импорте из `server/dist`.
RUN npm ci --omit=dev && mkdir -p /app/server/node_modules

FROM node:26-bookworm-slim AS production
WORKDIR /app
ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Какая сборка внутри образа. Workflow передаёт сюда SHA коммита, и /api/health отдаёт
# это значение — так выкатка (и человек) видят, действительно ли на ВМ новая версия,
# а не старая, оставшаяся после неудачного деплоя.
ARG GIT_SHA=unknown
ENV WEBNESTDEV_BUILD=${GIT_SHA}

# curl — чтобы дверь платформы можно было проверить изнутри контейнера, то есть там, где
# она существует (`docker compose exec webnestdev-server curl -s localhost:8787/api/health`).
# `docker` — только клиент: он говорит с демоном хоста через смонтированный сокет. Статический
# бинарник из официального `-cli` образа весит 43 МБ, тогда как пакет `docker.io` тянул 282 МБ
# вместе с containerd, runc и iptables, которые внутри этого контейнера никогда не запускаются.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl findutils util-linux \
  && rm -rf /var/lib/apt/lists/*

COPY --from=docker:29.9-cli /usr/local/bin/docker /usr/local/bin/docker

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server/dist ./server/dist
# Исполнитель serverless-функции лежит рядом с invoke.js; tsc не копирует .mjs, поэтому файл
# приезжает в образ явно. Без него runtime не сможет запустить ни одну функцию.
COPY --from=build /app/server/src/functions/worker.mjs ./server/dist/functions/worker.mjs
# Тот же случай у runtime предпросмотра функций: tsc его не копирует, а без файла
# functions-preview не может поднять контейнер сессии.
COPY --from=build /app/server/src/functions/preview-runtime.mjs ./server/dist/functions/preview-runtime.mjs
COPY --from=build /app/server/src/functions/preview-supervisor.mjs ./server/dist/functions/preview-supervisor.mjs
# Router облачной функции: tsc не копирует .mjs, а без него релиз сайта падает
# с «Не найден router облачной функции (adapter/router.mjs)».
COPY --from=build /app/server/src/functions/cloud/adapter/router.mjs ./server/dist/functions/cloud/adapter/router.mjs
COPY --from=build /app/server/certs ./server/certs
# Docker-брокер едет в том же образе и запускается другой командой (docker-compose.yml). Так у него
# нет отдельного тега и отдельной выкатки: обновление и откат сервера возвращают обе части вместе.
COPY deploy/docker-broker ./deploy/docker-broker
# Entrypoint запускает сервер не от root (этап 2.2). Он же используется для подготовки томов;
# брокер запускается отдельной командой и остаётся root, потому что говорит с docker.sock.
COPY server/entrypoint.sh /usr/local/bin/webnestdev-entrypoint
# Супервизор контейнера: API плюс дверь предпросмотра отдельным процессом (пункт 6.1). Отдельный
# файл, а не строки в entrypoint: entrypoint готовит тома и сбрасывает права, а этот скрипт решает,
# сколько процессов запускать и что делать с их падением.
COPY server/preview-door-run.sh /usr/local/bin/webnestdev-preview-door
RUN chmod 0755 /usr/local/bin/webnestdev-entrypoint /usr/local/bin/webnestdev-preview-door
# Entrypoint в образе, а не в compose: при откате на предыдущий образ без этого файла compose
# не должен ссылаться на несуществующий путь. Брокер переопределяет entrypoint в compose.
ENTRYPOINT ["/usr/local/bin/webnestdev-entrypoint"]

# Браузер нужен только headless: сервер нигде не открывает окно (все запуски —
# `chromium.launch({ headless: true })`), поэтому полный Chromium (393 МБ) не ставится —
# хватает headless-shell (261 МБ). Системные библиотеки для него ставит `--with-deps`.
RUN npx playwright install --with-deps --only-shell chromium

EXPOSE 8787 8792
# Супервизор запускает ровно ту команду, что была раньше, когда разделение выключено
# (PREVIEW_DOOR_SEPARATE≠1) — поэтому старый compose и откат образа ведут себя как прежде.
CMD ["/usr/local/bin/webnestdev-preview-door","node","server/dist/index.js"]
