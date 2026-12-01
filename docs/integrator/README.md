# UI integration kit — Sundarbans POC integrator

Everything the C2 / UI team needs to talk to the integrator, in one folder. Copy the whole
folder into your project (for example `docs/integrator/`).

| File | What it is |
|---|---|
| `UI_INTEGRATION_GUIDE.md` / `.html` | **The contract.** Addresses, every call with real requests and responses, errors, the rules for which buttons work when. Read §2, §3 and §7 first. |
| `openapi/camera_api.json` | OpenAPI 3 for the camera service (`:8000`), only the calls the UI uses |
| `openapi/uav_api.json` | OpenAPI 3 for the drone service (`:7999`), only the calls the UI uses |
| `examples/kafka_radar_processed.json` | one real `radar_processed` message |
| `examples/kafka_drone_telemetry.json` | one real `drone_telemetry` message |
| `validate_ui_api.py` | checks a running integrator against the guide (Python 3, no packages) |
| `REVIEW_REPLY_2026-11-30.md` / `.html` | our reply to your integration report: must-fix items, answers, joint validation plan |

The OpenAPI files and examples are generated from the integrator code, and the guide's
examples were captured from the running services, so the three agree.

## Quick start

1. Get `<integrator-ip>` from the integrator team.
2. Check you can reach it:
   ```bash
   curl http://<integrator-ip>:8000/health
   curl http://<integrator-ip>:7999/health
   ```
3. Check the server matches this kit (nothing moves at this level, safe on site):
   ```bash
   python3 validate_ui_api.py --camera http://<integrator-ip>:8000 --uav http://<integrator-ip>:7999
   ```
4. Import `openapi/*.json` into Postman / Insomnia to try calls by hand, or generate a typed client
   (for example `npx @openapitools/openapi-generator-cli generate -g typescript-fetch -i openapi/uav_api.json -o src/api/uav`).
5. Subscribe to Kafka `radar_processed` and `drone_telemetry` on `<integrator-ip>:9092`.

## Testing commands without hardware

Ask the integrator team to run the services against the simulators (simulated drone telemetry,
simulated Spotter GCS, recorded radar). Then run:

```bash
python3 validate_ui_api.py --camera http://<integrator-ip>:8000 --uav http://<integrator-ip>:7999 --level commands
```

`--level commands` sends real commands (camera tracking, lock, pan / tilt / zoom; drone altitude,
pursuit, waypoint, moves, click-to-track, RTL) and checks every answer and every mode rule. It
**refuses to run** if the integrator is connected to the real camera or drone. Never add
`--allow-hardware` unless the integrator team asks for it: the camera would move and the drone take off.

Add `--json results.json` to keep a record, `--token <t>` when the site has authentication on.

## Using this kit with an AI coding assistant (Claude or similar)

Put this folder in the repository and give the assistant a prompt like:

```text
Read docs/integrator/UI_INTEGRATION_GUIDE.md (the API contract) and the OpenAPI files in
docs/integrator/openapi/. Then:
1. Build one API client module for the camera service (:8000) and the UAV service (:7999):
   base URLs from one config entry, optional Bearer token, JSON in/out, timeouts as in §2
   (8 s for /visual_track/*, 3 s otherwise), and one error handler for §3.2
   (any non-2xx status; show "message", falling back to "error").
2. Check our existing UI code against the guide: every endpoint path, request field, unit
   (§3.1: radar range is km, range_m is metres) and button-enable rule (§7). List mismatches
   with file and line before changing anything.
3. Do not invent endpoints or fields that are not in the guide or the OpenAPI files.
```

Rules for the assistant (and for people):

* The guide and the OpenAPI files are the source of truth. If they seem to disagree, the guide
  wins and the integrator team should be told.
* Units: `track.range` is **km**, `track.range_m` and `plot.plot_rng` are **metres**.
* A response is a failure when the HTTP status is not 2xx; show its `message` (or `error`).
* Disable drone movement buttons whenever `auto_mode` is `VISUAL_TRACKING`; keep RTL always enabled.
* Use `track.id` from `radar_processed` as the `track_id` for the camera and the drone.

## Questions and changes

Send questions, or anything in the guide that does not match what you see, to the integrator
team with the output of `validate_ui_api.py --json results.json`. API changes are announced
with a new guide version and listed in §1 of the guide.
