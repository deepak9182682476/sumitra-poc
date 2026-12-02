# SUMITRA C2 — run it locally against the integrator simulator

Package `sumitra_c2_local_2026-11-30.zip`, made from the running C2 laptop on 30 Nov 2026.
Quick start: §5 (steps) · §4 (logins) · §9 (every control → endpoint) · §12 (what was tested).
Purpose: the integrator team runs the C2 application **on their own PC, offline**, against their
integrator simulator, and presses every camera and UAV control end to end.
Nothing in the code was changed for this package (see §9 for the two text-only exceptions).

---

## 1. What is in the zip

| Folder | What |
|---|---|
| `application/ui/` | Angular 10 UI — complete source, `package.json`, `package-lock.json`, `angular.json` |
| `application/server/` | Node / Express API + WebSocket + Kafka consumer — complete source, `package.json`, `package-lock.json`, `.env.local.example` |
| `application/server/uploads/language.json` | UI texts (served at `/translation`); **required**, otherwise labels show `undefined` |
| `database/schema.sql` | `pg_dump --schema-only` of the C2 database (made portable, see §9) |
| `database/seed.sql` | Minimal reference data + two local test logins (§4) |
| `map-tiles/` | Small sample of the offline map + a tiny tile server (§6) |
| `optional/streaming_server/` | Python MJPEG proxy for the Slew TI / UAV video panels — optional (§7) |
| `RUN_LOCAL.md` | This file |

**Not included, on purpose:** `node_modules`, `dist`, `.git`, the real `.env`, real passwords / keys / tokens,
production data (alarms, tracks, events, visitors, evidence images, route files, queued DB writes), video files,
the full offline map (several GB — §6).

---

## 2. Versions on the machine where it runs

| Part | Version |
|---|---|
| OS | Ubuntu 24.04.5 LTS |
| Node.js | **v14.21.3** (use exactly this major: Angular 10 / webpack 4 build) |
| npm | **6.14.18** (comes with Node 14.21.3) |
| Angular CLI | 10.0.8 (Angular 10.0.14, TypeScript 3.9.10, webpack 4.43.0) — installed by `npm ci` |
| PostgreSQL | 18.6 (the package also loads on 16 — tested, §10) |
| PostGIS | 3.6.4 (any PostGIS 3.x) |
| Extensions in the DB | `plpgsql`, `postgis` |
| Map tile server | Docker `cvpr/openstreetmap-tile-server` on port 6090 (replaced by the sample here) |
| Python (optional video) | 3.12 |

---

## 3. All parts and how they connect

```
 Browser ──► UI  :4200 (ng serve)
   │            │ config: application/ui/src/config/config.ts
   │            ├─► C2 API      http://<this PC>:3058      (server; login, alarms, zones, track history)
   │            ├─► C2 alarms   ws://<this PC>:8082         (server WebSocket: new alarms, tracks)
   │            ├─► Camera API  http://<INTEGRATOR_HOST>:8000   (integrator)
   │            ├─► UAV API     http://<INTEGRATOR_HOST>:7999   (integrator)
   │            ├─► Map tiles   http://<this PC>:6090/tile/{z}/{x}/{y}.png
   │            └─► Video       http://<this PC>:5004/stream?ip=...  (optional streaming server)
 Server :3058 ──► PostgreSQL :5432  (database bhuj_local)
             └─► Kafka <INTEGRATOR_HOST>:9092  topics radar_processed, drone_telemetry
```

