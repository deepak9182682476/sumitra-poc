#!/usr/bin/env python3
"""
Check a running Sundarbans integrator against UI_INTEGRATION_GUIDE.md.

Python 3.8+, standard library only. Copy this one file anywhere and run it.

    python3 validate_ui_api.py --camera http://<integrator-ip>:8000 --uav http://<integrator-ip>:7999

Levels
  safe (default)  Reads, plus inputs the server must REJECT before sending anything.
                  Nothing moves. Safe on the real site.
  commands        Also sends real commands: camera tracking / lock / pan / tilt / zoom,
                  drone altitude / pursuit / waypoint / moves / click-to-track / RTL.
                  Refuses to run unless both services point at simulators on the
                  integrator PC (127.0.0.1), unless you add --allow-hardware.
                  WITH --allow-hardware THE CAMERA MOVES AND THE DRONE TAKES OFF.

Options
  --token T        Bearer token, when the site has API_AUTH_ENABLED=true
  --json FILE      also write the results as JSON
  --only camera|uav

Exit code 0 when every check passes, 1 otherwise.
"""

import argparse
import json
import sys
import time
import urllib.error
import urllib.request

RESULTS = []


# ----------------------------------------------------------------------------- HTTP
def call(base, method, path, body=None, token=None, timeout=10.0):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    req.add_header("X-Client", "ui-validator")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            code, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        code, raw = e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        return None, {"_network_error": str(getattr(e, "reason", e))}
    try:
        return code, json.loads(raw or b"null")
    except ValueError:
        return code, {"_not_json": raw[:200].decode(errors="replace")}


def check(service, base, token, method, path, body=None, expect=(200,), keys=(), equals=None,
          has_error=None, name=None, timeout=10.0):
    """
    One request and its expectations:
      expect    acceptable HTTP status codes
      keys      keys that must be present in the JSON body
      equals    {key: value} that must match exactly
      has_error True: body must contain "error" (camera errors repeat message there); False: must not
    """
    code, data = call(base, method, path, body, token, timeout)
    problems = []
    if code is None:
        problems.append(f"no answer: {data.get('_network_error')}")
    else:
        if code not in expect:
            problems.append(f"HTTP {code}, expected {'/'.join(map(str, expect))}")
        if isinstance(data, dict):
            missing = [k for k in keys if k not in data]
            if missing:
                problems.append(f"missing keys {missing}")
            for k, v in (equals or {}).items():
                if data.get(k) != v:
                    problems.append(f"{k}={data.get(k)!r}, expected {v!r}")
            if has_error is True and "error" not in data:
                problems.append('expected an "error" key')
            if has_error is False and "error" in data:
                problems.append(f'unexpected error: {data["error"]}')
        elif keys or equals or has_error:
            problems.append("body is not a JSON object")
    label = name or f"{method} {path}" + (f" {json.dumps(body)}" if body is not None else "")
    RESULTS.append({"service": service, "check": label, "status": code,
                    "ok": not problems, "problems": problems,
                    "response": data if not isinstance(data, (dict, list)) or len(json.dumps(data)) < 600
                    else "(long)"})
    mark = "PASS" if not problems else "FAIL"
    print(f"{mark}  {service:6} {label}" + ("" if not problems else "\n        -> " + "; ".join(problems)))
    return code, data


def note(text):
    print(f"NOTE  {text}")


# ----------------------------------------------------------------------------- camera
def camera_safe(c, t):
    _, h = check("camera", c, t, "GET", "/health",
                 keys=("tracking_active_track_id", "visual_lock", "zoom", "velocity"))
    check("camera", c, t, "GET", "/zoom/presets", keys=("eo", "ir", "ir_zoom_table"))
    bench = isinstance(h, dict) and h.get("debug_api") == "on"
    check("camera", c, t, "POST", "/move", {"gimbal_mode": 2}, expect=(200, 400) if bench else (400,),
          name="POST /move gimbal_mode 2 -> 400 (only 0 allowed; 200 on a bench set-up)")
    check("camera", c, t, "POST", "/move", {"pan": "NaN"}, expect=(400,), equals={"status": "error"})
    check("camera", c, t, "POST", "/move", {"zoom_distance_m": -5}, expect=(400,), equals={"status": "error"})
    check("camera", c, t, "POST", "/zoom/preset", {"eo": 1}, expect=(400,), equals={"status": "error"})
    check("camera", c, t, "POST", "/zoom/step", {"dir": "x"}, expect=(400,), equals={"status": "error"})
    check("camera", c, t, "POST", "/ptz", {"track_id": 0}, expect=(400,), has_error=True,
          equals={"status": "error"})
    check("camera", c, t, "POST", "/track/start", {"track_id": 0}, expect=(400,), has_error=True)
    check("camera", c, t, "POST", "/track/start", {"track_id": "abc"}, expect=(400,), has_error=True)
    check("camera", c, t, "POST", "/tracker", {"mode": "bogus"}, expect=(400,), has_error=True,
          keys=("supported", "message"))
    check("camera", c, t, "POST", "/tracker", {"track_id": "abc"}, expect=(400,), has_error=True)
    check("camera", c, t, "POST", "/ptz", {}, expect=(400,), equals={"status": "error"},
          name="POST /ptz {} (missing track_id -> 400)")
    check("camera", c, t, "POST", "/velocity", {"pan_dps": "NaN"}, expect=(400, 403),
          name="POST /velocity NaN (403 when switched off, else 400)")
    return h


