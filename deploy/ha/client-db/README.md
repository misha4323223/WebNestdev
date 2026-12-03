# Клиентская база платформы: второй кластер PostgreSQL с failover

Отдельный кластер `17/client` на порту **5434**, не пересекающийся с платформенным `17/main`
(`:5433`). Одна база `app`, в ней схема на аккаунт (`tenant_<hash>`), одна роль на аккаунт,
PgBouncer на приватном адресе ноды (`:6432`).

```text
serverless-функция проекта
        │ DATABASE_URL → приватный IP ноды :6432
        ▼
PgBouncer (transaction pooling, auth_query)
        │
        ▼
PostgreSQL 17/client :5434  ← primary
        │ streaming
        ▼
PostgreSQL 17/client :5434  ← standby на второй ноде
```

## Диск

Данные кластера лежат на **локальном диске ноды** (`/var/lib/postgresql/17/client`), а не на
Gluster. Gluster — replica 2 для файлов проектов; PostgreSQL на нём теряет в блокировках и
латентности. Надёжность даёт потоковая репликация на вторую ноду, а не общий том.

## Клиентский TLS

С 03.12.2026, 06:06 UTC PgBouncer обеих нод принимает клиентов по TLS (включено `install.sh` в
режиме `allow`). Сертификат —
тот же лист ноды, что у PostgreSQL `17/main` (SAN содержит IP ноды), подписанный корневым CA
платформы. Отдельного листа для PgBouncer нет: лист уже привязан к IP ноды, а ротация каждые
90 дней перевыпускает его через KMS ([`docs/PG_PKI_YANDEX_KMS.md`](../../docs/PG_PKI_YANDEX_KMS.md)).

```text
[pgbouncer]
client_tls_sslmode = allow   # затем require
client_tls_cert_file = /etc/postgresql/17/main/tls/server.crt
client_tls_key_file = /etc/postgresql/17/main/tls/server.key
```

`install.sh` до перезаписи конфига проверяет: PgBouncer не старше 1.7, SAN содержит `PRIVATE_IP`,
лист проверяется публичным CA, ключ соответствует листу. После рестарта он подключается к
`PRIVATE_IP:6432` через `openssl s_client -starttls postgres` и проверяет цепочку; если TLS не
поднялся, возвращает прежний `pgbouncer.ini` и завершается с ошибкой — PgBouncer остаётся рабочим.
Перезапуск на этом шаге рвёт соединения клиентов: это установка, а не обслуживание, и
проходит в окно работ.

Копия публичного CA кладётся в `/var/lib/webnestdev/secrets/pg-ca.crt` (каталог смонтирован в
API read-only). API монтирует её в контейнер проекта как `/workspace/.webnestdev-db-ca.crt`, а
`DATABASE_URL` получает `?sslmode=verify-full&sslrootcert=/workspace/.webnestdev-db-ca.crt`.
`pg` 8.x читает `sslmode=require` как проверку цепочки, поэтому явные `verify-full` и
`sslrootcert` дают одинаковый результат в `pg` и `libpq`.

Состояние на 03.12.2026, 06:49 UTC: шаги 1–4 выполнены на обеих нодах. Сначала TLS поднят в
режиме `allow` (06:06 UTC) и проверен `openssl s_client` и tenant-строкой с `verify-full` из
контейнера; затем выданная строка проекта переведена без смены пароля (к ней дописаны
`sslmode=verify-full&sslrootcert=…`), и с 06:44 UTC включён `require`: обычный текст к 6432
отвечает `ERROR SSL required`, `verify-full` проходит. Значение режима лежит в
`/etc/webnestdev/client-db.env` на обеих нодах.

Где живёт `CLIENT_DB_SSL`: на `node-1` — в `.env` рядом с compose (его читает `docker
compose`); на `node-2` — в `runtime.env`: у неё нет `.env`, compose запускается с `--env-file
runtime.env --env-file node2.env` (`deploy/scripts/node2-sync.sh`). При переустановке `node-2`
значение нужно положить в `runtime.env` заново: выкатка его не пишет, но и не стирает.

Порядок включения без простоя:

1. `REPL_PASSWORD='…' ./install.sh pgbouncer` на каждой ноде — для уже работающего кластера
   этого достаточно (`primary`/`standby` заново снимают копию и здесь не нужны). PgBouncer
   принимает TLS в режиме `allow`; строки без `sslmode` продолжают работать.
2. Проверить TLS: `openssl s_client -connect <PRIVATE_IP>:6432 -starttls postgres \\
   -CAfile /etc/haproxy/pg-ca.crt` → `Verify return code: 0 (ok)`.