| Part | Needed for the control test? | Where it comes from |
|---|---|---|
| UI (Angular) | **yes** | `application/ui` |
| Server (Node/Express) — REST `:3058`, WebSocket `:8082` | **yes** | `application/server` |
| PostgreSQL + PostGIS | **yes** | `database/schema.sql` + `seed.sql` |
| Kafka `radar_processed` (radar tracks → map + alarms) | **yes** (alarms only appear from radar) | integrator simulator `<INTEGRATOR_HOST>:9092` |
| Kafka `drone_telemetry` (drone on the map) | optional (UI also polls `:7999/telemetry`) | integrator simulator |
| Camera API `:8000`, UAV API `:7999` | **yes** | integrator simulator |
| Login (JWT) | **yes** | `users` table (§4); the server signs tokens with `JWT_SECRET_KEY` |
| Map tiles | no (map works, background empty without them) | `map-tiles/` sample (§6) |
| Video `:5004` | no | `optional/streaming_server` (§7) |
| ROS adapters (`ROS_WEB_URL`, `WEB_ROS_URL`) | no | old system — not running; only UGV / video-clip features call them |
| Legacy TCP 3250/3251, port 5000, direct SDE UDP | **no — keep off** | `LEGACY_PEER_CALLS=off` |

**Database** `bhuj_local` (production name: `bhuj`), extensions `plpgsql` + `postgis`.
Tables the server reads/writes: `zone`, `sensors`, `uav`, `ugv`, `site_dim`, `system_configuration`,
`system_mapped_config`, `assignment_rules`, `active_time_config`, `users`, `user_roles`, `alarms`, `alarm_events`,
`alarm_tail`, `track_points`, `notification`, `camera_info`, `map_config`, `save_search`, `rndf_configuration`,
`visitors_info`, `tbl_external_alarm_obj_transaction`. The schema has 40 tables in all; the others are unused.

---

## 4. Test logins

| User | Password | Role | When |
|---|---|---|---|
| `operator` | `Operator#2026` | 2 = Operator | Normal operator view: alarm list, acknowledge, all camera / UAV controls |
| `localadmin` | `LocalTest#2026` | 1 = Super user | Adds the header alarm search and the configuration screens |

Sign in with the **person icon** at the top right of the header (title "Login"). The UI does not sign in by itself
(a function for that exists in `header.component.ts:286` but nothing calls it).

Both exist only in `database/seed.sql` (bcrypt hashes made for this kit). They are not real accounts.
Note: every API call is refused after `active_time_config.end_time` = **2 June 2027** (copied from the site).
To extend: `UPDATE active_time_config SET end_time = '2030-12-31';`

---

## 5. Steps on a clean Ubuntu 22.04 / 24.04

> Steps 5.1 and the two `npm ci` need internet (packages). Everything after that runs offline.

### 5.1 Install the tools (one time, needs internet)

```bash
sudo apt update
sudo apt install -y curl unzip build-essential python3 postgresql postgis
# PostGIS package name if the line above does not find it:  postgresql-16-postgis-3  (Ubuntu 24.04)
#                                                            postgresql-14-postgis-3  (Ubuntu 22.04)

# Node 14.21.3 (+ npm 6.14.18) through nvm
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.nvm/nvm.sh
nvm install 14.21.3
nvm use 14.21.3
node -v     # v14.21.3
npm -v      # 6.14.18
```

### 5.2 Unzip

```bash
mkdir -p ~/sumitra && cd ~/sumitra
unzip ~/Downloads/sumitra_c2_local_2026-11-30.zip
cd sumitra_c2_local_2026-11-30
```

### 5.3 Create and load the database

Pick a local DB password (the example uses `change-me-local`):

```bash
sudo -u postgres psql -c "CREATE ROLE sumitra LOGIN PASSWORD 'change-me-local';"
sudo -u postgres psql -c "CREATE DATABASE bhuj_local OWNER sumitra;"
sudo -u postgres psql -d bhuj_local -c "CREATE EXTENSION postgis;"          # needs the postgres superuser

export PGPASSWORD=change-me-local
psql -h localhost -U sumitra -d bhuj_local -v ON_ERROR_STOP=1 -q -f database/schema.sql
psql -h localhost -U sumitra -d bhuj_local -v ON_ERROR_STOP=1 -q -f database/seed.sql
psql -h localhost -U sumitra -d bhuj_local -c "select user_name from users;"   # operator, localadmin
unset PGPASSWORD
```
The seed prints a few `setval` results (numbers) — that is normal: it sets the id counters.