def camera_commands(c, t):
    check("camera", c, t, "POST", "/ptz", {"track_id": 105}, equals={"status": "slew_once_initiated"})
    check("camera", c, t, "POST", "/track/start", {"track_id": 105}, equals={"status": "tracking_started"})
    check("camera", c, t, "GET", "/health", equals={"tracking_active_track_id": 105},
          name="GET /health shows tracking_active_track_id 105")
    check("camera", c, t, "POST", "/track/stop", equals={"status": "tracking_stopped"})
    check("camera", c, t, "GET", "/health", equals={"tracking_active_track_id": None},
          name="GET /health shows tracking stopped")
    _, r = check("camera", c, t, "POST", "/tracker", {"mode": "manual_lock"},
                 equals={"status": "visual_lock_triggered"}, keys=("visual_lock",))
    if isinstance(r, dict) and (r.get("visual_lock") or {}).get("commanded") != "manual_lock":
        RESULTS[-1]["ok"] = False
    check("camera", c, t, "POST", "/tracker", {"mode": "cancel"}, equals={"status": "visual_tracking_cancelled"})
    check("camera", c, t, "POST", "/tracker", {"mode": "auto_start"}, equals={"status": "auto_acquisition_started"})
    check("camera", c, t, "POST", "/tracker", {"mode": "auto_stop"}, equals={"status": "auto_acquisition_stopped"})
    check("camera", c, t, "POST", "/tracker", {"track_id": 105},
          equals={"status": "radar_tracking_and_visual_lock", "track_id": 105})
    check("camera", c, t, "POST", "/tracker", {"track_id": 0},
          equals={"status": "tracking_stopped", "visual_lock_cancelled": True})
    check("camera", c, t, "POST", "/move", {"pan": 45.0, "tilt": -2.5, "zoom_distance_m": 1500},
          keys=("pan", "tilt", "zoom"), equals={"pan": 45.0, "tilt": -2.5})
    check("camera", c, t, "POST", "/move", {"tilt": 80}, equals={"tilt": 45.0},
          name="POST /move tilt 80 is clamped to 45")
    check("camera", c, t, "POST", "/zoom/step", {"dir": "+", "lens": "both", "verify": False},
          equals={"status": "ok"}, keys=("zoom", "auto_zoom"))
    check("camera", c, t, "POST", "/zoom/preset", {"eo": 5, "ir": 5, "verify": False},
          equals={"status": "ok"}, keys=("zoom",))
    check("camera", c, t, "POST", "/home", equals={"status": "returning_home"}, keys=("visual_lock_cancelled",))


# ----------------------------------------------------------------------------- uav
def uav_safe(u, t):
    _, h = check("uav", u, t, "GET", "/health",
                 keys=("telemetry_link", "auto_mode", "visual_lock", "altitude_m",
                       "drone_detection_status", "drone_track_status"))
    check("uav", u, t, "GET", "/telemetry", keys=("drones", "count", "stale_after_s"))
    check("uav", u, t, "GET", "/telemetry/__no_such_drone__", expect=(404,), keys=("error", "known"))
    check("uav", u, t, "POST", "/set_altitude", {"altitude": 99999}, expect=(400, 409))
    check("uav", u, t, "POST", "/set_altitude", {}, expect=(400, 409))
    check("uav", u, t, "POST", "/fly_track", {"track_id": "x"}, expect=(400, 409))
    check("uav", u, t, "POST", "/fly_to", {"latitude": 0, "longitude": 0}, expect=(400, 409))
    check("uav", u, t, "POST", "/move/__bad__", expect=(400,), keys=("supported",))
    check("uav", u, t, "POST", "/camera/__bad__", expect=(400,), keys=("supported",))
    check("uav", u, t, "POST", "/command", {"command": "NOT_A_COMMAND"}, expect=(400,), keys=("supported",))
    check("uav", u, t, "POST", "/visual_track/detection", {"enabled": "yes"}, expect=(400,))
    check("uav", u, t, "POST", "/visual_track/select",
          {"x": 900, "y": 10, "video_width": 640, "video_height": 360}, expect=(400,),
          name="POST /visual_track/select click outside the frame -> 400")
    check("uav", u, t, "POST", "/visual_track/select",
          {"x": 10, "y": 10, "video_width": 700, "video_height": 360}, expect=(400,),
          name="POST /visual_track/select letterboxed size -> 400")
    return h


