# Мониторинг: Prometheus на двух нодах

Что здесь лежит и зачем — три файла и один пробел, который файлами не закрывается.

## Состав

| Файл | Нода | Назначение |
|---|---|---|
| `prometheus.yml` | node-1 | скрейп своей ноды (`127.0.0.1:8787`), арбитра и `node_exporter` node-3, приём `remote_write` со второй |
| `prometheus-node2.yml` | node-2 | скрейп своей ноды и отправка среза на node-1 |
| `alerts.yml` | node-1 | шесть правил: 5xx, ожидание слота пула, диск, пропажа метрик, арбитр, диск node-3 |

## Почему две реплики, а не один сборщик

Порт API опубликован только на loopback каждой ноды (проверено 02.12.2026: `ss -ltnp` —
`127.0.0.1:8787`; с node-1 адрес `10.0.0.5:8787` недоступен). Чтобы тянуть метрики обеих нод
из одного места, пришлось бы открыть API в приватную сеть — лишняя поверхность ради графиков.
Поэтому каждая нода скрейпит свой loopback, а node-2 отправляет данные на node-1 через
`remote_write`.

Маршруты `/metrics` и `/api/sandbox/status` снаружи не существуют: они отвечают `404`, пока
запрос не пришёл с loopback или с адреса из `METRICS_SCRAPE_ALLOW` (переменная сервера, по
умолчанию пуста). Скрейп с самой ноды этой переменной не требует.

## Запуск

Команды `docker run` — в шапке каждого конфига. Каталог на хосте:

```
/srv/webnestdev-monitoring/
  prometheus.yml | prometheus-node2.yml   # из этого каталога
  alerts.yml
  data/                                    # создаётся Prometheus
```

Проверка после запуска:

```bash
curl -s http://127.0.0.1:8787/metrics | head            # метрики API на ноде
curl -s http://10.0.0.4:9090/-/ready                    # Prometheus на node-1
curl -s http://10.0.0.4:9090/api/v1/targets | head -c 400
```

На node-1 в `/api/v1/targets` должны быть видны оба задания: `webnestdev-node1` и (после
запуска второй реплики) серия node-2, пришедшая через `remote_write`.

## Третья нода: арбитр и хост-метрики

API на `node-3` тоже слушает только loopback, поэтому его метрики с `node-1` не тянутся.
Вместо второй реплики Prometheus (она была бы выключена большую часть времени) на `node-3`
стоит `node_exporter` из репозитория Ubuntu:

```bash
sudo apt-get install -y prometheus-node-exporter   # слушает *:9100
```

`prometheus.yml` на `node-1` скрейпит два задания по приватному адресу:

- `webnestdev-witness` → `10.0.0.6:8792/metrics` — жив ли арбитр и кого из нод он видит
  (`webnestdev_witness_peer_reachable{peer=…}`);
- `webnestdev-node3` → `10.0.0.6:9100/metrics` — диск, память и load самой ВМ.

Алерт `WitnessUnreachable` (warning, час) **ожидаем, пока `node-3` выключена** — в этом режиме
автоматический failover опирается только на MWS fencing. На плановое выключение его гасят
silence'ом в Alertmanager, а не удалением правила.

## Проверка снаружи: `external-watch.sh`

Если упадёт вся node-1, вместе с ней умрут и Prometheus, и письма из приложения, поэтому
второй контур живёт на node-2:

| Файл | Куда | Назначение |
|---|---|---|
| `external-watch.sh` | `/usr/local/bin/` на node-2 | `curl` на `https://nestdev.ru/api/ready`; не 200 — письмо |
| `webnestdev-external-watch.service` | `/etc/systemd/system/` на node-2 | `Type=oneshot`, `User=ubuntu` |
| `webnestdev-external-watch.timer` | `/etc/systemd/system/` на node-2 | каждые 2 минуты |

Установка (с node-2):

```bash
sudo install -m 0755 external-watch.sh /usr/local/bin/webnestdev-external-watch
sudo install -m 0644 webnestdev-external-watch.service webnestdev-external-watch.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now webnestdev-external-watch.timer
```

Как устроено:

- Скрипт читает тот же env-файл ноды, что и сервер (`/home/ubuntu/webnestdev/src/runtime.env`),
  и берёт оттуда `ALERT_EMAIL`/`ADMIN_BOOTSTRAP_EMAIL` — второй копии адресов нет.
- Письмо отправляет **код приложения** (`server/dist/mail/mailer.js`) в одноразовом контейнере из
  уже скачанного образа: тот же путь, что у писем самого сервера. Свой SMTP через `curl` не
  подходит — Postbox отвечает `Weird server reply` на `smtps` (проверено 02.12.2026, `curl 8.5`).
- Антиспам: повтор не чаще `ALERT_REMINDER_HOURS` (по умолчанию 6 ч), о восстановлении — одно
  письмо. Состояние — `~/.local/state/webnestdev-watch/external-watch.last`.
- Значения из env-файла не печатаются: скрипт пишет только имена проверок и коды ответов.
  Читает файл построчно, а не через `.`: в нём есть значения с пробелами, и исполнение
  такого файла как shell-скрипта запускало куски значений как команды (проверено 02.12.2026).

Проверка:

```bash
sudo systemctl start webnestdev-external-watch.service
journalctl -u webnestdev-external-watch.service -n 2 --no-pager -o cat   # [watch] ... -> 200
```

Негативный прогон (шлёт тестовое письмо администратору):

```bash
WATCH_URL=https://nestdev.ru/api/does-not-exist WATCH_STATE_DIR=/tmp/wnt-test \
  /usr/local/bin/webnestdev-external-watch
```

Ограничение: проверка идёт с node-2 наружу тем же DNS и через интернет, что и посетители, —
это не независимый внешний наблюдатель. Если интернет пропал на обеих нодах, сторож промолчит.
Полностью независимый чек — только платный сервис синтетических проверок.