3. `CLIENT_DB_SSL=1` у API и пересоздать контейнер: новые выдачи получают `verify-full` и
   `sslrootcert`, подключения проектов проверяют CA. На `node-1` значение кладётся в `.env`
   (compose читает его), на `node-2` — в `runtime.env`: у неё нет `.env`, compose запускается
   с `--env-file runtime.env --env-file node2.env`.
4. Перевести выданные строки и включить `require`. Строку можно не перевыпускать заново, а
   дополнить: прочитать секрет проекта (`loadProjectSecretFiles`) и дописать к строке
   `?sslmode=verify-full&sslrootcert=…` без смены пароля — так подключение не рвётся, а новая
   строка применится при следующем старте проекта. После этого —
   `CLIENT_DB_TLS_MODE=require ./install.sh pgbouncer` на каждой ноде: открытый текст к 6432
   больше не принимается. Перевыпуск через `POST /api/projects/:id/client-database` тоже
   работает, но меняет пароль: старые подключения живут только до рестарта контейнера.

Ротация листа в KMS не рвёт TLS: PgBouncer продолжает отдавать прежний лист до рестарта, а он
валиден ещё ≥ 30 дней; следующий `./install.sh pgbouncer` подхватит новый файл.

## Файлы

| Файл | Назначение |
|---|---|
| `install.sh` | создаёт кластер, репликацию, PgBouncer, ставит юниты |
| `failover.py` | `status`, `guard`, `tick`, `promote`; политика в `decide()` |
| `backup.sh` | дампы по схемам, восстановление одной схемы, список |
| `webnestdev-client-db*.service/timer` | кластер, failover каждые 20 с, квоты и бэкап по расписанию |
| `client-db.env.example` | шаблон `/etc/webnestdev/client-db.env` |

## Установка

0. Поставить пакеты (скрипт их не устанавливает): `sudo apt-get install -y postgresql-17 pgbouncer`.
1. Создать `/etc/webnestdev/client-db.env` (root:root, 600) по шаблону. Обязательны:
   `PRIVATE_IP`, `PEER_IP`, `REPL_PASSWORD`, `CLIENT_DB_ADMIN_URL`.
   `CLIENT_DB_ADMIN_URL` — строка **отдельной** роли `nestdev_client_admin`, а не `postgres`:
   `postgres://nestdev_client_admin:…@127.0.0.1:5434/app`; она не покидает хост.

   Роль создаётся на primary один раз (пароль заменить своим, не печатать):
   ```sql
   CREATE ROLE nestdev_client_admin LOGIN CREATEROLE PASSWORD '…';
   GRANT CREATE, CONNECT ON DATABASE app TO nestdev_client_admin WITH GRANT OPTION;
   ```
   После первого провижининга выдать права на учётную таблицу:
   ```sql
   GRANT USAGE, CREATE ON SCHEMA nestdev_admin TO nestdev_client_admin;
   GRANT SELECT, INSERT, UPDATE ON TABLE nestdev_admin.tenants TO nestdev_client_admin;
   ```
   `CREATEROLE` нужен для `ALTER ROLE … SET` дочерних tenant-роли; членство в tenant-роли
   выдаётся только на время DDL (создание схемы и смена её владельца) и сразу снимается. Схемой
   владеет администратор, tenant получает права внутри неё. Роль не является superuser и не имеет
   постоянного доступа к данным клиентов.
2. На `node-1`:
   `REPL_PASSWORD='…' ./install.sh primary`
3. Скопировать `/etc/webnestdev/client-db.env` с `node-1` на `node-2`, заменив
   `PRIVATE_IP`/`PEER_IP` (`PGBOUNCER_AUTH_PASSWORD` создаёт primary — без него standby не встанет).
4. На `node-2` (после включения машины):
   `./install.sh standby`
5. На каждой ноде создать `/etc/webnestdev/client-db-admin.conf` (владелец пользователя
   деплоя, режим 600) с одной строкой:
   `CLIENT_DB_ADMIN_URL=<административная строка через PgBouncer этой ноды>`.
   Compose-файл сервера подключает этот файл как необязательный `env_file`; в git и `.env`
   секрет не попадает. `CLIENT_DB_PUBLIC_HOST` уже задан в override (`10.0.0.4`/`10.0.0.5`).
6. Перезапустить сервер (фича включается только при заданных адресах; без файла маршрут
   отвечает 503 и ничего не ломает).

## Обслуживание

```bash
./install.sh pgbouncer    # переконфигурировать PgBouncer без пересоздания кластера
./failover.py status      # роль, состояние соседа, счётчик подтверждений
```

