// SDE Spotter UAV control (ICD SDE-ICD-SPT-001): the UI calls these, the backend sends UDP/JSON to the SDE GCS.
const router = require("express").Router();
const icd = require("../service/uavIcd");
const env = require("../config/env");
// icd.start();   // earlier: always bound UDP 3250 / 3257
// Review S4: the direct SDE route is a second command path to the drone; the integrator (:7999) is the one path now.
// Off unless LEGACY_PEER_CALLS=on in .env: no UDP ports are bound and every /api/uav call answers 410.
if (env.legacy_peer_calls) icd.start();
router.use((req, res, next) => {
  if (env.legacy_peer_calls) return next();
  res.status(410).json({ status: "error", message: "Direct SDE route is switched off (LEGACY_PEER_CALLS=off): use the integrator drone API (:7999)" });
});

function reply(res, r) {
  if (r.ok) return res.json({ status: "sent", sent: r.sent, to: r.to });
  return res.status(r.status || 502).json({ status: "error", message: r.error, supported: r.supported });
}
const int = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?\d+$/.test(v.trim()) ? parseInt(v, 10) : NaN);

// {"command":"MOVE_FORWARD"} etc. (ICD 5.1)
router.post("/command", async (req, res) => {
  const command = req.body && req.body.command;
  reply(res, await icd.sendCommand(typeof command === "string" ? command : ""));
});

// {"enabled": true|false} -> SET_DETECTION (ICD 6.1)
router.post("/detection", async (req, res) => {
  const enabled = req.body && req.body.enabled;
  if (typeof enabled !== "boolean") return res.status(400).json({ status: "error", message: "enabled must be true or false" });
  reply(res, await icd.setDetection(enabled));
});

// {"x":640,"y":360,"video_width":1280,"video_height":720} -> SELECT_TARGET (ICD 6.2)
router.post("/select-target", async (req, res) => {
  const b = req.body || {};
  const w = b.video_width == null ? undefined : int(b.video_width);
  const h = b.video_height == null ? undefined : int(b.video_height);
  reply(res, await icd.selectTarget(int(b.x), int(b.y), w, h));
});

// STOP_TRACKING (ICD 6.3)
router.post("/stop-tracking", async (req, res) => reply(res, await icd.stopTracking()));

// detection / tracking ACK state, last telemetry, last message sent
router.get("/status", (req, res) => res.json(icd.status()));

module.exports = router;