### 5.4 Server (API :3058, WebSocket :8082)

```bash
cd application/server
cp .env.local.example .env
nano .env
#   DB_PASSWORD=change-me-local        (what you chose in 5.3)
#   JWT_SECRET_KEY=<any long random text>   e.g. output of:  openssl rand -hex 32
#   INTEGRATOR_HOST=127.0.0.1          (address of the integrator simulator; 127.0.0.1 = this PC)
#   LEGACY_PEER_CALLS=off              (keep off)
npx -p npm@8.19.4 npm ci                # needs internet; ~1-2 min (see note)
node server.js
```

Expected:
```
Server listening on http://0.0.0.0:3058
WebSocket server is listening on port 8082
[legacy peer call skipped] ...             (normal: old calls are switched off)
```
Note: the server's `package-lock.json` is in npm 7+ format (lockfileVersion 3), which npm 6 cannot read
(`npm ci` fails with "Cannot read property ... of undefined"). `npx -p npm@8.19.4 npm ci` installs exactly the
locked versions with npm 8, which runs on Node 14. The UI's lock file is npm 6 format: plain `npm ci` there.

Until the simulator's Kafka broker is up the server prints `ECONNREFUSED <INTEGRATOR_HOST>:9092` lines and keeps
retrying; that is expected. Once it connects it prints `Connected to Kafka`.
Leave it running; use a new terminal for the next steps.

### 5.5 UI (:4200)

Set the integrator address — **one line** — in `application/ui/src/config/config.ts`:

```ts
INTEGRATOR_HOST: '127.0.0.1',   // was '192.168.3.158' (camera API :8000 and UAV API :7999 are built from it)
```

Everything else in that file follows the address the browser uses (`window.location.hostname`), so nothing else needs editing.

```bash
cd application/ui
npm ci                                  # needs internet; ~3-5 min
npx ng serve --host 0.0.0.0 --port 4200 --disable-host-check
```

Wait for `Compiled successfully` (first build ~1-2 min).

### 5.6 Map tiles (optional, :6090)

```bash
cd map-tiles
node serve-tiles.js
```

### 5.7 Open

Open **http://localhost:4200** (or `http://<this PC's IP>:4200` from another PC on the network).
The map opens on the Sundarbans with the 4 zones from the seed. Sign in (§4) with the person icon, top right.
Tick **Slew TI** and **UAV** at the top left of the map to open the video / control panels.
Status badges: `CAM LINK UP` (camera API reachable), `LINK UP` (UAV API reachable).

Alarms: a radar track on Kafka `radar_processed` becomes an alarm card (left) and a red dot on the map; the bell counts it.
On the card: ✓ acknowledges it; **after acknowledging** (Manual mode) the card shows **Assign UAV** and **Return Home**.

---

## 6. Map tiles

The real map background comes from a Docker OpenStreetMap tile server built from the whole India extract
(`cvpr/openstreetmap-tile-server`, port 6090, several GB, hours to import) — too big for this zip.

`map-tiles/tiles/` holds a **sample** copied from it (3,489 tiles, 31 MB): India at zoom 3–9 and the Sundarbans
area 88.0–89.8 E, 21.3–22.8 N around the start view (88.85 E, 22.05 N) at zoom 10–12. `node serve-tiles.js` serves it on the same URL the C2 uses,
`http://<this PC>:6090/tile/{z}/{x}/{y}.png`. Outside the sample (or zoomed in past 12) the background is empty;
zones, radar tracks, alarms and the drone still draw. Without the tile server the map works the same, with an
empty background. The **Satellite** layer uses ArcGIS online and needs internet.

