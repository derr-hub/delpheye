#!/bin/sh
# DelphEye agent for a Linux server: installs it as a systemd service and prints the code for the phone.
# The PC with DelphEye hands this script out on the home network:
#   curl -fsSL http://<PC>:47811/agent/install.sh | sudo sh
# To remove: sudo systemctl disable --now delpheye-agent && sudo rm /usr/local/bin/delpheye-agent \
#   /etc/systemd/system/delpheye-agent.service && sudo rm -r /var/lib/delpheye-agent
set -e
PC="${DELPHEYE_PC:-__PC__}"

case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "DelphEye agent: this processor ($(uname -m)) is not supported yet." >&2; exit 1 ;;
esac
if [ "$(id -u)" -ne 0 ]; then
  echo "DelphEye agent: run it with sudo (it installs a system service)." >&2
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1; then
  echo "DelphEye agent: systemd was not found; run /usr/local/bin/delpheye-agent by hand." >&2
fi

TMP="$(mktemp)"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "http://$PC/agent/linux-$ARCH" -o "$TMP"
else
  wget -qO "$TMP" "http://$PC/agent/linux-$ARCH"
fi
install -m 755 "$TMP" /usr/local/bin/delpheye-agent
rm -f "$TMP"

if command -v systemctl >/dev/null 2>&1; then
  cat > /etc/systemd/system/delpheye-agent.service <<'UNIT'
[Unit]
Description=DelphEye agent (the server for the DelphEye phone app, home network only)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/delpheye-agent
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now delpheye-agent >/dev/null
  systemctl restart delpheye-agent
fi

# A firewall that is on: let the home network (and only it) reach the agent's port.
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  for net in 192.168.0.0/16 10.0.0.0/8 172.16.0.0/12; do ufw allow from "$net" to any port 47812 proto tcp >/dev/null; done
fi

sleep 1
echo ""
echo "DelphEye agent is running on port 47812."
echo "Code for the phone / Код для телефона: $(/usr/local/bin/delpheye-agent code)"
echo "In the DelphEye app on the phone: Devices -> Add -> this server, then type the code."
