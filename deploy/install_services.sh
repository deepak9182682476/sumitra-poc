#!/bin/bash
# Installs the C2 server and UI as systemd services so they start after a reboot.
#   bash ~/Documents/Sunderban/bhuj_poc/deploy/install_services.sh
# Before running: stop the terminal copies (Ctrl+C in both terminals). Asks for the sudo password once.
set -u
D="$(cd "$(dirname "$0")" && pwd)"
N=/home/ubuntu/.nvm/versions/node/v14.21.3/bin/node
[ -x "$N" ] || { echo "STOP: $N not found (Node 14.21.3 via nvm)"; exit 1; }
sudo -v || exit 1
# if curl -s -o /dev/null -m 2 http://127.0.0.1:3058/ || curl -s -o /dev/null -m 2 http://127.0.0.1:4200/; then   (earlier: also stopped a re-run while the services themselves held the ports)
busy=0
systemctl is-active --quiet sumitra-server || ! curl -s -o /dev/null -m 2 http://127.0.0.1:3058/ || busy=1
systemctl is-active --quiet sumitra-ui     || ! curl -s -o /dev/null -m 2 http://127.0.0.1:4200/ || busy=1
if [ $busy = 1 ]; then
  echo "STOP: port 3058 or 4200 is still in use - press Ctrl+C in the terminals running 'npm start' and 'ng serve' first."
  ss -ltnp 2>/dev/null | grep -E ':3058 |:4200 '
  exit 1
fi
# The UI service serves the production build. Build it if it is missing or older than the UI code
# (earlier: built only when missing - an old build left in dist/app from another project was served as it was)
UIDIR="$D/../application/ui"
# if [ ! -f "$UIDIR/dist/app/index.html" ]; then   (earlier)
if [ ! -f "$UIDIR/dist/app/index.html" ] || [ -n "$(find "$UIDIR/src" "$UIDIR/angular.json" -newer "$UIDIR/dist/app/index.html" -print -quit)" ]; then
  bash "$D/build_ui.sh" || exit 1
fi
sudo cp "$D/sumitra-server.service" "$D/sumitra-ui.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable sumitra-server sumitra-ui
sudo systemctl restart sumitra-server sumitra-ui   # picks up changed service files on a re-run
sleep 5
echo "server: $(systemctl is-active sumitra-server)  $(curl -s -m 3 http://127.0.0.1:3058/ || echo 'not answering yet')"
# echo "ui:     $(systemctl is-active sumitra-ui)  (compiling - check: journalctl -u sumitra-ui -f  for 'Compiled successfully')"   (earlier: ng serve)
echo "ui:     $(systemctl is-active sumitra-ui)  $(curl -s -o /dev/null -m 3 -w 'HTTP %{http_code}' http://127.0.0.1:4200/maps || echo 'not answering yet')"
echo "After a UI change (including src/config/config.ts):  bash deploy/build_ui.sh"
echo "Stop / start / restart:  sudo systemctl stop|start|restart sumitra-server   (same for sumitra-ui)"
echo "Logs:                    journalctl -u sumitra-server -f"
