# SUMITRA C2 — changes for the integrator review (2026-11-30)

Reply to `REVIEW_REPLY_2026-11-30.md`, built against `UI_INTEGRATION_GUIDE.md` v3.1.
Paths are relative to this zip (`application/ui/...` = Angular UI, `application/server/...` = Node backend).
Line numbers are those of the files in this zip.

Integrator address used: **192.168.3.158** (current DHCP address from your reply; we will switch to the
fixed site address when you send it). Auth: **off** (no token configured).

## Summary

| Item | Status |
|---|---|
| M1 One setting for the integrator address | Done |
| M2 Gimbal-mode selector removed, `gimbal_mode` never sent | Done |
| M3 Bearer token on both :8000 and :7999 | Done |
| M4 Client timeouts 3 s / 8 s | Done |
| `X-Client: sumitra-c2` header | Done (with an on/off switch) |
| S1 Select result handling | Done |
| S2 Radar Stop blocked during visual tracking | Done |
| S3 Camera state shown, PTZ Submit warns during a lock | Done |
| S4 Old backend paths switched off | Done (switched off, code kept) |
| S5 Coasted tracks | **Not done** (open, see below) |
| S6 Speed labelled m/s | Done |

## Must fix

### M1 — integrator address from one setting
- `application/ui/src/config/config.ts:8` — new `INTEGRATOR_HOST: '192.168.3.158'`.
  `:49-51` build `CAMERA_API` (`http://<host>:8000`), `DRONE_API` (`http://<host>:7999`) and `PEER_IP` from it.
  The old fixed values stay as comments.
- `application/server/app/config/env.js:34-39` — `INTEGRATOR_HOST` from `.env` (default 192.168.3.158)
  gives the Kafka broker (`<host>:9092`) and `peer_host`. `KAFKA_BROKERS` / `PEER_HOST` still override it.
- So on site: change `INTEGRATOR_HOST` in `config.ts` and in the backend `.env` (see `.env.example`).
- Not changed: `stream_urls.DAY ...?ip=192.168.3.197` (`config.ts:57`). That `ip=` is the camera key in our
  own streaming server's config, not the integrator address.
- Tested: UI build; in a browser every camera/drone request went to `192.168.3.158:8000` / `:7999`;
  backend `env.js` loaded with and without `INTEGRATOR_HOST` (Kafka `192.168.3.158:9092`, `10.0.0.9:9092`).

### M2 — gimbal_mode
- `application/ui/src/app/pages/maps/maps.component.html:203` — Mode selector removed (kept as an HTML comment).
- `application/ui/src/app/pages/maps/maps.component.ts:5752` — `body.gimbal_mode = ...` commented out.
- Tested: PTZ Submit with Pan ticked sent `POST /track/stop {}` then `POST /move {"pan":45}`.

### M3 — Bearer token on both services
- `application/ui/src/app/shared/interceptor/http-interceptor.ts:33-38` — requests whose URL starts with
  `CAMERA_API` or `DRONE_API` get `Authorization: Bearer <INTEGRATOR_API_TOKEN>` when a token is set
  (`config.ts:35`, empty = auth off; the older `DRONE_API_TOKEN` name is still read as a fallback).
  Requests to our own backend are not touched.
- Tested: a build with a dummy token sent `Authorization: Bearer <dummy>` on `:8000/health`,
  `:7999/health` and `:7999/telemetry`; with no token, no `Authorization` header.

### M4 — client timeouts
- `http-interceptor.ts:43-58` — 8 s for `/visual_track/*`, 3 s for everything else
  (`config.ts:40-41`). A timeout is reported as status 0, which the screens already show as
  "<server> not reachable".
- Tested against a fake server: a camera call answered after 5 s → "Camera server not reachable" after ~3.5 s;
  `/visual_track/select` answered after 5 s → success (within 8 s).

### X-Client header
- `http-interceptor.ts:40` — `X-Client: sumitra-c2` on every request to :8000 and :7999.
  Switch: `SEND_X_CLIENT` in `config.ts:38` (set `false` if a browser CORS preflight rejects it).
- Tested: present on every camera/drone request in the browser test.

## Should improve

### S1 — select result handling
- `maps.component.ts:3294-3300` — in `drone_api` mode a 2xx always means locked; the `LOCK_FAILED` / `PENDING`
  checks run only in the old ICD mode.
