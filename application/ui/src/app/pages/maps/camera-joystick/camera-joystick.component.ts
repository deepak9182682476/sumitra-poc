import {
  Component, EventEmitter, HostListener, Input, NgZone, OnDestroy, Output,
} from '@angular/core';
import { ToastrService } from 'ngx-toastr';
import { DataService } from 'src/app/services/data.service';

// Camera manual control: joystick + zoom rocker (integrator guide v3.2 §4.11, CAMERA_MANUAL_CONTROL_BRIEF.md).
// How far a control is pushed = how fast it moves. The integrator scales the speed with the zoom,
// so the UI never computes angles, speeds or zoom steps.
//   while anything is held:  POST /joystick {pan, tilt, zoom, lens} every 200 ms (also when unchanged)
//   when everything is let go: POST /joystick {pan:0, tilt:0, zoom:0} once
//   panel closed / page hidden / window loses focus: POST /joystick/stop
export type CamControl = 'idle' | 'radar' | 'manual' | 'lock';

const SEND_EVERY_MS = 200;
const KEY_DEFLECTION = 0.7;       // arrow keys and + / - while held
const GAMEPAD_DEADZONE = 0.08;    // the integrator also ignores |value| < 0.08

@Component({
  selector: 'app-camera-joystick',
  templateUrl: './camera-joystick.component.html',
  styleUrls: ['./camera-joystick.component.scss'],
})
export class CameraJoystickComponent implements OnDestroy {
  /** "eo" (Day) or "ir" (Thermal): follows the video toggle */
  @Input() lens: 'eo' | 'ir' = 'eo';
  /** last GET :8000/health answer from the panel's own poll (control, joystick.enabled, joystick.zoom) */
  @Input() set health(h: any) { this.applyHealth(h); }
  /** Camera's own visual lock is on (/health -> visual_lock.commanded): the stick is off, zoom still works
   *  (guide v3.5 §4.11: steering during a lock answers 409; integrator suggestion 2 Dec 2026: disable the stick). */
  @Input() set lockOn(v: boolean) {
    const on = !!v;
    if (on && !this.locked && (this.pan || this.tilt)) { this.pan = this.tilt = 0; this.knobX = this.knobY = 0; this.dragging = false; this.changed(); }
    if (!on && this.locked && this.message.indexOf('LOCK ON') === 0) this.message = '';   // lock released: drop its hint
    this.locked = on;
  }
  locked = false;

  // Special zoom button (digital 1x / 2x / 4x, guide v3.8 §4.13). The panel owns the call; this only draws it.
  // Label and highlight come from camera health (digitalNow), never from the last click: the integrator puts it
  // back to 1x by itself on any optical zoom change, track start, /ptz or Home.
  @Input() digitalFactors: number[] = [];   // health zoom.digital_factors; empty = no button
  @Input() digitalNow = 1;                  // max(zoom.eo_digital, zoom.ir_digital)
  @Input() digitalBusy = false;             // call on its way
  // @Output() specialZoom = new EventEmitter<void>();   (earlier: cycling button, no value)
  @Output() specialZoom = new EventEmitter<number>();   // the factor of the segment clicked
  /** radar tracking was stopped by steering: the panel refreshes its badges */
  @Output() trackingStopped = new EventEmitter<void>();
  /** who steers the camera now, from every answer */
  @Output() controlChange = new EventEmitter<CamControl>();
  /** a Z+ / Z- press went to the camera: the panel reads /health again (digital zoom is back to 1x) */
  @Output() zoomStepped = new EventEmitter<void>();

  // control state, each -1..1
  pan = 0;
  tilt = 0;
  zoom = 0;
  // knob position on screen, px from the pad centre
  knobX = 0;
  knobY = 0;

  enabled = true;           // false: same panel, controls disabled
  offReason = '';           // why it is disabled
  message = '';             // last answer that needs the operator (lock, Home, ...)
  zoomInfo: any = null;     // joystick.zoom from /health: {eo: {position, max, digital}, ir: {...}}
  // Camera angle from /health "position" (guide §4.10): {pan_deg, tilt_deg, source, tilt_at_limit, ...}.
  // null = this integrator build does not send it: the angle line is not shown.
  position: any = null;
  healthSeen = false;       // false = no /health answer yet (camera server not connected): angle line shows "--"