def uav_commands(u, t):
    vt = 8.0
    check("uav", u, t, "POST", "/set_altitude", {"altitude": 300}, equals={"status": "ok", "altitude": 300.0})
    check("uav", u, t, "POST", "/fly_track", {"track_id": 105},
          equals={"status": "tracking", "auto_mode": "RADAR_PURSUIT"}, keys=("immediate_send",))
    check("uav", u, t, "POST", "/stop_tracking", equals={"status": "stopped", "was_tracking": 105})
    check("uav", u, t, "POST", "/fly_to", {"latitude": 21.9025, "longitude": 88.9142, "altitude": 300},
          equals={"status": "sent", "auto_mode": "IDLE"})
    check("uav", u, t, "POST", "/move/forward", equals={"status": "sent", "command": "MOVE_FORWARD"})
    check("uav", u, t, "POST", "/move/yaw_left", equals={"status": "sent", "command": "YAW_LEFT"})
    check("uav", u, t, "POST", "/camera/up", equals={"status": "sent", "command": "PLD_Camera_UP"})
    check("uav", u, t, "POST", "/command", {"command": "PLD_Camera_ZOOMIN"}, equals={"status": "sent"})
    check("uav", u, t, "POST", "/visual_track/detection", {"enabled": True},
          equals={"status": "ok", "detection_enabled": True}, timeout=vt)
    code, _ = check("uav", u, t, "POST", "/visual_track/select",
                    {"x": 412, "y": 233, "video_width": 640, "video_height": 360},
                    equals={"status": "tracking", "auto_mode": "VISUAL_TRACKING", "visual_lock": "LOCKED"},
                    keys=("sent", "requested", "drone_track_status"), timeout=vt)
    if code == 200:
        for method, path, body in (("POST", "/move/left", None), ("POST", "/fly_to", {"latitude": 21.9, "longitude": 88.9}),
                                   ("POST", "/set_altitude", {"altitude": 320}), ("POST", "/stop_tracking", None),
                                   ("POST", "/fly_track", {"track_id": 105}), ("POST", "/command", {"command": "MOVE_LEFT"})):
            check("uav", u, t, method, path, body, expect=(409,), equals={"auto_mode": "VISUAL_TRACKING"},
                  name=f"{method} {path} blocked while VISUAL_TRACKING -> 409")
        check("uav", u, t, "POST", "/camera/zoom_out", equals={"status": "sent"},
              name="POST /camera/zoom_out allowed while VISUAL_TRACKING")
        check("uav", u, t, "POST", "/visual_track/stop", equals={"status": "stopped", "auto_mode": "IDLE"},
              timeout=vt)
    else:
        note("select did not lock (is the Spotter GCS simulator running?); skipped the blocked-move checks")
        check("uav", u, t, "POST", "/visual_track/stop", expect=(200, 504), timeout=vt)
    check("uav", u, t, "POST", "/rtl", equals={"status": "sent", "auto_mode": "IDLE"})
    check("uav", u, t, "POST", "/visual_track/detection", {"enabled": False}, expect=(200, 504), timeout=vt)


# ----------------------------------------------------------------------------- main
def _loopback(target) -> bool:
    host = str(target or "").split(":")[0]
    return host.startswith("127.") or host in ("localhost", "::1")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--camera", default="http://127.0.0.1:8000")
    ap.add_argument("--uav", default="http://127.0.0.1:7999")
    ap.add_argument("--token")
    ap.add_argument("--level", choices=("safe", "commands"), default="safe")
    ap.add_argument("--only", choices=("camera", "uav"))
    ap.add_argument("--allow-hardware", action="store_true")
    ap.add_argument("--json")
    a = ap.parse_args()

    print(f"Sundarbans integrator UI check — level {a.level} — {time.strftime('%Y-%m-%d %H:%M:%S')}")
    cam_h = uav_h = None
    if a.only in (None, "camera"):
        cam_h = camera_safe(a.camera, a.token)
    if a.only in (None, "uav"):
        uav_h = uav_safe(a.uav, a.token)
    for name, h in (("camera", cam_h), ("uav", uav_h)):
        if isinstance(h, dict) and h.get("auth_enabled") and not a.token:
            note(f"{name}: the site has authentication on; pass --token, or most checks above get 401")

    if a.level == "commands":
        targets = {"camera": (cam_h or {}).get("camera"),
                   "uav": (uav_h or {}).get("command_target"),
                   "uav click-to-track": ((uav_h or {}).get("visual_tracking") or {}).get("command_target")}
        real = {k: v for k, v in targets.items() if v and not _loopback(v)}
        if real and not a.allow_hardware:
            print("\nREFUSED: --level commands would drive real hardware:")
            for k, v in real.items():
                print(f"  {k} -> {v}")
            print("Point the integrator at the simulators, or add --allow-hardware if that is really meant.")
            return 2
        if a.only in (None, "camera"):
            camera_commands(a.camera, a.token)
        if a.only in (None, "uav"):
            uav_commands(a.uav, a.token)

    failed = [r for r in RESULTS if not r["ok"]]
    print(f"\n{len(RESULTS) - len(failed)} passed, {len(failed)} failed")
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump({"level": a.level, "camera": a.camera, "uav": a.uav,
                       "at": time.strftime("%Y-%m-%dT%H:%M:%S"), "results": RESULTS}, f, indent=2)
        print(f"results written to {a.json}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
