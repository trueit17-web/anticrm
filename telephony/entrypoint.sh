#!/bin/sh
# Static Asterisk settings. Accounts and the dialplan come from the CRM through
# the shared /telephony volume and are reloaded when they change.
set -eu

C=/etc/asterisk
D=/telephony

[ -n "${PUBLIC_IP:-}" ] || { echo "ОШИБКА: укажите PUBLIC_IP в .env" >&2; exit 1; }

mkdir -p $D/recordings $D/cdr
rm -rf /var/spool/asterisk/monitor /var/log/asterisk/cdr-custom
mkdir -p /var/spool/asterisk /var/log/asterisk
ln -s $D/recordings /var/spool/asterisk/monitor
ln -s $D/cdr /var/log/asterisk/cdr-custom

# Recordings are kept as mp3: about 0.2 MB a minute instead of 1 MB.
cat > /usr/local/bin/to-mp3 <<'SH'
#!/bin/sh
f=/telephony/recordings/$1
[ -f "$f.wav" ] && lame --quiet -m m -b 24 "$f.wav" "$f.mp3" && rm "$f.wav"
SH
chmod +x /usr/local/bin/to-mp3

cat > $C/modules.conf <<EOF
[modules]
autoload=yes
noload => chan_sip.so
EOF

cat > $C/logger.conf <<EOF
[general]
[logfiles]
console => notice,warning,error
EOF

# Reachable only from the CRM's nginx container, not from the internet.
GATEWAY=$(ip -4 -o addr show docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1)
cat > $C/http.conf <<EOF
[general]
enabled=yes
bindaddr=${GATEWAY:-127.0.0.1}
bindport=8088
EOF

cat > $C/rtp.conf <<EOF
[general]
rtpstart=10000
rtpend=10200
icesupport=yes
EOF

cat > $C/cdr.conf <<EOF
[general]
enable=yes
EOF

cat > $C/cdr_custom.conf <<'CDR'
[mappings]
crm.csv => ${CSV_QUOTE(${CDR(uniqueid)})},${CSV_QUOTE(${CDR(userfield)})},${CSV_QUOTE(${CDR(billsec)})},${CSV_QUOTE(${CDR(disposition)})},${CSV_QUOTE(${CDR(start,u)})},${CSV_QUOTE(${CDR(channel)})},${CSV_QUOTE(${CDR(dstchannel)})}
CDR

NAT="local_net=10.0.0.0/8
local_net=172.16.0.0/12
local_net=192.168.0.0/16
external_media_address=$PUBLIC_IP
external_signaling_address=$PUBLIC_IP"

cat > $C/pjsip.conf <<EOF
[global]
type=global
user_agent=anticrm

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

#tryinclude $D/pjsip_crm.conf
EOF

cat > $C/extensions.conf <<EOF
[general]

#tryinclude $D/extensions_crm.conf
EOF

# Picks up the CRM's changes and tells it which PBX accounts are signed in.
watch() {
  state() { cat $D/pjsip_crm.conf $D/extensions_crm.conf 2>/dev/null | md5sum; }
  applied=$(state)
  while sleep 5; do
    now=$(state)
    if [ "$now" != "$applied" ]; then
      asterisk -rx "core reload" >/dev/null 2>&1 && applied=$now
    fi
    if list=$(asterisk -rx "pjsip show registrations" 2>/dev/null); then
      printf '%s\n' "$list" > $D/registrations.txt
    fi
    if list=$(asterisk -rx "pjsip show contacts" 2>/dev/null); then
      printf '%s\n' "$list" > $D/contacts.txt
    fi
  done
}
watch &

exec asterisk -f
