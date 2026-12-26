#!/bin/sh
# Собирает настройки Asterisk из accounts.txt и переменных окружения.
set -eu

C=/etc/asterisk
ACCOUNTS=/etc/telephony/accounts.txt

fail() { echo "ОШИБКА: $1" >&2; exit 1; }

[ -f "$ACCOUNTS" ] || fail "нет файла accounts.txt"
# Страница звонилки доступна из интернета: слабый пароль = чужие звонки за ваш счёт
[ "${#WEB_PASSWORD}" -ge 16 ] || fail "WEB_PASSWORD короче 16 символов"

# ';' в конфигах Asterisk начинает комментарий
esc() { printf '%s' "$1" | sed 's/;/\\;/g'; }

cat > $C/modules.conf <<EOF
[modules]
autoload=yes
noload => chan_sip.so
EOF

cat > $C/logger.conf <<EOF
[general]
[logfiles]
console => notice,warning,error,verbose
EOF

cat > $C/http.conf <<EOF
[general]
enabled=yes
bindaddr=127.0.0.1
bindport=8088
EOF

cat > $C/rtp.conf <<EOF
[general]
rtpstart=10000
rtpend=10200
icesupport=yes
EOF

NAT="local_net=10.0.0.0/8
local_net=172.16.0.0/12
local_net=192.168.0.0/16
external_media_address=$PUBLIC_IP
external_signaling_address=$PUBLIC_IP"

cat > $C/pjsip.conf <<EOF
[global]
type=global
user_agent=telephony-test

[t-udp]
type=transport
protocol=udp
bind=0.0.0.0:5070
$NAT

[t-tcp]
type=transport
protocol=tcp
bind=0.0.0.0:5070
$NAT

[t-ws]
type=transport
protocol=ws
bind=0.0.0.0
EOF

echo "[general]" > $C/extensions.conf

count=0
# Строка: имя логин пароль сервер[:порт] [udp|tcp]
while read -r name login pass server transport rest || [ -n "${name:-}" ]; do
  case "${name:-}" in ''|'#'*) continue ;; esac
  [ -n "${server:-}" ] || fail "в строке '$name' не хватает данных"
  case "$name" in *[!a-z0-9]*) fail "имя '$name': только a-z и цифры" ;; esac
  transport=${transport:-udp}
  case "$transport" in
    udp) param="" ;;
    tcp) param="\\;transport=tcp" ;;
    *) fail "имя '$name': транспорт должен быть udp или tcp" ;;
  esac
  host=${server%%:*}
  pass_e=$(esc "$pass")

  cat >> $C/pjsip.conf <<EOF

[trunk-$name]
type=registration
transport=t-$transport
outbound_auth=trunk-$name-auth
server_uri=sip:$server$param
client_uri=sip:$login@$server
contact_user=$login
retry_interval=60
forbidden_retry_interval=600
expiration=300

[trunk-$name-auth]
type=auth
auth_type=userpass
username=$login
password=$pass_e

[trunk-$name-aor]
type=aor
contact=sip:$server$param

[trunk-$name-ep]
type=endpoint
transport=t-$transport
context=deny
disallow=all
allow=alaw,ulaw
outbound_auth=trunk-$name-auth
aors=trunk-$name-aor
from_user=$login
from_domain=$host
direct_media=no
rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes

[$name]
type=endpoint
context=out-$name
disallow=all
allow=alaw,ulaw
webrtc=yes
auth=$name-auth
aors=$name
direct_media=no

[$name-auth]
type=auth
auth_type=userpass
username=$name
password=$(esc "$WEB_PASSWORD")

[$name]
type=aor
max_contacts=1
remove_existing=yes
EOF

  cat >> $C/extensions.conf <<EOF

[out-$name]
exten => _[+0-9]!,1,Set(CALLERID(num)=$login)
 same => n,MixMonitor($name-\${STRFTIME(\${EPOCH},,%Y%m%d-%H%M%S)}-\${FILTER(0-9,\${EXTEN})}.wav,b)
 same => n,Dial(PJSIP/\${EXTEN}@trunk-$name-ep,60)
 same => n,Hangup()
EOF
  count=$((count + 1))
  name=""
done <<EOF
$(tr -d '\r' < "$ACCOUNTS")
EOF

[ "$count" -gt 0 ] || fail "в accounts.txt нет ни одной учётной записи"
printf '\n[deny]\nexten => _.,1,Hangup()\n' >> $C/extensions.conf

echo "Учётных записей: $count"
exec asterisk -f -vvv
