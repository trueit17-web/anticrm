# Пробное подключение телефонии

Проверяет, можно ли звонить из браузера через чужие АТС:
браузер → Asterisk на вашем сервере → АТС. CRM и базу не затрагивает.

Все команды выполняются на сервере.

## 1. Скопировать файлы

Из папки проекта CRM:

```bash
git fetch origin
```

```bash
git archive origin/dev telephony-test | tar -x -C /root
```

## 2. Заполнить настройки

Узнать имя тома с сертификатом (заканчивается на `certbot_certs`):

```bash
docker volume ls
```

```bash
cd /root/telephony-test
```

```bash
nano .env
```

```
# только домен, без https:// и /
DOMAIN=домен_вашей_CRM
PUBLIC_IP=внешний_IP_сервера
CERT_VOLUME=имя_тома_из_docker_volume_ls
WEB_PASSWORD=длинный_случайный_пароль_от_16_символов
```

```bash
cp accounts.example.txt accounts.txt && nano accounts.txt
```

Добавьте по одной учётной записи от каждой АТС. На время проверки закройте
эту учётную запись в MicroSIP, иначе они будут перебивать друг друга.

## 3. Запустить

```bash
docker compose up -d --build
```

## 4. Открыть порты, если включён firewall

```bash
ufw status
```

Если `active`:

```bash
ufw allow 8443/tcp
```

```bash
ufw allow 10000:10200/udp
```

## 5. Проверить регистрацию на АТС

```bash
docker compose exec asterisk asterisk -rx "pjsip show registrations"
```

У каждой строки должно быть `Registered`. `Rejected` или `Unregistered` —
причину покажет `docker compose logs asterisk`.

## 6. Позвонить

Откройте `https://ваш_домен:8443`, введите имя учётной записи и
`WEB_PASSWORD`, нажмите «Подключить», наберите номер (начните со своего
мобильного). Проверьте, что слышно в обе стороны. Запись появится в папке
`recordings`.

## 7. После проверки

```bash
docker compose down
```

```bash
rm accounts.txt
```

Если открывали порты, закройте их: `ufw delete allow 8443/tcp` и
`ufw delete allow 10000:10200/udp`.