- `maps.component.ts:3333-3366` — errors:
  `422` with `result: TARGET_MISMATCH` (or `drone_status: Target_Mismatch`) → "Click inside a detection box.";
  other `422` → the server's `message`; both unlock the drone controls (`auto_mode` from the answer, else IDLE).
  `504` → "Locking… Use Stop visual tracking or RTL", moves stay blocked (VISUAL_TRACKING until `/health` says otherwise).
  `409` → the server's `message`. `400` → the server's `message`.
- Tested in the browser through the real video-click handler against fake answers (200, 422 ×2, 504, 409, 400).

### S2 — radar Stop during visual tracking
- `maps.component.ts:3370-3374` — `uavStopTracking()` sends nothing while visual tracking is on and points
  to "Stop visual tracking" / RTL. `maps.component.html:309` — the button is greyed (`locked-btn`).
- Tested: in VISUAL_TRACKING no `/stop_tracking` was sent and the button was greyed; in IDLE one `/stop_tracking` was sent.

### S3 — camera state
- `maps.component.ts:2951-2960` — `tracking_active_track_id` and `visual_lock.commanded` from `GET :8000/health`
  (already polled every 5 s); `/tracker` answers update the lock state at once and re-read health.
- `maps.component.html:155-156` — "TRACKING <id>" and "LOCK" next to CAM LINK in the PTZ header.
- `maps.component.ts:5754-5757` — PTZ Submit with pan/tilt during a lock: warning
  "Camera is locked on a target. Press Cancel lock first." and nothing is sent (our choice of your two options).
- Tested: fake health with `visual_lock.commanded: "manual_lock"` → both badges shown, Submit sent 0 requests.

### S4 — old backend paths
Switched off by one setting, `LEGACY_PEER_CALLS` (default `off`, `env.js:43`); the code is kept.
- `application/server/app/controllers/response.js:13-34` — TCP links to the other PC (3250 commands, 3251 status)
  are skipped and logged `[legacy peer call skipped] ...`; the Zmotion link (localhost:9095) is not affected.
- `response.js:1115, 1135, 1154` — port-5000 `/rtl`, `/takeoff`, `/command` skipped.
- `application/server/app/service/topic.js:288` — port-5000 `/start|stop/record` skipped.
- `application/server/app/routes/uav.js:8-12` — direct SDE route: no UDP ports bound, every `/api/uav/*` answers
  `410`. (The UI only uses it when `UAV_CONTROL: 'icd'`; it is `'drone_api'`.)
- Tested: backend loaded → `[legacy peer call skipped] TCP status link 192.168.3.158:3251`;
  `POST /api/uav/command` → 410.

### S5 — coasted tracks — not done
Not changed yet: it changes when alarms are raised, so it is waiting for our decision.

### S6 — Speed in m/s
- `application/ui/src/app/pages/maps/track-history.component.html:176, 204` and
  `track-history.component.ts:471, 485, 536` — "Max Speed (m/s)", "Avg speed … m/s", and the same in CSV / print.
  The value is the radar's `track.velocity` (stored by `application/server/app/controllers/map.js:234`).

## Validation

| Check | Result |
|---|---|
| UI production build (`ng build`) | Passes |
| Lint (`tslint`) on the new interceptor | Clean |
| Existing UI unit tests (`ng test`) | Could not run: the test setup already fails to compile (21 TypeScript errors in older code, e.g. `moment` imports, `require` in `maps.component.ts:50`); none in the changed lines |
| Backend syntax check (`node --check`) on changed files | Passes |
| Browser tests against a fake integrator (no hardware) | All cases above pass |
| `validate_ui_api.py` (safe level) | **Not run**: 192.168.3.158 not reachable from our laptop on 30 Nov (different network; ping 100 % loss, health timed out). We will run it against the address you send for the joint test. No `validate_results.json` included. |

## Open questions for the integrator team
1. **Fixed site address** — we use 192.168.3.158 until you send it.
2. **`X-Client` and CORS** — your answer to Q2 confirmed `content-type, auth-token, authorization` in the
   preflight. Please confirm `X-Client` is allowed too (we can switch it off in one line if not).
3. **S5** — our decision is pending; tell us if you need it before the joint test.
4. **Network for the joint test** — which network/address should our laptop use to reach your simulators?

## Not included in this zip
`node_modules/`, `dist/`, `.git/`, logs, uploads, images, map files, and the real `.env`
(see `application/server/.env.example`). One browser-storage key in `http-interceptor.ts:15` (older code, not
part of this change) is masked as `<REDACTED ...>` in this copy only.
