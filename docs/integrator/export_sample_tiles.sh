#!/usr/bin/env bash
# Copies a SMALL sample of map tiles from the local offline tile server (docker osm-tiles-india, port 6090)
# for the integrator's local test kit. READ ONLY for the tile server; writes only into the output folder.
#   India overview: zoom 3-9     Sundarbans (around the C2 start view): zoom 10-12
# Run:  bash ~/Documents/Sunderban/bhuj_poc/docs/integrator/export_sample_tiles.sh
set -u
SRC="http://localhost:6090/tile"
OUT="$HOME/Documents/Sunderban/bhuj_poc/docs/integrator/local_collect/tiles"
rm -rf "$OUT"; mkdir -p "$OUT"
curl -s -m 5 -o /dev/null -w "%{http_code}" "$SRC/0/0/0.png" | grep -q 200 || { echo "Tile server on :6090 is not answering - start it: docker start osm-tiles-india"; exit 1; }

python3 - "$SRC" "$OUT" <<'PY'
import math, os, sys, urllib.request
src, out = sys.argv[1], sys.argv[2]
def tx(lon, z): return int((lon + 180.0) / 360.0 * 2 ** z)
def ty(lat, z):
    r = math.radians(lat)
    return int((1.0 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2.0 * 2 ** z)
areas = [((68.0, 6.0, 98.0, 37.5), range(3, 10)),      # India overview
         ((88.0, 21.3, 89.8, 22.8), range(10, 13))]    # Sundarbans: map start view (88.85 E, 22.05 N, zoom 10)
todo = []
for (w, s, e, n), zooms in areas:
    for z in zooms:
        for x in range(tx(w, z), tx(e, z) + 1):
            for y in range(ty(n, z), ty(s, z) + 1):
                todo.append((z, x, y))
print("tiles to copy:", len(todo), "(first time the server may need to draw some of them - this can take a few minutes)")
ok = 0
for i, (z, x, y) in enumerate(todo, 1):
    p = os.path.join(out, str(z), str(x)); os.makedirs(p, exist_ok=True)
    try:
        data = urllib.request.urlopen(f"{src}/{z}/{x}/{y}.png", timeout=120).read()
        open(os.path.join(p, f"{y}.png"), "wb").write(data); ok += 1
    except Exception as ex:
        print("  skipped", z, x, y, ex)
    if i % 50 == 0: print(f"  {i}/{len(todo)}")
print("copied", ok, "of", len(todo))
PY
( cd "$(dirname "$OUT")" && tar czf tiles_sample.tgz tiles && du -sh tiles_sample.tgz )
echo "Done."
