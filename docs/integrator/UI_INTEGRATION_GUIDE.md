# C2 / UI Integration Guide — Sundarbans POC Integrator

**Version 3.1 — 2026-11-30.** For the C2 / UI team. (v3.1: answers to the UI team's integration report, `gimbal_mode` guard.)
Every request and response below was taken from the running services (simulated
drone and camera), not written from memory. `validate_ui_api.py` in this folder
re-checks them against any running integrator.

What is in this folder:

| File | Use |
|---|---|
| `UI_INTEGRATION_GUIDE.md` (this file, `.html` beside it) | The contract: how to connect, every call, every response, the rules for buttons |
| `openapi/camera_api.json`, `openapi/uav_api.json` | OpenAPI 3 definitions of exactly the calls in this guide. Import into Postman / Insomnia, or generate typed clients |
| `examples/*.json` | One real message of each Kafka topic |
| `validate_ui_api.py` | Checks a running integrator against this guide (Python 3, no packages needed) |
| `README.md` | How to use the folder, including with an AI coding assistant |

Out of scope: the live EO/IR video and the UAV video (C2 plays RTSP directly from
the camera and the drone); the integrator's own test, debug and calibration pages.

---

## 1. What changed since the v2.1 specification

If you built against an earlier copy, these are the differences:

1. **UAV click-to-track follows SDE Spotter ICD Rev 03** (§5.6): detection is switched on
   automatically before a select; a click that misses a detected object returns
   `422` with `"result": "TARGET_MISMATCH"`; stopping waits for the drone to confirm
   (`visual_lock: "STOPPING"`); new fields `drone_detection_status` and
   `drone_track_status` everywhere the mission state is reported.
2. **UAV raw ICD command** `POST /command` and per-drone telemetry `GET /telemetry/{drone_key}` (§5.3, §5.5).
3. **Camera zoom buttons**: `POST /zoom/step`, `POST /zoom/preset`, `GET /zoom/presets` (§4.6–4.8).
4. **Camera visual lock**: `/tracker` also accepts `{"track_id": N}` (radar tracking + lock in
   one call, as v1 did) and every answer carries `visual_lock` (§4.5).
5. **Camera velocity control** `POST /velocity` exists but is **switched off** at the site (§4.9).
6. **Radar**: `track.range_m` (metres) added next to `track.range` (km). Nothing removed (§6.1).
7. **Camera errors are now real HTTP errors.** Bad input on `/ptz`, `/track/start` and `/tracker`
   used to answer HTTP **200** with `{"error": "..."}` (v1 behaviour); it now answers HTTP **400**
   `{"status": "error", "message": "...", "error": "..."}`. The `error` key is kept, so code that
   checks it still works. A missing field on any camera call is `400` too (was `422 {"detail": [...]}`).
   `track_id` must be a radar track number: `105` or `"105"`; `"abc"` is now rejected.

**Since v3.0:**

8. **`/move` accepts only `gimbal_mode` 0 (Position), or none.** Any other value (1 Stabilise,
   2 Velocity, 4 Halt) answers `400` and nothing is sent: in those modes the camera would not
   obey the pan / tilt that follows. Leave `gimbal_mode` out (§4.6).
9. **Optional `X-Client` header** to label your requests in the integrator's request logs (§2).
10. **Clarified** from the UI team's questions: client timeouts and the slowest call (§2), a 2xx
    from `/visual_track/select` always means locked, the mode during PENDING / STOPPING (§5.6),
    coasted tracks and track ends (§6.1). No other behaviour changed.

---

## 2. How to reach the integrator

The integrator runs on one PC on the site network. Two HTTP services and one Kafka broker:

| Service | Base URL | Purpose |
|---|---|---|
| Camera API (AVGS50 mast camera) | `http://<integrator-ip>:8000` | aim, track, zoom, visual lock |
| UAV API (SDE Spotter drone) | `http://<integrator-ip>:7999` | pursuit, waypoints, altitude, manual moves, click-to-track, telemetry |
| Kafka broker | `<integrator-ip>:9092` | live radar tracks and drone telemetry |

**Finding the address.** The integrator team gives you `<integrator-ip>`. Once you can reach
any one service, `GET http://<integrator-ip>:8000/health` returns a `c2` block with the exact
addresses to use:

```json
"c2": {
  "host": "192.168.3.197",
  "kafka": "192.168.3.197:9092",
  "camera_api": "http://192.168.3.197:8000",
  "uav_api": "http://192.168.3.197:7999"
}
```

Keep the three addresses in one config entry on your side; the site address can change.

**Content type.** Every request with a body is `Content-Type: application/json`. All answers are JSON.

**Authentication.** Off by default. When the site turns it on (`API_AUTH_ENABLED=true`), every
call except `GET /health` needs:

```http
Authorization: Bearer <token given by the integrator team>
```

A missing or wrong token returns `401 {"status": "error", "message": "Unauthorized"}`.
Kafka and RTSP video are not affected. Put the header in one shared HTTP helper.

**CORS.** Browser calls are allowed from any origin by default (`CORS_ALLOWED_ORIGINS`); the site
may restrict it to the C2 origin.

**Timeouts.** Camera and drone commands answer at once (a few ms; they do not wait for the
hardware). The exceptions are `POST /visual_track/select`, `/visual_track/stop` and
`/visual_track/detection`, which wait for the drone's acknowledgement: allow **8 s** for those
and **3 s** for everything else. The slowest call, a select that first switches detection on,
takes at most about 4 s (two 2 s acknowledgement waits) before the integrator answers.

**Is it up?** Poll `GET /health` on both services every 2–5 s for the status bar. No token needed.

**Name your client (optional, recommended).** Send `X-Client: c2-ui` (or your app name) on every
request. The integrator logs each command request with its body and answer, and this header
labels yours, which makes joint testing much faster.

---

## 3. Conventions

### 3.1 Units and directions

| Quantity | Unit | Notes |
|---|---|---|
| Radar `track.range` | **kilometres** | `track.range_m` is the same value in metres |
| Radar `plot.plot_rng` | metres | |
| Radar `track.velocity`, `vel_vx`, `vel_vy` | m/s | `vel_vx` East, `vel_vy` North |
| Radar `azimuth`, `heading` | degrees 0–360, clockwise | relative to the vessel heading on a ship; North on a fixed site |
| Camera `pan` | degrees 0–360, clockwise | + = pan right |
| Camera `tilt` | degrees, −45 … +45 | + = up; values outside the range are clamped, not rejected |
| Camera `zoom_distance_m` | metres | picks the EO/IR zoom preset for that distance |
| Drone `latitude`, `longitude` | decimal degrees (WGS-84) | |
| Drone `altitude`, `altitude_m` | metres | 0–5000, inside the site geofence |
| Times (`since`, `received_at`, `ingest_time`, …) | Unix epoch seconds (float) | |

### 3.2 Errors

Every rejected call answers with an HTTP error status and this body:

```json
{"status": "error", "message": "altitude must be 0-5000 m"}
```

* Camera errors also repeat the text as `"error"` (v1 compatibility), e.g.
  `400 {"status": "error", "message": "invalid track_id: ...", "error": "invalid track_id: ..."}`.
* Some add helpful keys: `supported` (the allowed values), `auto_mode`, `visual_lock`, `drone_status`.
* The one exception is `GET :7999/telemetry/{drone_key}` for an unknown drone:
  `404 {"error": "no telemetry for that drone", "known": ["default"]}`.

So: a response is failed when the HTTP status is not 2xx. Show `message` (or `error`) to the
operator as it is; the texts are written for operators.

| Code | Meaning |
|---|---|
| 400 | bad input; nothing was sent to the hardware |
| 401 | token missing or wrong |
| 403 | feature switched off at the site (camera velocity) |
| 404 | unknown drone key |
| 409 | not allowed in the current mode (e.g. drone moves while it is visually tracking) |
| 422 | the drone answered, but not with what was asked (e.g. `Target_Mismatch`) |
| 504 | the drone did not acknowledge in time; the command may still be acted on |

---

## 4. Camera API — `http://<integrator-ip>:8000`

The AVGS50 camera has **two kinds of tracking**:

* **Radar tracking** (`/ptz`, `/track/start`, `/track/stop`, `/home`): the integrator turns
  every radar update of the chosen track into a pan/tilt command, and changes the zoom preset
  when the distance band changes. The camera itself knows nothing about the target.
* **Camera visual lock** (`/tracker`): the camera's own video tracker locks on whatever is at
  the centre of its picture and steers itself.

They can run together: radar tracking brings the boat to the centre, then the operator locks.

### 4.1 Slew once — `POST /ptz`

Point the camera once at radar track N (with the matching zoom) and hold there.

```http
POST /ptz
{"track_id": 105}
```
```json
200 {"status": "slew_once_initiated", "track_id": 105}
```
`track_id` is the radar `track.id`: an integer, or a string of digits (`"105"`, answered as `105`).
Errors: `400 {"status": "error", "message": "invalid track_id: send the radar track number (a positive integer, track.id)", "error": "..."}`
for `0`, `-3`, `"abc"`, `""`, `null`, or a missing `track_id`. Nothing is sent to the camera.
If no radar report for that track has arrived yet, the camera moves on the next one.

### 4.2 Start continuous tracking — `POST /track/start`

Follow radar track N until stopped. Aims at once from the last radar report, then on every update.

```http
POST /track/start
{"track_id": 105}
```
```json
200 {"status": "tracking_started", "track_id": 105}
```
Errors: as `/ptz` (`400` for anything that is not a radar track number).

While tracking, `GET /health` shows `"tracking_active_track_id": 105`.

### 4.3 Stop tracking — `POST /track/stop`

Stop following; the camera **holds where it is**. Does not cancel the visual lock.

```json
200 {"status": "tracking_stopped", "camera": "holding_position"}
```

### 4.4 Home — `POST /home`

Stop radar tracking, cancel the visual lock if it is on, and return to the home position.

```json
200 {"status": "returning_home", "mode": "POSITION", "visual_lock_cancelled": false}
```

### 4.5 Camera visual lock — `POST /tracker`

| Body | Does | Response `status` |
|---|---|---|
| `{"mode": "manual_lock"}` | lock on the object at the picture centre | `visual_lock_triggered` |
| `{"mode": "cancel"}` | release the lock **and** stop radar tracking; camera holds | `visual_tracking_cancelled` |
| `{"mode": "auto_start"}` | camera searches for and acquires targets itself | `auto_acquisition_started` |
| `{"mode": "auto_stop"}` | stop automatic acquisition | `auto_acquisition_stopped` |
| `{"track_id": 105}` | start radar tracking of 105, then lock (v1 behaviour) | `radar_tracking_and_visual_lock` |
| `{"track_id": 0}` (or `""`, `"none"`, `null` as a string) | stop radar tracking and release the lock | `tracking_stopped` |

Every answer carries what was last commanded:

```json
200 {"status": "visual_lock_triggered",
     "visual_lock": {"commanded": "manual_lock", "since": 1796013960.80}}

200 {"status": "radar_tracking_and_visual_lock", "track_id": 105,
     "visual_lock": {"commanded": "manual_lock", "since": 1796013960.88}}

200 {"status": "tracking_stopped", "visual_lock_cancelled": true,
     "visual_lock": {"commanded": null, "since": null}}
```
`visual_lock.commanded` is `"manual_lock"`, `"auto_acquisition"` or `null`. It is what the
integrator **sent**; the camera does not report whether it really holds a lock, so the operator
judges that from the video.

Errors: `400 {"status": "error", "message": "invalid mode 'bogus'", "error": "...", "supported": ["manual_lock", "cancel", "auto_start", "auto_stop"], "hint": "..."}`;
`400` for a `track_id` that is neither a track number nor a stop value (e.g. `"abc"`).

### 4.6 Manual pan / tilt / zoom — `POST /move`

All fields optional; send only what changes.

```http
POST /move
{"pan": 45.0, "tilt": -2.5, "zoom_distance_m": 1500}
```
```json
200 {"gimbal_mode": 0, "pan": 45.0, "tilt": -2.5,
     "zoom": {"eo": 7, "ir": 7, "band": "1.5-2.5 km"}}
```
* Same distance band again: `"zoom": "unchanged"` (nothing re-sent).
* Tilt outside −45 … +45 is clamped: `{"tilt": 80}` answers `{"gimbal_mode": 0, "tilt": 45.0}`.
  Show the returned value, not the requested one.
* Without `zoom_distance_m` there is no `zoom` key.
* Errors: `400 {"status":"error","message":"pan must be a finite number"}`,
  `400 {"status":"error","message":"zoom_distance_m must be >= 0"}`.
* Leave `gimbal_mode` out (Position is used). `0` is accepted; any other value answers
  `400 {"status": "error", "message": "gimbal_mode 2 is not allowed on /move: ...", "supported": [0]}`
  and nothing is sent. Do not offer a gimbal-mode selector to operators.

**If radar tracking is on, the next radar update overrides a manual move.** Call
`/track/stop` first (see §7.1).

### 4.7 Zoom presets table — `GET /zoom/presets`

Build the zoom buttons from this instead of hard-coding them. Widest first.

```json
200 {"ir_zoom_table": "image",
     "eo": [{"data": 0, "label": "Preset 0", "band": "100-200 m"},
            {"data": 2, "label": "Preset 1", "band": "200-400 m"},
            ...
            {"data": 9, "label": "Preset 8", "band": "4-12 km"}],
     "ir": [{"data": 1, "label": "Preset 1", "band": "100-200 m"},
            ...
            {"data": 9, "label": "Preset 9", "band": "4-12 km"}]}
```
`label` is the camera team's name; `data` is the value you send. They differ for EO
(EO has no data value 1). This call does not talk to the camera.

### 4.8 Zoom one step / set a preset — `POST /zoom/step`, `POST /zoom/preset`

```http
POST /zoom/step
{"dir": "+", "lens": "both"}
```
`dir`: `"+"` (zoom in, narrower) or `"-"`; `lens`: `"eo"`, `"ir"` or `"both"` (default).

```json
200 {"status": "ok",
     "zoom": {"eo": {"from": 7, "to": 8, "at_limit": false, "sent": true, "label": "Preset 7 (2.5-4 km)", ...},
              "ir": {"from": 7, "to": 8, "at_limit": false, "sent": true, "label": "Preset 8 (2.5-4 km)", ...}},
     "auto_zoom": "paused until next /track/start or /ptz"}
```
At the end of the range `at_limit` is `true` and nothing is sent; disable the button then.

```http
POST /zoom/preset
{"eo": 5, "ir": 5}
```
```json
200 {"status": "ok",
     "zoom": {"eo": {"sent": 5, "label": "Preset 4 (800 m-1 km)", ...},
              "ir": {"sent": 5, "label": "Preset 5 (800 m-1 km)", ...}},
     "auto_zoom": "paused until next /track/start or /ptz"}
```
Either lens may be left out. Errors: `400` for a value not in the table
(`"EO preset data 1 is not in the table [0, 2, 3, 4, 5, 6, 7, 8, 9]"`) or a bad `dir` / `lens`.

Both calls **pause automatic zoom** until the next `/track/start` or `/ptz`, so tracking does not
undo the operator's choice. The responses may also carry `reported` / `confirmed` / `source`
fields: these come from the integrator's own camera checks and can be ignored by the UI.

### 4.9 Velocity control — `POST /velocity` (switched OFF at the site)

The camera team advise against velocity mode, so this answers
`403 {"status": "disabled", "message": "velocity control is off: ..."}` unless the integrator
team switches it on. Do not build it into the normal UI. For completeness:
`{"pan_dps": 2, "tilt_dps": 0, "duration_s": 1.5}` turns the camera at a speed (°/s, + = right / up,
max 10) for at most 2 s per call; repeat about every second while a button is held;
`POST /velocity/stop` stops it (always allowed, `{"status": "stopped", "was_moving": false}`).

### 4.10 Camera health — `GET /health` (no token)

```json
200 {"camera": "192.168.2.71:5000",
     "tracking_active_track_id": null,
     "visual_lock": {"commanded": null, "since": null},
     "velocity": {"enabled": false, "active": false, ...},
     "zoom": {"last_eo": 5, "last_ir": 5},
     "kafka": "192.168.3.197:9092",
     "c2": {...},
     ...}
```
Use `tracking_active_track_id` (is radar tracking on, and which track), `visual_lock.commanded`
and `kafka` (`"disconnected"` means the camera service has no Kafka link, so radar tracking
cannot work). Other keys are for the integrator team.

---

## 5. UAV API — `http://<integrator-ip>:7999`

The drone service runs **one automatic mode at a time**, `auto_mode`:

| `auto_mode` | Meaning | Entered by | Left by |
|---|---|---|---|
| `IDLE` | manual control / hovering | start-up, `/stop_tracking`, `/fly_to`, `/visual_track/stop`, `/rtl` | `/fly_track`, `/visual_track/select` |
| `RADAR_PURSUIT` | flying after radar `track_id` | `/fly_track` | `/stop_tracking`, `/fly_to`, `/visual_track/select`, `/rtl` |
| `VISUAL_TRACKING` | the drone's onboard tracker follows a clicked target | `/visual_track/select` | `/visual_track/stop` (once the drone confirms), `/rtl`, `Target_Mismatch`, target lost |

Read it from `GET /health`, from every mission response, or from Kafka `drone_telemetry`.

### 5.1 Pursue a radar track — `POST /fly_track`

```http
POST /fly_track
{"track_id": 105}
```
```json
200 {"status": "tracking", "track_id": 105, "auto_mode": "RADAR_PURSUIT",
     "immediate_send": true, "data_age_s": 0.12}

200 {"status": "tracking", "track_id": 105, "auto_mode": "RADAR_PURSUIT",
     "immediate_send": false, "reason": "no radar data yet"}
```
`immediate_send: false` means the drone is sent on the next radar report of that track
(`reason` may also be `"cached data stale"`). After that the drone is re-vectored at most every
3 s / 20 m. Errors: `400 "track_id must be an integer"`, `400 "track_id required"`, `409` while visually tracking.

**The SDE drone has no separate take-off command: `/fly_track` and `/fly_to` take off, fly and set altitude in one.**

### 5.2 Fly to a point — `POST /fly_to`

Ends any radar pursuit (`auto_mode` → `IDLE`). `altitude` is optional (current cruise altitude if left out).

```http
POST /fly_to
{"latitude": 21.9025, "longitude": 88.9142, "altitude": 300}
```
```json
200 {"status": "sent", "latitude": 21.9025, "longitude": 88.9142, "altitude": 300.0,
     "auto_mode": "IDLE", "pursuit_stopped": null}
```
`pursuit_stopped` is the track id that was being pursued, or `null`.
Errors: `400 "latitude 0.000000 outside geofence [6.0, 36.0]"` (also missing / not-a-number
values, altitude outside limits), `409` while visually tracking.

### 5.3 Altitude, stop, return home

| Call | Body | 200 response |
|---|---|---|
| `POST /set_altitude` | `{"altitude": 350}` | `{"status": "ok", "altitude": 350.0, "previous": 250.0, "resend_scheduled": false}` |
| `POST /stop_tracking` | none | `{"status": "stopped", "was_tracking": 105}` — drone hovers where it is |
| `POST /rtl` (or `GET`) | none | `{"status": "sent", "tracking": "stopped", "auto_mode": "IDLE", "visual_tracking_stopped": false}` |

* `set_altitude`: `resend_scheduled: true` when a pursuit or waypoint is active — the drone is
  re-sent there at the new altitude after 0.4 s, so a slider can call it while dragging.
  Errors: `400 "altitude must be 0-5000 m"`, `400 "altitude required"`, `409` while visually tracking.
* `stop_tracking`: radar pursuit only; `409` while visually tracking (use `/visual_track/stop`).
* `rtl`: **always allowed**. Stops pursuit and visual tracking first, then returns the drone to launch.
  `500 {"status": "error", "tracking": "stopped"}` if the command could not be sent.

### 5.4 Manual moves and the drone's camera

| Call | Sends to the drone |
|---|---|
| `POST /move/forward`, `/move/backward`, `/move/left`, `/move/right` | `MOVE_FORWARD` … one step |
| `POST /move/yaw_left`, `/move/yaw_right` | `YAW_LEFT` / `YAW_RIGHT` (turn) |
| `POST /camera/up`, `/camera/down` | `PLD_Camera_UP` / `PLD_Camera_DOWN` (payload camera tilt) |
| `POST /camera/zoom_in`, `/camera/zoom_out` | `PLD_Camera_ZOOMIN` / `PLD_Camera_ZOOMOUT` |

```json
200 {"status": "sent", "command": "MOVE_FORWARD"}
400 {"status": "error", "message": "unknown direction 'up'",
     "supported": ["backward", "forward", "left", "right", "yaw_left", "yaw_right"]}
409 {"status": "error", "message": "manual movement is blocked while the drone is visually tracking; call /visual_track/stop or /rtl first",
     "auto_mode": "VISUAL_TRACKING"}
```
The drone's camera has no pan motor: turn the drone with `yaw_left` / `yaw_right`.
`/camera/*` is allowed in every mode.

`POST /command` sends any of the same ten commands by name (`{"command": "YAW_LEFT"}` →
`{"status": "sent", "command": "YAW_LEFT"}`); an unknown name answers `400` with the
`supported` list. Prefer the `/move/*` and `/camera/*` paths.

### 5.5 Telemetry — `GET /telemetry`, `GET /telemetry/{drone_key}`

Use Kafka `drone_telemetry` (§6.2) if you can; otherwise poll once a second.

```json
GET /telemetry
200 {"drones": {"default": {"drone_key": "default", "latitude": 21.9054, "longitude": 88.9124,
                            "altitude_m": 250.0, "battery_voltage": 25.2, "heading_deg": 47.0,
                            "source_timestamp": 1796013947.70, "source_timestamp_key": "timestamp",
                            "received_at": 1796013947.70, "age_s": 0.087, "stale": false}},
     "count": 1, "packets_received": 10, "parse_failures": 0,
     "stale_after_s": 1.0, "server_time": 1796013947.79}

GET /telemetry/default   -> 200 the same object for one drone
GET /telemetry/nope      -> 404 {"error": "no telemetry for that drone", "known": ["default"]}
```
`stale: true` = nothing from the drone for more than 1 s: grey out the drone icon.
`drone_key` `"default"` is the mission drone (SDE52).

### 5.6 Click-to-track in the drone video (Spotter ICD Rev 03)

The operator clicks a boat in the drone's video; the drone's onboard tracker follows it.
Drone video: `rtsp://192.168.144.33:8554/live`, native **1280 × 720**.

**Select** — `POST /visual_track/select`

```http
POST /visual_track/select
{"x": 412, "y": 233, "video_width": 640, "video_height": 360}
```
Send the click position **relative to the picture itself** and the size of the picture as
displayed. If your player shows black bars (letterbox), subtract them first. The integrator
scales to 1280 × 720.

```json
200 {"status": "tracking", "auto_mode": "VISUAL_TRACKING", "visual_tracking_active": true,
     "visual_lock": "LOCKED", "detection_enabled": true,
     "drone_detection_status": "ON", "drone_track_status": "ON", "active_track_id": null,
     "sent": {"x": 824, "y": 466, "video_width": 1280, "video_height": 720},
     "requested": {"x": 412.0, "y": 233.0, "video_width": 640.0, "video_height": 360.0}}
```
* Detection is switched on automatically first if needed.
* Radar pursuit stops; `auto_mode` becomes `VISUAL_TRACKING` at once, so moves are blocked even before the drone answers.
* **A 2xx always means locked** (`"status": "tracking"`, `"visual_lock": "LOCKED"`). Every other
  outcome is an HTTP error (table below); there is no 2xx "failed" or "pending" answer.

| Error | Meaning | UI action |
|---|---|---|
| `400 "click (900, 233) is outside the 640x360 frame"` | bad input; nothing sent | fix the click maths |
| `400 "frame 700x360 does not match the 1280x720 video's aspect ratio; ..."` | letterbox bars were included | subtract the bars |
| `400 "x, y, video_width and video_height are required"` | missing field | |
| `422` with `"result": "TARGET_MISMATCH"`, `"drone_status": "Target_Mismatch"` | the click was not on a detected object; `auto_mode` back to `IDLE` | "Click inside a detection box" |
| `422` with another `drone_status` | the drone refused; `auto_mode` back to `IDLE` | show `message` |
| `504` with `"status": "pending"`, `"visual_lock": "PENDING"` | no answer yet; the drone may still be tracking, **moves stay blocked** | show "Locking…", offer Stop and RTL |
| `409` | superseded by a later click / stop / RTL, or detection could not be switched on | show `message` |

**Stop** — `POST /visual_track/stop` (body `{}` or none)

```json
200 {"status": "stopped", "was_tracking": true, "drone_status": "OFF", "auto_mode": "IDLE",
     "visual_tracking_active": false, "visual_lock": null, "detection_enabled": true,
     "drone_detection_status": "ON", "drone_track_status": "OFF", "active_track_id": null}
```
The drone holds position. While waiting for the drone's confirmation `visual_lock` is
`"STOPPING"` and moves stay blocked. Safe to call when not tracking (`"was_tracking": false`).
`504` if the drone does not confirm in time: control is released anyway (`auto_mode: "IDLE"`, with a `note`); retry or RTL.

**Detection boxes on/off** — `POST /visual_track/detection`

```http
POST /visual_track/detection
{"enabled": true}
```
```json
200 {"status": "ok", "auto_mode": "IDLE", "visual_tracking_active": false, "visual_lock": null,
     "detection_enabled": true, "drone_detection_status": "ON", "drone_track_status": null,
     "active_track_id": null}
```
`enabled` must be a JSON boolean (`400 "enabled: Value error, must be true or false"` otherwise);
`504` if not acknowledged; `422` if the drone reports the opposite. Not required before a select.

**Lock states** (`visual_lock`): `null` → `"PENDING"` (sent) → `"LOCKED"` (drone reports `TrackStatus ON`)
→ `"STOPPING"` (stop sent) → `null`. Show `drone_track_status` (`"ON"`, `"OFF"`, `"Target_Mismatch"`
or `null`) next to the video: it is exactly what the drone last said. It stays in `GET /health`
after a select fails, e.g. `"Target_Mismatch"` until the next drone status.

`auto_mode` stays `VISUAL_TRACKING` for the whole `PENDING` and `STOPPING` periods (also after a
`504`), so `GET /health` and Kafka `drone_telemetry` always tell you when moves are blocked.

### 5.7 UAV health — `GET /health` (no token)

```json
200 {"telemetry_link": "up", "packets_received": 1420, "drones_known": 1,
     "auto_mode": "IDLE", "auto_mode_reason": "startup", "auto_mode_since": 1796013946.6,
     "active_track_id": null, "visual_tracking_active": false, "visual_lock": null,
     "detection_enabled": false, "drone_detection_status": null, "drone_track_status": null,
     "altitude_m": 250.0, "geofence_enabled": true, "auth_enabled": false, ...}
```
`telemetry_link` `"up"` / `"down"`, `auto_mode` and `altitude_m` (current cruise altitude) are
the fields for the status bar. Use `auto_mode` from here when the drone is silent (Kafka
telemetry is only published while telemetry is fresh).

---

## 6. Kafka topics — `<integrator-ip>:9092`

JSON values, one message per update. Full real examples in `examples/`.

### 6.1 `radar_processed` — radar tracks (up to 1 Hz per track)

```json
{"header": {"start_qualifier": 4369, "msg_id": 1, "date": "10-11-2026", "time_utc_ms": 56420100, "msg_len": 130},
 "track": {"id": 105, "status": 0, "hmp": 100,
           "latitude": 21.9025, "longitude": 88.9142,
           "pos_x": 0.0, "pos_y": 0.0, "vel_vx": 7.42, "vel_vy": 7.42,
           "sigma_x": 0.0, "sigma_y": 0.0, "sigma_vx": 0.0, "sigma_vy": 0.0,
           "range": 12.45, "range_m": 12450.0,
           "azimuth": 54.3, "velocity": 10.5, "heading": 45.0,
           "dcpa": 0.0, "tcpa": 0.0, "bcr": 0.0, "bct": 0.0},
 "plot": {"guard_zone": 0, "break_criteria": 0, "detections": 0, "cluster_id": 0,
          "plot_azi": 54.3, "plot_rng": 12450.0, "plot_strength": 0, "plot_filter": 0,
          "plot_lat": 0.0, "plot_lon": 0.0},
 "ingest_time": 1794291510.03}
```

| Field | Meaning |
|---|---|
| `track.id` | the track number to send to `/ptz`, `/track/start`, `/tracker`, `/fly_track` (1–1500; ids are reused after a track ends — the radar sends no "track ended" marker, so treat a long silence, e.g. 300 s, as the end) |
| `track.status` | `0` normal, `1` coasted (predicted, not currently seen). Suggested: draw coasted tracks faded and do not raise a new alarm from a coasted position alone |
| `track.latitude`, `track.longitude` | map position |
| `track.range` | distance from the radar in **km** |
| `track.range_m` | **the same distance in metres** (added in v3.0; use either) |
| `track.azimuth` | bearing from the radar, degrees clockwise |
| `track.velocity` | speed, m/s (there is no `speed` field) |
| `track.heading` | course, degrees clockwise |
| `plot.plot_rng` | raw plot range in **metres** |
| `ingest_time` | when the integrator received it, epoch seconds |

### 6.2 `drone_telemetry` — drone position (1 Hz while the drone is heard)

```json
{"drone_key": "default", "latitude": 21.90512, "longitude": 88.9124, "altitude_m": 248.5,
 "battery_voltage": 24.6, "heading_deg": 178.4,
 "source_timestamp": 1796013947.70, "source_timestamp_key": "timestamp",
 "received_at": 1762078800.12, "age_s": 0.05, "stale": false,
 "auto_mode": "RADAR_PURSUIT", "active_track_id": 105,
 "visual_tracking_active": false, "visual_lock": null, "detection_enabled": false,
 "drone_detection_status": null, "drone_track_status": null}
```
Bind to `altitude_m`, `heading_deg`, `drone_key`. The mission fields are the same as in `GET :7999/health`.

---

## 7. Rules for the UI

### 7.1 Camera

| Situation (from `GET :8000/health`) | Allowed | Not useful / blocked |
|---|---|---|
| idle (`tracking_active_track_id` null, `visual_lock.commanded` null) | everything | — |
| radar tracking (`tracking_active_track_id` = N) | `/track/stop`, `/home`, `/tracker`, zoom buttons, `/ptz` or `/track/start` for another track | `/move` pan/tilt: the next radar update overrides it — call `/track/stop` first |
| visual lock (`visual_lock.commanded` not null) | `/tracker cancel`, `/home`, zoom | `/move` pan/tilt: may fight the camera's tracker (not yet tested on hardware) — cancel first |

Typical operator flow:
1. Click a radar track → `POST /track/start {"track_id": N}` (or `/ptz` to look once).
2. Boat centred in the video → `POST /tracker {"mode": "manual_lock"}`.
3. Done → `POST /tracker {"mode": "cancel"}` (releases the lock and stops radar tracking) or `POST /home`.

### 7.2 Drone

| Control | `IDLE` | `RADAR_PURSUIT` | `VISUAL_TRACKING` |
|---|---|---|---|
| `/fly_track` | yes | yes (switches track) | **409** |
| `/fly_to` | yes | yes (ends pursuit) | **409** |
| `/set_altitude` | yes | yes (re-sends) | **409** |
| `/stop_tracking` | yes (no-op) | yes | **409** → use `/visual_track/stop` |
| `/move/*`, `/command` MOVE / YAW | yes | yes | **409** |
| `/camera/*`, `/command` PLD_Camera | yes | yes | yes |
| `/visual_track/select` | yes | yes (ends pursuit) | yes (new target) |
| `/visual_track/stop`, `/visual_track/detection` | yes | yes | yes |
| `/rtl` | **always** | **always** | **always** |

Grey out the 409 buttons whenever `auto_mode` is `VISUAL_TRACKING` (and while `visual_lock` is
`"PENDING"` or `"STOPPING"`). Keep RTL visible and enabled at all times.

### 7.3 Polling plan

| What | How | Rate |
|---|---|---|
| Radar tracks | Kafka `radar_processed` | as published |
| Drone position | Kafka `drone_telemetry` (fallback `GET :7999/telemetry`) | 1 Hz |
| Drone mode / link | `GET :7999/health` | 1–2 s |
| Camera state | `GET :8000/health` | 2–5 s |

---

## 8. Validating your integration

1. **Without hardware:** the integrator team runs the services with the simulated drone, the
   simulated Spotter GCS and recorded radar. Everything in this guide then behaves as on site,
   except that the camera and drone do not physically move.
2. **Check the server matches this guide:**
   ```bash
   python3 validate_ui_api.py --camera http://<integrator-ip>:8000 --uav http://<integrator-ip>:7999
   ```
   The default level only reads and sends inputs the server must reject: **nothing moves**, so it is
   safe on the real site. `--level commands` also sends real commands (fly, track, lock) and
   refuses to run unless the integrator is pointed at simulators; see `README.md`.
3. **Check your UI:** for every row of §7.2 and the error tables, trigger it from the UI and
   compare with this guide. `GET /health` on both services shows the effect of each call.
4. **On site:** repeat step 2 at the default level, then the operator flow in §7.1 with the
   integrator team watching their logs.

## 9. Still open (no API change expected)

* SDE: whether moves must also be blocked while only detection is on; whether the drone reports
  a lost target by itself. Either way the API above stays the same.
* Camera team: whether a pan/tilt command breaks the camera's visual lock (§7.1).