Full offline map (if wanted): see `docker_offline_map_setup` steps (pull `cvpr/openstreetmap-tile-server`, import
`india-latest.osm.pbf`, run with `-p 6090:80 -e ALLOW_CORS=enabled`).

---

## 7. Video (optional)

The Slew TI / UAV video panels show `http://<this PC>:5004/stream?ip=<key>` (MJPEG proxy). The integrator guide
treats video as out of scope; all controls work without it.

```bash
cd optional/streaming_server
cp config.local.example.json config.json     # app_host 0.0.0.0, port 5004
# put the simulator's RTSP links (or local .mp4 files) under cameras.connection_details:
#   "192.168.3.197": Slew TI day camera,  "192.168.144.33": UAV camera  (keys the UI asks for)
python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt   # needs internet
python3 src/app.py
```

---

## 8. What can be switched off for a local run

| Part | How | Effect |
|---|---|---|
| Legacy calls to the other PC (port 5000 RTL / take-off / command / recording, TCP 3250/3251, direct SDE UDP route `/api/uav`) | `.env`: `LEGACY_PEER_CALLS=off` (default) | nothing sent; logs `[legacy peer call skipped]`; `/api/uav/*` answers 410 |
| ROS adapters | leave `ROS_WEB_URL` / `WEB_ROS_URL` pointing at nothing | only UGV / video-clip features call them; they fail quietly |
| Recorded videos, evidence images | `VIDEOS_URL`, `EVIDENCE_PATH` (any folder) | only alarm video / evidence screens use them |
| Kafka drone telemetry | `.env`: `DRONE_TELEMETRY_KAFKA=off` | drone position from `GET :7999/telemetry` polling only |
| Auto mode switching / auto-UAV | `.env`: `AUTO_MODE_SWITCH=off` (default) | operator stays in Manual (default) |
| Map tiles | do not run `serve-tiles.js` | empty map background |
| Video | do not run the streaming server | video panels stay black; controls still work |
| UI → integrator header | `config.ts`: `SEND_X_CLIENT: false` | drops `X-Client: sumitra-c2` (only if a browser CORS error appears) |
| Bearer token | `config.ts`: `INTEGRATOR_API_TOKEN: '<token>'` | sent to both :8000 and :7999 when the site has auth on |

---

## 9. Controls map — every camera and UAV control

Paths under `application/ui/src/app/`. `ds` = `services/data.service.ts`, `maps` = `pages/maps/maps.component`,
`sidebar` = `layout/sidebar/sidebar.component`. Camera base `http://<INTEGRATOR_HOST>:8000`, UAV base `:7999`.
All requests go through `shared/interceptor/http-interceptor.ts` (X-Client header, optional Bearer token,
timeouts 8 s for `/visual_track/*`, 3 s otherwise).

### Camera (Slew TI panel and alarm card)

| Control (where) | Request | Handler | Call |
|---|---|---|---|
| Alarm card **Slew TI** (violet icon) | `POST /ptz {"track_id": N}` | `sidebar.html:93` → `sidebar.ts:870 showSlewTI` → `:941 setAutoPTZControl` | `ds:320 cameraSlewOnce` |
| ▶ Start Tracking | `POST /track/start {"track_id": N}` | `maps.html:133,164` → `maps.ts:4947 startTrack` | `ds:292 startContinuousTrack` |
| ■ Stop Tracking | `POST /track/stop` | `maps.html:134,165` → `maps.ts:4980 stopTrack` | `ds:298 stopContinuousTrack` |
| ⌂ Return Home | `POST /home` | `maps.html:135,166` → `maps.ts:5004 returnHome` | `ds:304 returnCameraHome` |
| ◎ Manual Lock | `POST /tracker {"mode":"manual_lock"}` | `maps.html:136,169` → `maps.ts:4898 manualTrack` | `ds:278 doAutoTrack` |
| Cancel Track | `POST /tracker {"mode":"cancel"}` | `maps.html:137,170` → `maps.ts:4910 cancelTrack` | `ds:278 doAutoTrack` |
| Auto acq. Start / Stop | `POST /tracker {"mode":"auto_start"/"auto_stop"}` | `maps.html:217,218` → `maps.ts:5826 autoAcquire` | `ds:278 doAutoTrack` |
| PTZ **Submit** (pan / tilt / zoom) | `POST /track/stop` then `POST /move {"pan","tilt","zoom_distance_m"}` (no `gimbal_mode`) | `maps.html:221` → `maps.ts:5766 submitPTZControls` | `ds:298`, `ds:329 cameraMove` |
| Status badges CAM LINK / TRACKING N / LOCK | `GET /health` every 5 s | `maps.ts:2967 pollCamHealth` | `ds:324 cameraHealth` |

