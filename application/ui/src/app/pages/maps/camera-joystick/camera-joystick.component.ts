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
  }

  private round(v: number): number { return Math.round(Math.max(-1, Math.min(1, v)) * 100) / 100; }
}
