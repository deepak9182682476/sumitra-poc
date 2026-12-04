// V5 (integrator review, 4 Dec 2026): "NO VIDEO" over a picture whose feed has stopped.
// An MJPEG <img> keeps showing its last frame when the camera drops, so it looks live.
// This asks the streaming server's GET /status every 2 s and marks a picture as down when its
// source has had no frame for more than 3 s ("never" counts as down too).
// Only pictures that go through the streaming server (http://host:5004/stream?ip=<key>) are checked;
// any other URL is never marked.
// No new packages: plain fetch + setInterval.

export class VideoHealth {
  private down: { [id: string]: boolean } = {};
  private timer: any = null;

  // urls: the picture URLs currently on screen (empty / null entries are ignored)
  constructor(private urls: () => string[], private intervalMs = 2000, private staleSec = 3) {}

  start() {
    if (this.timer) return;
    this.poll();
    this.timer = setInterval(() => this.poll(), this.intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // true = show NO VIDEO over this picture
  isDown(url: string): boolean {
    const p = VideoHealth.parse(url);
    return !!p && !!this.down[p.statusUrl + "|" + p.key];
  }

  // "http://host:5004/stream?ip=eo&q=hd" -> { statusUrl: "http://host:5004/status", key: "eo" }
  static parse(url: string): { statusUrl: string; key: string } | null {
    const m = /^(https?:\/\/[^/?#]+)\/stream\?(.*)$/i.exec(url || "");
    if (!m) return null;
    const key = new URLSearchParams(m[2]).get("ip");
    return key ? { statusUrl: m[1] + "/status", key } : null;
  }

  private poll() {
    const groups: { [statusUrl: string]: string[] } = {};
    for (const u of this.urls() || []) {
      const p = VideoHealth.parse(u);
      if (!p) continue;
      (groups[p.statusUrl] = groups[p.statusUrl] || []).push(p.key);
    }
    Object.keys(groups).forEach((statusUrl) => {
      const keys = groups[statusUrl];
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const t = setTimeout(() => ctl && ctl.abort(), 1500);
      fetch(statusUrl, { cache: "no-store", signal: ctl ? ctl.signal : undefined } as any)
        .then((r) => r.json())
        .then((d: any) => {
          const cams = (d && d.cameras) || {};
          keys.forEach((k) => {
            const c = cams[k];
            const age = c ? c.seconds_since_last_frame : "never";
            this.down[statusUrl + "|" + k] = !c || age === "never" || +age > this.staleSec;
          });
        })
        // server not answering = no pictures from it
        .catch(() => keys.forEach((k) => (this.down[statusUrl + "|" + k] = true)))
        .then(() => clearTimeout(t));
    });
  }
}
