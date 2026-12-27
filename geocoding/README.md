# Свой геокодер (Nominatim)

Бесплатный и без лимитов: карточка звонка ищет по нему ближайшие отделения СФР.
Данные — OpenStreetMap, русские адреса он понимает хуже 2ГИС, поэтому перед
переключением филиала сравните результаты (шаг 5).

Нужно: 8 ГБ памяти, 4 ядра и около 100 ГБ свободного диска. Все команды — на
сервере, из папки проекта CRM.

## 1. Копия базы

```bash
docker compose -f docker-compose.prod.yml exec -T db sh -c 'pg_dump -U $POSTGRES_USER $POSTGRES_DB' > backup_before_geocoding.sql
```

## 2. Swap 8 ГБ (чтобы загрузке карты хватило памяти)

```bash
free -h && df -h /
```

Если в строке `Swap` стоит `0B`:

```bash
fallocate -l 8G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
```

```bash
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

## 3. Включить

В `.env` добавьте `geocoding` в список профилей:

```bash
sed -i 's/^COMPOSE_PROFILES=telephony$/COMPOSE_PROFILES=telephony,geocoding/' .env && grep '^COMPOSE_PROFILES' .env
```

(Если звонилка не установлена, впишите `COMPOSE_PROFILES=geocoding`.)

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Сначала скачается карта России (около 4 ГБ), потом она загрузится в базу. Это
занимает несколько часов, возможно до суток, и CRM в это время может работать
медленнее — запускайте вечером или в выходной.

Чтобы сперва проверить на одном федеральном округе, добавьте в `.env`
`GEO_PBF_URL=https://download.geofabrik.de/russia/volga-fed-district-latest.osm.pbf`.
Чтобы потом загрузить другую карту, удалите том:
`docker compose -f docker-compose.prod.yml --profile geocoding down nominatim && docker volume rm <проект>_nominatim_data`.

## 4. Дождаться загрузки

```bash
docker compose -f docker-compose.prod.yml logs -f --tail=20 nominatim
```

(выйти из просмотра — Ctrl+C, загрузка продолжится). Готово, когда эта команда
отвечает списком с координатами:

```bash
docker compose -f docker-compose.prod.yml exec backend wget -qO- 'http://nominatim:8080/search?q=Саратов&format=jsonv2&limit=1'
```

## 5. Сравнить с 2ГИС

`1` — номер филиала с ключом 2ГИС, `40` — сколько адресов проверить:

```bash
docker compose -f docker-compose.prod.yml exec backend node dist/scripts/compareGeocoders.js 1 40
```

Новые для 2ГИС адреса расходуют запросы ключа.

## 6. Переключить филиал

В CRM: **Филиалы** → изменить филиал → «Геокодер: свой сервер». Вернуться на
2ГИС можно там же.

## Выключить

Уберите `geocoding` из `COMPOSE_PROFILES` и выполните:

```bash
docker compose -f docker-compose.prod.yml --profile geocoding stop nominatim
```
