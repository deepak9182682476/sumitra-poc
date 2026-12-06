#!/bin/bash
# Builds the production UI (application/ui/dist/app) that the sumitra-ui service serves, then restarts the service.
#   bash ~/Documents/Sunderban/bhuj_poc/deploy/build_ui.sh
# Run it after any UI change, including src/config/config.ts (integrator address etc.). Takes about 2 minutes.
# The running UI keeps serving the old build until the new one is complete.
set -u
D="$(cd "$(dirname "$0")" && pwd)"
UI="$D/../application/ui"
N=/home/ubuntu/.nvm/versions/node/v14.21.3/bin/node
[ -x "$N" ] || N="$(command -v node)"
cd "$UI" || exit 1
rm -rf dist/app.new
echo "Building the UI (about 2 minutes)..."
if ! NG_CLI_ANALYTICS=false "$N" --max-old-space-size=4096 node_modules/@angular/cli/bin/ng build --configuration site --output-path dist/app.new > /tmp/sumitra_ui_build.log 2>&1 \
   || [ ! -f dist/app.new/index.html ]; then
  echo "BUILD FAILED - the UI keeps running the previous build. Errors:"
  grep -E "ERROR|error TS" /tmp/sumitra_ui_build.log | head -20
  echo "Full log: /tmp/sumitra_ui_build.log"
  exit 1
fi
rm -rf dist/app.old
[ -d dist/app ] && mv dist/app dist/app.old
mv dist/app.new dist/app
rm -rf dist/app.old
echo "Built: $(du -sh dist/app | cut -f1) in application/ui/dist/app"
if systemctl is-enabled --quiet sumitra-ui 2>/dev/null; then
  sudo systemctl restart sumitra-ui && echo "sumitra-ui restarted - reload the browser page."
fi
