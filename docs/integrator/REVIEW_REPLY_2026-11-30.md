# Reply to the SUMITRA C2 integration report — 2026-11-30

**From:** Sundarbans integrator team. **To:** C2 / UI team.
**About:** your *Integration report for the Sundarbans integrator team* (30 Nov 2026), checked
against the integrator code and, where it mattered, against the running services.
**Contract:** `UI_INTEGRATION_GUIDE.md` is now **v3.1**; its §1 lists what changed.

Thank you: the report is precise, and every statement about our side that we checked is correct.
The integration is in good shape. Below: four things to fix before the site, six improvements,
answers to your 20 questions, what we changed, and how we validate together.

---

## 1. Must fix before the site

| # | What | Why | Fix |
|---|---|---|---|
| M1 | **Integrator address.** `config.ts:7`, `:9` and `env.js:31`, `:34` all point at `192.168.3.197`. | The integrator PC gets its address from office DHCP; it is **192.168.3.158** today, so none of your calls reach us right now. | Take the address from **one** setting used by the UI (camera + UAV base URLs) and the backend (Kafka broker). We will give you the fixed site address (DHCP reservation) before the site. Kafka `:9092` now always advertises the PC's current address. |
| M2 | **`gimbal_mode` on `/move`.** Always sent; operators can pick 1 / 2 / 4 (`maps.component.html:202-207`). | The mode frame goes out just before the pan / tilt. In Stabilise, Velocity or Halt the camera does not obey that pan / tilt. | **Remove the selector and leave `gimbal_mode` out.** Our side now rejects anything but `0` with `400` (guide §4.6), so a leftover selector cannot move the camera into those modes. |
| M3 | **Bearer token only on `:7999`** (`http-interceptor.ts:21-25`). | When the site switches auth on (`API_AUTH_ENABLED=true`), every camera call would get `401`. Auth is off by default; it is a site decision. | Add the token to requests to **both** `CAMERA_API` and `DRONE_API`. |
| M4 | **No client timeouts** (`data.service.ts`). | A dead link leaves a button waiting for the browser's own limit (minutes). | **8 s** for `/visual_track/*`, **3 s** for everything else (guide §2). Our slowest call answers within about 4 s. |

## 2. Should improve

| # | What | Suggestion |
|---|---|---|
| S1 | Select result handling (`maps.component.ts:3274-3303`) | `"LOCK_FAILED"` and `"PENDING"` never come in a 2xx: **a 2xx always means locked**. On `422` read `result`: `"TARGET_MISMATCH"` → "click inside a detection box"; anything else → the drone refused (show `message`). `504` → "Locking…" with Stop / RTL offered; moves stay blocked (the next `/health` shows `VISUAL_TRACKING`). |
| S2 | Radar "Stop" during visual tracking (`maps.component.ts:3311-3316`) | Block it like the other buttons; `/stop_tracking` always answers `409` in `VISUAL_TRACKING`. "Stop visual tracking" is the right button then. |
| S3 | Camera buttons ignore camera state (report §4.1) | You already poll `GET :8000/health` every 5 s. Show `tracking_active_track_id` ("TRACKING 103") and `visual_lock.commanded` ("LOCK"). Until the camera team confirms whether a pan / tilt breaks a visual lock (guide §9), have PTZ Submit warn during a lock, or send `/tracker {"mode": "cancel"}` first. |
| S4 | Old backend paths (report §1.3, §5) | Remove the port-5000 calls (`/rtl`, `/takeoff`, `/command`, `/start/record`, `/stop/record`), the TCP clients to 3250 / 3251 and the unused direct SDE route that binds UDP 3250 / 3257. Nothing on the integrator PC serves them (neither v1 nor v2), and the SDE route would be a second command path to the drone if ever switched on. |
| S5 | Coasted tracks (`track.status: 1`) | Draw them faded and do not raise a new alarm from a coasted position alone. |
| S6 | Track History "Speed" | Label it **m/s**. |

## 3. Answers to your questions