### UAV (UAV panel, UAV controls and alarm card)

| Control (where) | Request | Handler | Call |
|---|---|---|---|
| Alarm card **Assign UAV** (shown after ✓ acknowledge, Manual mode) | `POST /fly_track {"track_id": N}` | `sidebar.html:115` → `sidebar.ts:660 assignToResponse_map` → `maps.ts:3116 onAlarmCardUavCommand` | `ds:118 droneFlyTrack` |
| **Pursue** | `POST /fly_track {"track_id": N}` | `maps.html:308` → `maps.ts:3047 uavPursue` | `ds:118 droneFlyTrack` |
| **Stop** (radar pursuit) | `POST /stop_tracking` | `maps.html:309` → `maps.ts:3391 uavStopTracking` | `ds:132 droneStopTracking` |
| **RTL** (also alarm card Return Home) | `POST /rtl` | `maps.html:310` → `maps.ts:3147 uavRtl` | `ds:129 droneRtl` |
| **Fly To** lat / lon (+ alt) | `POST /fly_to {"latitude","longitude","altitude"}` | `maps.html:323` → `maps.ts:3078 uavFlyTo` | `ds:121 droneFlyTo` |
| **Set** altitude | `POST /set_altitude {"altitude"}` | `maps.html:330` → `maps.ts:3093 uavSetAltitude` | `ds:126 droneSetAltitude` |
| Pad ↑ ↓ ← → | `POST /move/forward·backward·left·right` | `maps.html:350-353` → `maps.ts:3467 uavMove` | `ds:172 droneMove` |
| Turn ⟲ ⟳ | `POST /move/yaw_left·yaw_right` | `maps.html:365,366` → `maps.ts:3467 uavMove` | `ds:172 droneMove` |
| Camera pad up / down / zoom in / out | `POST /camera/up·down·zoom_in·zoom_out` | `maps.html:338-341` → `maps.ts:3488 uavCamera` | `ds:177 droneCamera` |
| Detection on / off | `POST /visual_track/detection {"enabled": true/false}` | `maps.html:239,240,266,267,292,295` → `maps.ts:3161 setUavDetection` | `ds:152`, `ds:157` |
| **Click a boat** in the UAV video | `POST /visual_track/select {"x","y","video_width","video_height"}` | `maps.html:247` → `maps.ts:3242 onUavVideoClick` | `ds:165 droneTrackPixel` |
| Stop visual tracking ⊘ | `POST /visual_track/stop` | `maps.html:242,269,301` → `maps.ts:3455 uavStopTargetTracking` | `ds:144 uavStopTargetTracking` |
| LINK UP / mode badge, drone on map | `GET /health`, `GET /telemetry` (+ Kafka `drone_telemetry`) | `maps.ts:3531 pollUav` | `ds:184`, `ds:181` |

Buttons blocked while `auto_mode` = `VISUAL_TRACKING`: Pursue, Stop, Fly To, Set, pad, turn, alarm-card Assign UAV.
RTL is always enabled.

---

## 10. Changes made only for this package (no behaviour change)