  private timer: any = null;
  private inFlight = false;
  private sentSinceRelease = false;
  private dragging = false;
  private zoomByPointer = false;
  private padRadius = 1;
  private keys = new Set<string>();
  private warnedThisPress = new Set<string>();
  private zoomPollTimer: any = null;
  private gamepadTimer: any = null;
  private gamepadActive = false;
  private blocked403 = false;

  // ---- Z+ / Z- preset zoom (integrator 9 Dec 2026): one press = one preset up / down on both lenses ----
  // The range comes only from GET /zoom/presets and the at_limit in each answer: no preset number is written here,
  // so the AVGS30 (0-7) and the AVGS50 (EO 0-8, IR 0-9) work with the same code.
  zsPresets: any = null;                                  // {eo: [{data, label, band}], ir: [...]}
  zsHidden = false;                                       // 501 (camera without presets): no Z+ / Z- row
  zsNoPresets = false;                                    // camera server answered without a preset list (404 / empty)
  zsNow: { [lens: string]: number } = { eo: null, ir: null };   // current preset per lens, null = unknown ("—")
  zsReply: any = null;                                    // "zoom" part of the last /zoom/step answer
  zsDir: '+' | '-' = null;                                // direction of that answer
  zsBusy = false;                                         // a press is on its way: further presses are ignored
  zsMsg = '';                                             // "Zoom not sent ..." next to the buttons
  zsNote = '';                                            // "Auto-zoom paused ..." while radar tracking
  zsRocker = false;                                       // zoomed with the rocker since the last preset: preset may differ
  private zsModel: string = null;
  private zsLoading = false;
  private zsRetryAt = 0;
  private zsNoteTimer: any = null;
  private camControlNow = '';

  constructor(private dataService: DataService, private toastr: ToastrService, private zone: NgZone) {
    this.watchGamepads();
  }

  // ---------------- status from /health ----------------

  private applyHealth(h: any) {
    if (!h) return;
    const j = h.joystick;
    if (!j) {
      this.setEnabled(false, 'Manual control is off (integrator build without joystick)');
    } else if (j.enabled === false) {
      this.setEnabled(false, 'Manual control is off');
    } else {
      this.blocked403 = false;       // /health is the latest word: switched back on
      this.setEnabled(true, '');
    }
    if (j && j.zoom) this.zoomInfo = j.zoom;
    this.healthSeen = true;
    this.camControlNow = h.control || '';
    this.zsFromHealth(h);
    this.position = h.position && typeof h.position === 'object' ? h.position : null;
    // (the panel reads "control" from its own /health poll; emitting here, inside change detection, is not allowed)
  }

  private setEnabled(on: boolean, reason: string) {
    if (!on && this.enabled) this.releaseAll(true);
    this.enabled = on;
    this.offReason = reason;
  }

  get lensZoom(): any { return this.zoomInfo ? this.zoomInfo[this.lens] : null; }
  get zoomPercent(): number {
    const z = this.lensZoom;
    if (!z || z.position == null || !z.max) return 0;
    return Math.max(0, Math.min(100, (100 * z.position) / z.max));
  }
  get zoomText(): string {
    const z = this.lensZoom;
    if (!z) return '';
    const pos = z.position == null ? 'not read yet' : z.position + ' / ' + z.max;
    return pos + (z.digital && z.digital > 1 ? '  ×' + z.digital : '');
  }

  // ---------------- camera angle (read-only, from /health) ----------------
  // The stick sends a speed (-1..1), not an angle, so the operator reads the real angle here.

  // Shown while the camera is not connected yet ("--"), and when the integrator sends "position".
  // Hidden only for an integrator build that answers /health without "position" (older version).
  get showAngle(): boolean { return !this.healthSeen || !!this.position; }
  get angleTitle(): string {
    return this.healthSeen ? 'Camera angle now. The stick sends a speed, not an angle.' : 'Camera angle: camera server not connected yet';
  }