`install.sh standby` можно запускать только на ноде, которая должна **стать** standby: он
останавливает кластер и заново снимает basebackup. На работающем primary его запускать нельзя.

## Failover

- `webnestdev-client-db-failover.timer` каждые 20 секунд запускает `tick`.
- `tick` спрашивает локальную роль и роль соседа. Если сосед недоступен **два раза подряд**
  (`FAILOVER_CONFIRMATIONS`), standby делает `pg_ctlcluster promote`, переключает PgBouncer на
  локальный primary и пишет состояние в `/var/lib/webnestdev/client-db/role.json`.
- `guard` (ExecStartPre кластера) не даёт стартовать локальному primary, если сосед отвечает
  как primary — защита от split-brain.
- Вернувшаяся нода **не поднимает свой старый primary**: её готовят как standby повторным
  `install.sh standby` (basebackup со слота). Это осознанный шаг: автоматический rejoin с
  перезаписью каталога данных опаснее ручного.
- Синхронная репликация по умолчанию **выключена** (`SYNC_REPLICATION=0`): при выключенной
  `node-2` запись не встанет. Включить `1`, когда обе ноды работают постоянно — тогда RPO 0.
  При выключенной синхронности потеря последних транзакций при аварии возможна (RPO > 0).

## Адрес в `DATABASE_URL`

Пока нет стабильного DNS для приватной сети, клиентская строка указывает на приватный IP ноды,
где живёт PgBouncer. Функции проекта исполняются на той же ноде, поэтому путь остаётся
работоспособным; при переезде проекта или появлении выделенной пары ВМ адрес меняется в
`CLIENT_DB_PUBLIC_HOST` (и в новых выдачах), существующие строки не переписываются.

## Квоты

`webnestdev-client-db-quota.timer` раз в сутки запускает `node dist/scripts/client-db-quota.js`
внутри контейнера сервера: скрипт читает `nestdev_admin.tenants`, берёт тариф аккаунта и
переводит роль в `default_transaction_read_only` при превышении. Данные не удаляются.

## Бэкапы

`webnestdev-client-db-backup.timer` в 02:30 UTC снимает `pg_dump -Fc` по каждой схеме в
`/var/backups/webnestdev/client-db`, хранит 7 дней. Загрузка в S3 — через
`CLIENT_DB_BACKUP_UPLOAD` (команда получает путь в `$1`), потому что S3-клиент и ключи живут в
контейнере сервера. Восстановление одной схемы:

```bash
sudo /usr/local/sbin/webnestdev-client-db-backup restore tenant_<hash> /var/backups/webnestdev/client-db/tenant_<hash>-<ts>.dump
```

## Проверка после установки

```bash
sudo -u postgres psql -p 5434 -tAc "select pg_is_in_recovery()"        # t на standby, f на primary
/usr/local/sbin/webnestdev-client-db-failover status                    # роль и доступность соседа
sudo systemctl status pgbouncer webnestdev-client-db-failover.timer
psql -h <PRIVATE_IP> -p 6432 -U tenant_<hash> -d app -c 'select 1'      # пароль из проекта
```

Учения: остановить primary (`pg_ctlcluster 17 client stop`), подождать 40–60 секунд, проверить
`failover status` на второй ноде (`role: primary`) и запись через PgBouncer. После учения
вернуть прежний порядок: на бывшем primary — `install.sh standby`.

TLS на клиенте хоста (пароль не печатать):

```bash
PGSSLMODE=verify-full PGSSLROOTCERT=/etc/haproxy/pg-ca.crt \
  psql "host=<PRIVATE_IP> port=6432 dbname=app user=tenant_<hash>" -c 'select 1'
```

## Ограничения

- Одна база `app` и один кластер: 100 баз на кластер и лимиты managed здесь не действуют.
- Нет автоматического rejoin и нет кворума из трёх узлов: при разделении сети возможен простой
  до ручного разбора — это дешевле, чем два primary.
- PgBouncer в transaction pooling: не работают сессионные `SET`, `LISTEN/NOTIFY` между
  запросами и именованные prepared statements.
- Восстановление на момент времени (PITR) для клиентских схем не включено: есть ночные дампы.
- `verify-full` требует CA внутри клиента: контейнеры предпросмотра и функций получают его
  монтированием, а `psql`/`pg_dump` с ноутбука — только вручную (`sslrootcert` на скачанный
  `pg-ca.crt`). Строка проекта с `/workspace/.webnestdev-db-ca.crt` вне платформы не работает.
- Уже выданные строки без `sslmode` и `sslrootcert` не переписываются задним числом: они
  работают, пока PgBouncer в режиме `allow`.
