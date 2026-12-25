# Включение первой ноды после её специального отключения

Дата: 25.12.2026, UTC. Документ для случая, когда `node-1` намеренно выключили и
некоторое время продакшен работал только на `node-2`, после чего `node-1` включают обратно.
Проверять и выполнять по порядку, не пропуская шаги.

## Что уже произошло, пока `node-1` была выключена

- Контроллер на `node-2` подтвердил через MWS `power=OFF` у `node-1`, снял кворум Gluster
  (`cluster.quorum-type=none`) и поднял PostgreSQL на `node-2` как **primary**. API и Caddy
  работают на `node-2`; `node-1` — единственный выключенный узел, NLB ведёт трафик только
  на `node-2`.
- Проекты, которые были закреплены за `node-1`, планировщик `preview-failover.ts` на
  `node-2` перенёс на себя: восстановил каждый проект из его snapshot в S3 на локальный
  диск `node-2` (`/var/lib/webnestdev/workspaces/<id>`) и сменил `project.node` на `node-2`.
  Проекты **остаются на `node-2`** и после возврата `node-1`; автоматически назад они не
  переезжают.
- Проекты без snapshot автоматически не переносятся (сейчас это 2 проекта `node-3`).
- `node-3` по-прежнему выключена, поэтому алерт `WitnessUnreachable` ожидаем. Арбитр не
  обязателен (`HA_WITNESS_REQUIRED=0`), он не мешает promotion.

## 1. Включить `node-1` и дождаться SSH

Включить `node-1` кнопкой питания в панели MWS, дождаться SSH на `10.0.0.4` (или
management-адрес `2.59.83.250`). Убедиться, что `node-2` всё ещё primary:

```bash
ssh node2 "sudo -n -u postgres psql -p 5433 -Atc 'select pg_is_in_recovery()'"
# ожидается: f (primary)
```

## 2. Убедиться, что старый primary `node-1` не запустился

Так и должно быть: start-guard блокирует запуск старой базы `node-1`, чтобы не было двух
primary (на `node-2` уже есть новые данные). Это **правильное** поведение, не ошибка.

```bash
ssh node1 "sudo systemctl is-active postgresql@17-main.service || true"
# ожидается: inactive (или failed) — не active

ssh node1 "sudo journalctl -u postgresql@17-main.service -n 30 --no-pager"
# ожидается причина вида «СТАРТ ЗАПРЕЩЁН» / «peer уже primary»
```

Не запускать PostgreSQL на `node-1` вручную (`pg_ctlcluster`, `ALLOW_PRIMARY`) и не
делать `promote`.

Проверить, что API на `node-1` уже обслуживается через базу `node-2`:

```bash
ssh node1 "sudo systemctl is-active webnestdev-failover.service"
# ожидается: active

ssh node1 "sudo awk '/^[[:space:]]*server primary/{print \$3}' /etc/haproxy/haproxy.cfg"
# ожидается адрес 10.0.0.5:5433 (primary на node-2)

ssh node1 "curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/api/ready"
# ожидается: 200
```

## 3. Rejoin `node-1` как standby от `node-2`

Старая база `node-1` пересоздаётся как streaming standby от текущего primary `node-2`.
Пароль не печатать и не вставлять в командную строку — он берётся из файла на ноде.

```bash
ssh node1 "sudo bash -c '
  set -a
  . /etc/webnestdev-ha/replication.env
  set +a
  PGPASSWORD=\"\$REPLICATION_PASSWORD\" bash /opt/webnestdev-ha/standby.sh \
    10.0.0.5 5433 node1
'"
```

Скрипт сохраняет старый data directory, делает basebackup с `node-2` и запускает standby.
Во время basebackup база на `node-2` продолжает работать; на `node-1` API работает через
неё.

## 4. Проверить репликацию и HA-статус

```bash
ssh node1 "sudo -n -u postgres psql -p 5433 -Atc 'select pg_is_in_recovery()'"
# ожидается: t (standby)

ssh node1 "sudo -n -u postgres psql -p 5433 -Atc 'select status from pg_stat_wal_receiver'"
# ожидается: streaming

ssh node2 "sudo -n -u postgres psql -p 5433 -Atc \"select application_name, state, sync_state, replay_lag from pg_stat_replication\""
# ожидается строка node1 / streaming / async (или sync) / лаг около 0
```

Также контроллер должен сбросить старое состояние в `passive`, а снимки
`data/ha-status-node-1.json` и `data/ha-status-node-2.json` — быть свежими.

## 5. Gluster: heal томов `sites` и `data`, вернуть кворум

Пока `node-1` была выключена, запись в общие тома `sites` (опубликованные сайты) и `data`
(ключи панели, метки архивов, служебные файлы) шла только в brick на `node-2`. Проекты и их
файлы к Gluster отношения не имеют — они на локальных дисках нод и в S3. Но тома `sites` и
`data` надо вылечить, прежде чем считать их снова защищёнными на обеих нодах.

Проверить статус кирпичей и heal:

```bash
ssh node1 "sudo gluster volume status"
ssh node1 "sudo gluster volume heal sites info"
ssh node1 "sudo gluster volume heal data info"
# при необходимости и третий том (проекты в local-режиме его не используют):
ssh node1 "sudo gluster volume heal sandboxes info"
```

Ожидается, что изменения, записанные за время выключения, досылаются на brick `node-1`;
дождаться, пока в выводе `heal ... info` не останется записей (pending = 0). Если есть
split-brain:

```bash
ssh node1 "sudo gluster volume heal sites info split-brain"
ssh node1 "sudo gluster volume heal data info split-brain"
```

