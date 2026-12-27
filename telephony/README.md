# Звонилка в CRM

Браузер менеджера → Asterisk на сервере CRM → чужая АТС. Учётные записи АТС
вводятся в CRM (Прозвон → Телефония).

## Включить на сервере

Если запускали пробное подключение, сначала остановите его:

```bash
cd /root/telephony-test && docker compose down
```

В `.env` проекта CRM добавьте (внешний IP сервера):

```
COMPOSE_PROFILES=telephony
PUBLIC_IP=1.2.3.4
```

Обычный деплой поднимет и Asterisk:

```bash
git pull && docker compose -f docker-compose.prod.yml up -d --build
```

Если включён `ufw`:

```bash
ufw allow 10000:10200/udp
```

```bash
ufw allow in on any from 172.16.0.0/12 to any port 8088 proto tcp
```

Затем в CRM: **Прозвон → Телефония** → включить звонилку и ввести учётные записи.

## Что важно знать

- Пока звонилка филиала включена, сервер постоянно держит учётные записи на
  АТС. MicroSIP с той же записью будет мешать: закройте его.
- Менеджер без учётной записи и все менеджеры при остановленном Asterisk
  звонят через MicroSIP, как раньше.
- Входящие приходят, пока у менеджера открыта CRM.
- Записи хранятся в томе `telephony_data`, срок задаётся в CRM.

## Проверка

```bash
docker compose -f docker-compose.prod.yml exec asterisk asterisk -rx "pjsip show registrations"
```

```bash
docker compose -f docker-compose.prod.yml logs --tail=50 asterisk
```

## Выключить

Уберите `COMPOSE_PROFILES` из `.env` и выполните:

```bash
docker compose -f docker-compose.prod.yml --profile telephony stop asterisk
```

Если у менеджера несколько телефоний (разные названия), в карточке звонка
появляется отдельная кнопка вызова для каждой.