| # | Answer |
|---|---|
| 1 | Auth is **off** by default and switched on per site. If it is on, both services need the token (M3). |
| 2 | **Yes.** Checked live: a browser preflight asking for `content-type, auth-token, authorization` from another origin is allowed on `:8000` and `:7999`. |
| 3 | **No**, it is DHCP today (M1). We will give you the fixed site address. |
| 4 | Leave `gimbal_mode` out (M2); non-zero values now answer `400`. |
| 5 | Every error carries `message`. Exceptions: `GET /telemetry/{key}` 404 (`error`, you do not call it) and the framework's unknown-path 404 `{"detail": "Not Found"}`, which your `detail` fallback already covers. Camera errors also repeat the text as `error`. |
| 6 | Not confirmed yet; it is an open question to the camera team (guide §9). Use S3 until then. |
| 7 | **Yes.** `zoom_distance_m` on `/move` stays; radar tracking itself zooms that way. `/zoom/step` and `/zoom/preset` are optional extras for +/− and preset buttons. |
| 8 | `/stop_tracking` is always `409` during visual tracking. Block the button (S2). |
| 9 | **Yes**, a 2xx from `/visual_track/select` always means `visual_lock: "LOCKED"`. |
| 10 | **Yes.** `auto_mode` stays `VISUAL_TRACKING` for the whole `PENDING` and `STOPPING` periods, also after a `504`. |
| 11 | **Yes.** After the `422`, `GET /health` keeps `drone_track_status: "Target_Mismatch"` until the drone's next status (checked live). |
| 12 | **Yes**, 1280 × 720 is used as is (no rescaling). Make sure your MJPEG copy shows the **whole** frame (no crop), and that the click is measured on the picture without bars, as you do. |
| 13 | At most about **4 s**: detection on (up to 2 s), then the lock (up to 2 s). An 8 s client timeout is safe. |
| 14 | Only the v3 names are sent (`altitude_m`, `heading_deg`, `drone_key`). The fallbacks are never used. |
| 15 | 1 s is fine. |
| 16 | Your UI decision; S5 is our suggestion. |
| 17 | **m/s** is final. |
| 18 | The radar sends no "track ended" marker (status is only `0` normal / `1` coasted). A silence gap is the right method; 300 s is reasonable. |
| 19 | **None** of them exist on the integrator PC (S4). |
| 20 | **Confirmed.** The integrator runs on its own PC and binds UDP 3250 / 3257 there; no clash with your laptop. |

## 4. What we changed on our side

* `/move` accepts only `gimbal_mode` `0` (or none); other values answer `400`, nothing sent (M2).
* Guide **v3.1**: §1 change list; clarified timeouts, select results, mode during PENDING /
  STOPPING, coasted tracks and track ends (your Q9, Q10, Q11, Q13, Q16, Q18).
* Both services keep a log of every command request with its body and our answer. Please send
  the header **`X-Client: sumitra-c2`** on every request so your calls are labelled in it.
* `validate_ui_api.py` checks the `gimbal_mode` rule too.

## 5. Validating together

Goal: both sides stable, with evidence, before the site.

1. **You:** fix M1–M4, ideally S1–S3, and send us your updated code as a zip (source, `package.json`,
   lock file, config examples; no `node_modules`, build output, `.git` or real secrets).
2. **We:** review the zip, then run the integrator on our PC against the simulated drone, the
   simulated Spotter ground station and recorded radar, and send you the address.
3. **You:** `python3 validate_ui_api.py --camera http://<ip>:8000 --uav http://<ip>:7999` —
   it must report 0 failed.
4. **Joint session (about 1 hour):** you press every control once; we watch our request logs
   live and confirm each request and answer. Checklist:

| Area | Press | Expect |
|---|---|---|
| Camera | Slew TI on an alarm card | `POST /ptz {"track_id": N}` → 200 |
| Camera | Start / Stop tracking, Return Home | `/track/start`, `/track/stop`, `/home` → 200; camera `/health` `tracking_active_track_id` changes |
| Camera | Manual Lock, Cancel, Auto acq. Start / Stop | `/tracker` with the 4 modes → 200, `visual_lock` in the answer |
| Camera | PTZ Submit (pan, tilt, zoom) | `/track/stop` then `/move` **without** `gimbal_mode` → 200 |
| Drone | Pursue, Assign UAV | `/fly_track` → 200, mode `RADAR_PURSUIT` |
| Drone | Fly To, Set altitude, Stop, RTL | 200 each; mode changes as guide §5 |
| Drone | Pad, Turn, Camera pad | `/move/*`, `/camera/*` → 200 |
| Drone | Detection on / off, click a boat, stop | `/visual_track/*` → 200; moves blocked (`409`) while tracking |
| Drone | Click off-target | `422 TARGET_MISMATCH` → your "click inside a box" message |
| Errors | Stop our services for 10 s | "not reachable" within 3 s; recovers by itself |
| Kafka | Watch the map and UAV marker | radar tracks and `drone_telemetry` arrive; LINK UP |

5. **Sign-off:** both teams note the date and the guide version (v3.1). Any later API change
   comes with a new guide version and its §1 change list.