Без ручного вмешательства не выбирать «победившую» копию: сначала разобраться, какие файлы
расходятся. Обычно при исправном выключении split-brain не возникает: кворум был `none`,
писал только один brick.

Проверить кворум: контроллер `storage_quorum.py` при доступном peer возвращает
`cluster.quorum-type=auto`. Убедиться:

```bash
for v in sites data sandboxes; do ssh node1 "sudo gluster volume get $v cluster.quorum-type"; done
# ожидается: auto
```

Монтирования и чтение каталогов:

```bash
for path in /var/lib/webnestdev/data /var/lib/webnestdev/sites; do
  mountpoint -q "$path" && echo "OK $path" || echo "НЕ СМОНТИРОВАН: $path"
done
```

## 6. Проверить публичный контур и обе ноды

```bash
curl -fsS https://nestdev.ru/api/health | sed -n 's/.*"build":"\([^"]*\)".*/\1/p'
curl -fsS -o /dev/null -w '%{http_code}\n' https://nestdev.ru/api/ready
# ожидается: 200; build должен совпадать на node-1 и node-2

ssh node1 "curl -s --max-time 6 localhost:8787/api/health | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d[\"build\"], d[\"storage\"], d[\"workspace\"])'"
ssh node2 "curl -s --max-time 6 localhost:8787/api/health | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d[\"build\"], d[\"storage\"], d[\"workspace\"])'"
```

- NLB `webnestdev-nlb-main`: оба target (`10.0.0.4` и `10.0.0.5`) должны быть `OK`.
- Сайт `fotograf.host.nestdev.ru` и другие опубликованные сайты отвечают 200.
- `webnestdev_nodes`: обе ноды `online`, свежий `last_seen_at`, `workspace_mode=local`.
- Облачные функции сайта: после выдачи ролей сервисному аккаунту публикация `fotograf`
  должна доходить до создания функции; ключ и переменные на `node-1` и `node-2` уже есть.

## 7. Проверить, что выкатки из GitHub снова работают

Пока `node-1` выключена, шаг деплоя `node-2` не может до неё дойти: `node2-sync.sh`
запускается по SSH на `node-1`. После включения `node-1` push в `main` должен снова
раскатывать обе ноды. Проверить в Actions, что запуски `deploy` и `production-ci` для
очередного коммита завершились `success`, и что `build` в `/api/health` совпадает с
коммитом. Выключенная `node-3` пропускается с `NODE3_ALLOW_ABSENT=1` — это нормально;
после её включения проверить на ней тот же `build`.

## 8. Проекты после возврата `node-1`

- Проекты, переехавшие на `node-2`, там и остаются: их локальные папки лежат на диске
  `node-2`, snapshot'ы — в общем S3, ключи snapshot пришли в базу `node-1` после rejoin.
  Старые папки на диске `node-1` для этих проектов не используются (владелец — `node-2`).
- Owner-routing (`WEBNESTDEV_OWNER_ROUTING=1`) продолжает отправлять запросы к этим
  проектам на `node-2`.
- Если нужно вернуть проекты на `node-1` — только вручную: миграция из админки
  (`POST /api/admin/projects/:id/migrate` с `{"node":"node-1","confirm":true}` — выполняется
  на ноде-владельце через snapshot → restore) или ребалансировка
  (`WEBNESTDEV_REBALANCE_PROJECTS=1`, переносит по одному проекту, когда есть запас по
  памяти и диску). Автоматического возврата нет.

## 9. Роль primary и бэкапы

- Primary остаётся на `node-2`. Автоматического failback нет.
- Если нужно вернуть primary на `node-1` — плановый switchover (`control.py` или
  админ-API `POST /api/admin/nodes/node-2/switchover` с `{"confirm":true,"reason":"..."}`),
  дождаться состояния `promoted`, проверить, что `node-1` принимает записи, затем сделать
  rejoin `node-2` как standby от `node-1`. После смены primary проверить `archive_mode` и
  архив WAL на новой primary.
- Бэкапы PostgreSQL делает таймер на той ноде, которая сейчас primary; на standby шаг
  пропускается.

## Стоп-условия

Остановиться и не продолжать, если:

- на обеих нодах одновременно `pg_is_in_recovery() = f`;
- start-guard не заблокировал старую базу `node-1`, или кто-то запустил её вручную;
- после rejoin на `node-1` не `streaming` или лаг не сокращается;
- `gluster volume heal ... info` показывает split-brain или heal не завершается;
- публичный `/api/ready` не `200` или NLB не видит оба target;
- сайты или проекты отвечают ошибкой после возврата `node-1`.

## Короткий чек-лист

- [ ] `node-1` включена, SSH есть; `node-2` — primary (`f`).
- [ ] `node-1`: PostgreSQL не active, в журнале «СТАРТ ЗАПРЕЩЁН»; API `/api/ready` = 200 через `10.0.0.5:5433`.
- [ ] Rejoin `node-1` выполнен: `pg_is_in_recovery()=t`, `pg_stat_wal_receiver.status=streaming`, лаг ~0.
- [ ] Gluster: `heal sites info` и `heal data info` без pending, split-brain нет, `quorum-type=auto`.
- [ ] Публичный `/api/ready` = 200, NLB: оба target `OK`, `build` одинаков на обеих нодах.
- [ ] `webnestdev_nodes`: обе ноды `online`, heartbeat свежий.
- [ ] Очередная выкатка из GitHub проходит `success` на `node-1` и `node-2`.
- [ ] Понятно, где остались проекты (на `node-2`) и нужен ли ручной перенос/switchover.