  private angleKnown(v: any): boolean {
    return !!this.position && this.position.source !== 'unknown' && v !== null && v !== undefined && isFinite(Number(v));
  }
  get panDegText(): string {
    const v = this.position && this.position.pan_deg;
    return this.angleKnown(v) ? Number(v).toFixed(1) + '°' : '--';
  }
  get tiltDegText(): string {
    const v = this.position && this.position.tilt_deg;
    if (!this.angleKnown(v)) return '--';
    const n = Math.round(Number(v) * 10) / 10;
    return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1) + '°';   // + is up
  }
  /** stick / rocker value -1..1 as a percentage for the STICK line, e.g. 53% or -100% */
  pct(v: number): string { return Math.round((v || 0) * 100) + '%'; }

  get angleSent(): boolean { return !!this.position && this.position.source === 'commanded'; }
  get tiltAtLimit(): string {
    if (!this.angleKnown(this.position && this.position.tilt_deg)) return null;   // no angle shown: no limit either
    const l = this.position.tilt_at_limit;
    return l === 'min' || l === 'max' ? l : null;
  }

  // ---------------- stick (pointer events: mouse, touch, pen) ----------------

  onPadDown(ev: PointerEvent) {
    if (!this.enabled) return;
    if (this.locked) { this.warnOnce('lock', 'LOCK ON: cancel the lock to steer (zoom still works)'); return; }
    const pad = ev.currentTarget as HTMLElement;
    this.capture(pad, ev);
    this.dragging = true;
    this.padRadius = Math.max(1, pad.getBoundingClientRect().width / 2 - 14);
    this.moveKnob(ev, pad);
    ev.preventDefault();
  }

  onPadMove(ev: PointerEvent) {
    if (!this.dragging) return;
    this.moveKnob(ev, ev.currentTarget as HTMLElement);
  }

  onPadUp() {
    if (!this.dragging) return;
    this.dragging = false;
    this.knobX = this.knobY = 0;           // springs back to the centre
    this.pan = this.tilt = 0;
    this.changed();
  }

  // keep getting the pointer's events when it leaves the control (release outside still releases)
  private capture(el: HTMLElement, ev: PointerEvent) {
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* pointer already gone: nothing to capture */ }
  }

  private moveKnob(ev: PointerEvent, pad: HTMLElement) {
    const r = pad.getBoundingClientRect();
    let dx = ev.clientX - (r.left + r.width / 2);
    let dy = ev.clientY - (r.top + r.height / 2);
    const d = Math.hypot(dx, dy);
    if (d > this.padRadius) { dx = (dx * this.padRadius) / d; dy = (dy * this.padRadius) / d; }
    this.knobX = dx;
    this.knobY = dy;
    this.pan = this.round(dx / this.padRadius);
    this.tilt = this.round(-dy / this.padRadius);   // screen up = tilt up
    this.changed();
  }

  // ---------------- zoom rocker: +1 / -1 while pressed ----------------

  zoomPress(dir: number, ev?: PointerEvent) {
    if (!this.enabled) return;
    if (ev) { this.capture(ev.currentTarget as HTMLElement, ev); ev.preventDefault(); }
    this.zoomByPointer = true;
    this.zoom = dir;
    this.changed();
  }

  zoomRelease() {
    this.zoomByPointer = false;
    if (this.zoom === 0) return;
    this.zoom = 0;
    this.changed();
  }

  // Safety: a release anywhere on the page releases the stick / rocker (if pointer capture was not possible).
  @HostListener('document:pointerup')
  @HostListener('document:pointercancel')
  onAnyPointerUp() {
    if (this.dragging) this.onPadUp();
    if (this.zoomByPointer) this.zoomRelease();
  }

  // ---------------- keyboard (desktop) ----------------

  @HostListener('document:keydown', ['$event'])
  onKeyDown(ev: KeyboardEvent) {
    if (!this.enabled || this.typing(ev)) return;
    if (ev.key === 'Escape') { this.releaseAll(true); return; }
    // Shift + "+" = Z+, Shift + "-" = Z- (one preset per key press; plain + / - still drive the rocker)
    if (ev.shiftKey && ['Equal', 'NumpadAdd', 'Minus', 'NumpadSubtract'].indexOf(ev.code) !== -1) {
      ev.preventDefault();
      if (!ev.repeat) this.zoomStep(ev.code === 'Equal' || ev.code === 'NumpadAdd' ? '+' : '-');
      return;
    }
    if (!this.keyAxis(ev.code)) return;
    ev.preventDefault();                   // arrows would scroll the page
    if (this.keys.has(ev.code)) return;    // key repeat
    this.keys.add(ev.code);
    this.fromKeys();
  }

  @HostListener('document:keyup', ['$event'])
  onKeyUp(ev: KeyboardEvent) {
    if (!this.keys.delete(ev.code)) return;
    this.fromKeys();
  }

  // physical keys (KeyboardEvent.code), so Shift for "+" cannot leave a key stuck
  private keyAxis(code: string): boolean {
    return ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Equal', 'NumpadAdd', 'Minus', 'NumpadSubtract',
      'PageUp', 'PageDown'].indexOf(code) !== -1;
  }

  private fromKeys() {
    const k = (name: string) => this.keys.has(name) ? 1 : 0;
    this.pan = KEY_DEFLECTION * (k('ArrowRight') - k('ArrowLeft'));
    this.tilt = KEY_DEFLECTION * (k('ArrowUp') - k('ArrowDown'));
    this.zoom = KEY_DEFLECTION * (Math.max(k('Equal'), k('NumpadAdd'), k('PageUp'))
      - Math.max(k('Minus'), k('NumpadSubtract'), k('PageDown')));
    this.knobX = this.pan * this.padRadiusOr(40);
    this.knobY = -this.tilt * this.padRadiusOr(40);
    this.changed();
  }

  private padRadiusOr(px: number) { return this.padRadius > 1 ? this.padRadius : px; }

  private typing(ev: KeyboardEvent): boolean {
    const t: any = ev.target;
    const tag = t && t.tagName ? String(t.tagName).toLowerCase() : '';
    return tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable);
  }

  // ---------------- USB joystick / gamepad (optional, browser Gamepad API) ----------------

  private watchGamepads() {
    if (typeof navigator === 'undefined' || !(navigator as any).getGamepads) return;
    this.zone.runOutsideAngular(() => {
      this.gamepadTimer = setInterval(() => {
        const pads = (navigator as any).getGamepads() || [];
        const gp = Array.prototype.find.call(pads, (p: any) => p && p.connected);
        if (!gp || !this.enabled) return;
        const axis = (i: number) => {
          const v = gp.axes && gp.axes.length > i ? Number(gp.axes[i]) || 0 : 0;
          return Math.abs(v) < GAMEPAD_DEADZONE ? 0 : this.round(v);
        };
        const lt = gp.buttons && gp.buttons[6] ? gp.buttons[6].value : 0;
        const rt = gp.buttons && gp.buttons[7] ? gp.buttons[7].value : 0;
        const pan = axis(0), tilt = -axis(1);
        let zoom = -axis(3);                          // right stick y, up = zoom in
        if (!zoom && (lt || rt)) zoom = this.round(rt - lt);
        const moving = !!(pan || tilt || zoom);
        if (!moving && !this.gamepadActive) return;   // leave the screen controls alone
        this.zone.run(() => {
          this.gamepadActive = moving;
          this.pan = pan; this.tilt = tilt; this.zoom = zoom;
          this.knobX = pan * this.padRadiusOr(40);
          this.knobY = -tilt * this.padRadiusOr(40);
          this.changed();
        });
      }, 50);
    });
  }

  // ---------------- sending ----------------

  get held(): boolean { return this.pan !== 0 || this.tilt !== 0 || this.zoom !== 0; }

  private changed() {
    // lock on: keys / gamepad may not steer either; zoom passes
    if (this.locked && (this.pan || this.tilt)) {
      this.pan = this.tilt = 0; this.knobX = this.knobY = 0;
      this.warnOnce('lock', 'LOCK ON: cancel the lock to steer (zoom still works)');
    }
    if (this.held) {
      if (!this.timer) {
        this.warnedThisPress.clear();
        this.message = '';
        this.send();                                   // first message at once
        this.timer = setInterval(() => this.send(), SEND_EVERY_MS);
        this.startZoomPoll();
      }
    } else if (this.timer) {
      this.stopTimer();
      this.sendRelease();
    }
  }

  private send() {
    if (this.inFlight) return;   // slow link: skip this tick, the integrator's dead-man covers a gap
    this.inFlight = true;
    this.sentSinceRelease = true;
    if (this.zoom !== 0) { this.zsRocker = true; this.zsReply = null; }   // rocker zoom: the preset shown may be off now
    const body = { pan: this.round(this.pan), tilt: this.round(this.tilt), zoom: this.round(this.zoom), lens: this.lens };
    this.dataService.cameraJoystick(body).subscribe(
      (res: any) => { this.inFlight = false; this.onAnswer(res); },
      (err: any) => { this.inFlight = false; this.onError(err); },
    );
  }

  private sendRelease() {
    if (!this.sentSinceRelease) return;
    this.sentSinceRelease = false;
    this.dataService.cameraJoystick({ pan: 0, tilt: 0, zoom: 0, lens: this.lens }).subscribe(
      (res: any) => this.onAnswer(res),
      () => this.dataService.cameraJoystickStop().subscribe(() => {}, () => {}),   // try the plain stop too
    );
  }

  /** Stop at once: Esc, panel closed, page hidden, window lost focus, disabled. */
  releaseAll(sendStop: boolean) {
    const wasActive = !!this.timer || this.sentSinceRelease;
    this.keys.clear();
    this.dragging = false;
    this.pan = this.tilt = this.zoom = 0;
    this.knobX = this.knobY = 0;
    this.stopTimer();
    this.sentSinceRelease = false;
    if (sendStop && wasActive) {
      this.dataService.cameraJoystickStop().subscribe((res: any) => this.onAnswer(res), () => {});
    }
  }

  private stopTimer() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.stopZoomPollSoon();
  }

  private onAnswer(res: any) {
    if (!res) return;
    if (res.control) this.controlChange.emit(res.control);
    if (res.tracking_stopped) {
      this.toastr.info('Radar tracking stopped: manual control');
      this.trackingStopped.emit();
    }
    if (res.status === 'moving' && this.message) this.message = '';
  }

  private onError(err: any) {
    const body = (err && err.error) || {};
    if (err && err.status === 403) {
      this.blocked403 = true;
      this.setEnabled(false, 'Manual control is off');
      return;
    }
    if (err && err.status === 409) {
      if (body.control) this.controlChange.emit(body.control);
      if (body.status === 'busy' || body.control === 'lock') this.warnOnce('lock', 'Cancel the lock first (zoom still works)');
      else if (body.status === 'position_unknown') this.warnOnce('home', 'Press Home once, then steer (zoom still works)');
      else this.warnOnce('409', body.message || 'Camera busy');
      return;
    }
    if (err && err.status === 400) {
      console.error('BUG: /joystick refused the message (400)', body);
      this.warnOnce('400', 'Joystick message refused (400): ' + (body.message || ''));
      return;
    }
    this.warnOnce('down', 'Camera server not reachable');
  }

  private warnOnce(key: string, text: string) {
    this.message = text;
    if (this.warnedThisPress.has(key)) return;
    this.warnedThisPress.add(key);
    this.toastr.warning(text);
  }

  // While anything is held (pan, tilt or zoom), read /health every second so the zoom bar and the pan / tilt angle
  // move (the panel's own poll is every 5 s); one last read 0.7 s after release.
  private startZoomPoll() {
    if (this.zoomPollTimer) { clearTimeout(this.zoomPollTimer); this.zoomPollTimer = null; }
    const tick = () => {
      this.dataService.cameraHealth().subscribe((h: any) => this.applyHealth(h), () => {});
      this.zoomPollTimer = setTimeout(tick, 1000);
    };
    this.zoomPollTimer = setTimeout(tick, 400);
  }

  private stopZoomPollSoon() {
    if (!this.zoomPollTimer) return;
    clearTimeout(this.zoomPollTimer);
    // one last read after the camera has settled
    this.zoomPollTimer = setTimeout(() => {
      this.zoomPollTimer = null;
      this.dataService.cameraHealth().subscribe((h: any) => this.applyHealth(h), () => {});
    }, 700);
  }

  // ---------------- Z+ / Z- preset zoom ----------------

  /** /health: current preset per lens (zoom.last_eo / last_ir = last preset the integrator sent) and the camera model */
  private zsFromHealth(h: any) {
    const model = typeof h.camera_model === 'string' ? h.camera_model : '';
    if (model !== this.zsModel && Date.now() >= this.zsRetryAt) {   // first answer, or another camera fitted
      this.zsModel = model;
      this.zsHidden = false;
      this.zsNoPresets = false;
      this.zsPresets = null;
      this.zsReply = null;
      this.zsLoadPresets();
    }
    const z = h.zoom || {};
    ['eo', 'ir'].forEach((l) => {
      if (!(('last_' + l) in z)) return;                 // older build without it: keep the value from the last answer
      const v = z['last_' + l];
      const n = typeof v === 'number' && isFinite(v) ? v : null;
      if (n !== this.zsNow[l]) {
        this.zsNow[l] = n;
        if (this.zsReply && this.zsReply[l] && this.zsReply[l].to !== n) this.zsReply = null;   // changed elsewhere (auto-zoom)
      }
    });
  }

  private zsLoadPresets() {
    if (this.zsLoading) return;
    this.zsLoading = true;
    this.dataService.cameraZoomPresets().subscribe(
      (p: any) => {
        this.zsLoading = false;
        this.zsPresets = p || null;
        // if (!this.zsLenses.length) this.zsHidden = true;          // no preset list: no buttons   (first version)
        if (!this.zsLenses.length) this.zsNoPresets = true;          // buttons stay on screen, greyed
      },
      (err: any) => {
        this.zsLoading = false;
        // if (err && (err.status === 501 || err.status === 404)) { this.zsHidden = true; return; }   (first version: hid the row)
        if (err && err.status === 501) { this.zsHidden = true; return; }        // camera without presets
        if (err && err.status === 404) { this.zsNoPresets = true; return; }     // older integrator build: greyed
        this.zsModel = null;                                       // not reachable: try again in 10 s
        this.zsRetryAt = Date.now() + 10000;
      },
    );
  }

  get zsLenses(): string[] {
    const p = this.zsPresets;
    return ['eo', 'ir'].filter((l) => p && Array.isArray(p[l]) && p[l].length);
  }
  // get zsShow(): boolean { return !this.zsHidden && this.zsLenses.length > 0; }   (first version: row only once presets came)
  // Row is always on screen (also with the camera server down: greyed, "—"); hidden only on a 501 from the camera.
  get zsShow(): boolean { return !this.zsHidden; }
  /** preset list loaded: the buttons can be used */
  get zsReady(): boolean { return this.zsLenses.length > 0; }

  private zsEntry(l: string): any {
    const list = (this.zsPresets && this.zsPresets[l]) || [];
    const n = this.zsNow[l];
    return n == null ? null : list.find((e: any) => e && e.data === n) || null;
  }
  /** "Preset 3 (600-800 m)", same text as the /zoom/step answer; "—" when not known */
  zsText(l: string): string {
    const e = this.zsEntry(l);
    if (e) return e.band ? e.label + ' (' + e.band + ')' : e.label;
    const r = this.zsReply && this.zsReply[l];
    if (r && r.label && r.to === this.zsNow[l]) return r.label;
    return this.zsNow[l] == null ? '—' : 'Preset ' + this.zsNow[l];
  }
  get zsIrDiffers(): boolean {
    return this.zsLenses.indexOf('ir') !== -1 && this.zsLenses.indexOf('eo') !== -1 && this.zsText('ir') !== this.zsText('eo');
  }
  /** confirmed false on a lens in the last answer: camera read back a different preset (null = no read, shown normally) */
  get zsUnconfirmed(): boolean {
    const r = this.zsReply;
    return !!r && ['eo', 'ir'].some((l) => r[l] && r[l].confirmed === false);
  }
  get zsTitle(): string {
    if (!this.zsReady) return this.zsNoPresets ? 'The camera server sent no zoom presets' : 'Camera server not connected';
    if (this.zsUnconfirmed) return 'The camera read back a different preset than the one sent';
    if (this.zsRocker) return 'Zoomed with the rocker since: the next Z+ / Z- starts from the camera\'s own preset';
    return 'Zoom preset now (Day lens' + (this.zsIrDiffers ? ', Thermal below' : '') + ')';
  }

  /** tooltip of Z- / Z+: what the button does and the preset now (the label between the buttons was removed 9 Dec) */
  zsBtnTitle(dir: '+' | '-'): string {
    if (!this.zsReady) return this.zsTitle;
    const what = this.zsAtLimit(dir) ? (dir === '+' ? 'Last preset (longest range)' : 'First preset (widest)')
      : (dir === '+' ? 'Zoom in one preset (Shift + +)' : 'Zoom out one preset (Shift + -)');
    return what + '\nNow: ' + this.zsText('eo') + (this.zsIrDiffers ? ', IR ' + this.zsText('ir') : '');
  }

  /** grey a button only when every lens is at its last (Z+) or first (Z-) preset */
  zsAtLimit(dir: '+' | '-'): boolean {
    if (this.zsRocker) return false;                 // after a rocker zoom the camera may be anywhere: let the press decide
    const lenses = this.zsLenses;
    return lenses.length > 0 && lenses.every((l) => this.zsLensAtLimit(l, dir));
  }
  private zsLensAtLimit(l: string, dir: '+' | '-'): boolean {
    const r = this.zsReply && this.zsDir === dir && this.zsReply[l];
    if (r && r.at_limit === true) return true;       // the integrator said so for this direction
    const n = this.zsNow[l];
    const datas = ((this.zsPresets && this.zsPresets[l]) || []).map((e: any) => e && e.data).filter((d: any) => typeof d === 'number');
    if (n == null || !datas.length) return false;
    return dir === '+' ? n >= Math.max(...datas) : n <= Math.min(...datas);
  }

  zoomStep(dir: '+' | '-') {
    // if (!this.enabled || this.zsBusy || !this.zsShow || this.zsAtLimit(dir)) return;   (first version)
    if (!this.enabled || this.zsBusy || !this.zsShow || !this.zsReady || this.zsAtLimit(dir)) return;   // one request at a time
    this.zsBusy = true;
    this.zsMsg = '';
    this.dataService.cameraZoomStep(dir, 'both').subscribe(
      (res: any) => {
        this.zsBusy = false;
        const z = (res && res.zoom) || {};
        this.zsReply = z;
        this.zsDir = dir;
        this.zsRocker = false;
        ['eo', 'ir'].forEach((l) => { if (z[l] && typeof z[l].to === 'number') this.zsNow[l] = z[l].to; });
        const sent = ['eo', 'ir'].some((l) => z[l] && z[l].sent);
        if (sent) {
          this.zoomStepped.emit();
          // during radar tracking a press pauses auto-zoom until the next track start or slew
          if (res.auto_zoom && this.camControlNow === 'radar') this.zsShowNote('Auto-zoom paused until next track / slew');
        }
      },
      (err: any) => {
        this.zsBusy = false;
        const body = (err && err.error) || {};
        if (err && err.status === 501) { this.zsHidden = true; this.toastr.warning(body.message || 'Zoom presets not supported by this camera'); return; }
        if (err && err.status === 400) console.error('BUG: /zoom/step refused the message (400)', body);
        this.zsMsg = !err || !err.status ? 'Zoom not sent: no answer from the camera server'
          : 'Zoom not sent (' + err.status + (body.message ? ': ' + body.message : '') + ')';
      },
    );
  }

  private zsShowNote(text: string) {
    this.zsNote = text;
    if (this.zsNoteTimer) clearTimeout(this.zsNoteTimer);
    this.zsNoteTimer = setTimeout(() => { this.zsNote = ''; this.zsNoteTimer = null; }, 8000);
  }

  // ---------------- safety stops ----------------

  @HostListener('window:blur')
  onBlur() { this.releaseAll(true); }

  @HostListener('document:visibilitychange')
  onVisibility() { if (document.hidden) this.releaseAll(true); }

  // page closed or reloaded while the stick is held: stop at once (guide §4.11: /joystick/stop is always allowed)
  @HostListener('window:pagehide')
  onPageHide() { this.releaseAll(true); }

  ngOnDestroy() {                // panel closed or collapsed
    this.releaseAll(true);
    if (this.zoomPollTimer) clearTimeout(this.zoomPollTimer);
    if (this.gamepadTimer) clearInterval(this.gamepadTimer);
    if (this.zsNoteTimer) clearTimeout(this.zsNoteTimer);
  }

  private round(v: number): number { return Math.round(Math.max(-1, Math.min(1, v)) * 100) / 100; }
}