1. **Browser-storage key**: the fixed 16-character key the UI uses to encrypt its own stored login in the browser
   (AES-128, the key text is also the IV) is replaced by another 16-character text, `'LOCALTESTKEY2026'`, in all five
   places that use it (`shared/interceptor/http-interceptor.ts`, `services/common.service.ts`,
   `layout/header/header.component.ts` ×3). Same length and same text everywhere, so the UI behaves the same
   (checked: sign-in and every control work, §12).
2. **Test file**: an old sample login token in `layout/header/header.component.spec.ts` replaced by
   `SAMPLE-TOKEN-REMOVED` (tests only, not built into the app).
3. **schema.sql**: four dump lines removed so it loads on PostgreSQL 14–18 without superuser rights:
   `\restrict` / `\unrestrict` (pg_dump 18 bookkeeping), `SET transaction_timeout` (PostgreSQL 17+ only),
   `COMMENT ON EXTENSION postgis` (needs the extension owner). Tables, columns, indexes, functions: unchanged.
4. **Seed**: `sensors.username` / `sensors.password` (camera logins) set to NULL; `visitors_info` and all
   alarms / tracks / events left out.
5. **Folders kept empty**: `server/images`, `rndf_files`, `map_files`, `logs`; `query_queue/records.json` = `[]`.

---

## 11. Needs internet / cannot be checked without the simulator

Needs internet: `apt install`, nvm / Node download, both `npm ci`, `pip install` (video), the **Satellite** map
layer (ArcGIS online), the full OpenStreetMap import. Everything else runs offline.

Needs the integrator simulator: every camera / UAV control (§9), Kafka alarms and tracks, the drone on the map.

## 12. Test record (packager, 30 Nov 2026)

Followed §5 from an **empty folder** with the zip, on Ubuntu 24.04, **Node 14.21.3 / npm 6.14.18**, PostgreSQL 16.15 +
PostGIS 3.4.2, Chromium (Playwright). A stand-in for the integrator simulator answered on 127.0.0.1:8000 and :7999
as in UI_INTEGRATION_GUIDE v3.1 and recorded every request.

| Step | Result |
|---|---|
| 5.3 database: role, DB, `CREATE EXTENSION postgis`, `schema.sql`, `seed.sql` | OK — 40 tables, 4 zones, 2 users |
| 5.4 server: `npx -p npm@8.19.4 npm ci` (836 packages), `node server.js` | OK — API :3058, WebSocket :8082, DB connected, legacy calls skipped |
| Logins through `POST /api/auth/login` | `operator` OK (role 2), `localadmin` OK (role 1), wrong password refused |
| 5.5 UI: `npm ci` (1755 packages), `ng serve` | OK — compiled with Node 14, no extra flags |
| 5.6 tiles: `node serve-tiles.js` | OK — tile served with `Access-Control-Allow-Origin: *`; outside the sample 404 |
| Sign in through the login dialog (`operator`) | OK; labels loaded (no `undefined`); zones drawn |
| Radar track → alarm: one `radar_processed` message given to the server's own Kafka handler | stored in `alarms`, card + map dot appear live, bell shows 1 |
| ✓ Acknowledge on the card | stored; bell back to 0; Assign UAV / Return Home appear |
| **Every control in §9 (29), real clicks** | **29 / 29 sent exactly the request in the table**, all with `X-Client: sumitra-c2` |
| PTZ Submit | `/track/stop` then `/move {"pan":45}` — no `gimbal_mode` |
| While `VISUAL_TRACKING` | movement buttons blocked (nothing sent); RTL and Stop visual tracking work |

**Not checked here:** a real Kafka broker (none can run in the test machine — the server's Kafka handler was driven
directly with one message instead); the integrator's real simulator; `drone_telemetry` over Kafka; the video
streaming server; PostgreSQL 18 (the site's version — the dump comes from it, so it loads there too); Ubuntu 22.04;
the `apt` / `nvm` install commands themselves (tools were already present or fetched the same way).
