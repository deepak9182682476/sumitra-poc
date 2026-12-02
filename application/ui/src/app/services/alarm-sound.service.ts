import { Injectable, OnDestroy } from "@angular/core";
import { BehaviorSubject } from "rxjs";
import { ToastrService } from "ngx-toastr";

/**
 * The alarm sound (assets/audio/alarm.wav, looped until the alarm is acknowledged) and its mute switch.
 *
 * - play(): a new alarm. Rings unless muted; while muted it is remembered as "waiting".
 * - stop(): the alarm was acknowledged, or "Stop this sound" was pressed: silence, nothing waiting.
 * - mute(minutes | null): silence now and for that long. null = "until I turn it on", but never longer than
 *   MAX_MUTE_MIN (60): nobody can leave the room silent for a whole shift by mistake. The alarm list,
 *   markers and the bell still show every alarm; only the sound is off.
 * - unmute(): sound back on. If an alarm arrived or was ringing during the mute and was not acknowledged,
 *   it rings again, so muting never hides an unacknowledged alarm for good.
 *
 * Timed mutes end by themselves with a notice. The mute survives a page reload (browser storage), and a
 * timed mute keeps its original end time.
 */
export interface AlarmSoundState {
  muted: boolean;
  manual: boolean;           // "until I turn it on" (still ends after MAX_MUTE_MIN)
  until: number | null;      // epoch ms the mute ends (only when muted)
  remainingS: number | null; // seconds left to show (manual mute: only in its last 5 minutes)
  waiting: boolean;          // an alarm would be ringing now if not muted
}

const STORE_KEY = "c2.alarmSound.mutedUntil"; // epoch ms, or "manual:<epoch ms cap>"
export const MAX_MUTE_MIN = 60;                 // "until I turn it on" ends by itself after this

@Injectable({ providedIn: "root" })
export class AlarmSoundService implements OnDestroy {
  private audio = new Audio();
  private mutedUntil: number | null = null; // epoch ms
  private mutedManual = false;
  private pending = false;
  private tick: any = null;

  readonly state$ = new BehaviorSubject<AlarmSoundState>(this.snapshot());

  constructor(private toastr: ToastrService) {
    this.audio.src = "assets/audio/alarm.wav";
    this.audio.loop = true;
    this.restore();
  }

  get muted(): boolean {
    return this.mutedUntil !== null && Date.now() < this.mutedUntil;
  }

  play(): void {
    this.pending = true;
    if (this.muted) {
      this.emit();
      return;
    }
    this.ring();
  }

  stop(): void {
    this.pending = false;
    this.silence();
    this.emit();
  }

  /** minutes = null: until unmuted by hand, at most MAX_MUTE_MIN. */
  mute(minutes: number | null): void {
    if (!this.audio.paused) this.pending = true; // ringing now = an unacknowledged alarm: ring again on unmute
    this.silence();
    this.mutedManual = minutes === null;
    const m = minutes === null ? MAX_MUTE_MIN : Math.min(minutes, MAX_MUTE_MIN);
    this.mutedUntil = Date.now() + m * 60000;   // also the cap of a manual mute
    this.save();
    this.startTick();
    this.emit();
  }

  unmute(byTimer = false): void {
    const wasMuted = this.mutedUntil !== null;
    this.mutedManual = false;
    this.mutedUntil = null;
    this.save();
    this.stopTick();
    if (wasMuted && byTimer) {
      this.toastr.info("Alarm sound is on again.", "Alarm sound", { timeOut: 6000 });
    }
    if (this.pending) this.ring();
    this.emit();
  }

  ngOnDestroy(): void {
    this.stopTick();
    this.silence();
  }

  // ---------------------------------------------------------------- internals

  private ring(): void {
    try {
      this.audio.currentTime = 0;
      const p: any = this.audio.play();
      if (p && p.catch) p.catch(() => { }); // the browser may block sound until the page is clicked once
    } catch (e) { }
  }

  private silence(): void {
    try {
      this.audio.pause();
      this.audio.currentTime = 0;
    } catch (e) { }
  }

  private startTick(): void {
    this.stopTick();
    this.tick = setInterval(() => {
      if (this.mutedUntil !== null && Date.now() >= this.mutedUntil) {
        this.unmute(true);
      } else {
        this.emit();
      }
    }, 1000);
  }

  private stopTick(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  private snapshot(): AlarmSoundState {
    const muted = this.muted;
    const left = muted ? Math.max(0, Math.ceil((this.mutedUntil - Date.now()) / 1000)) : null;
    return {
      muted,
      manual: muted && this.mutedManual,
      until: muted ? this.mutedUntil : null,
      // a manual mute shows no countdown until its last 5 minutes
      remainingS: muted && (!this.mutedManual || left <= 300) ? left : null,
      waiting: muted && this.pending,
    };
  }

  private emit(): void {
    this.state$.next(this.snapshot());
  }

  private save(): void {
    try {
      if (this.mutedUntil === null) localStorage.removeItem(STORE_KEY);
      else localStorage.setItem(STORE_KEY, (this.mutedManual ? "manual:" : "") + String(this.mutedUntil));
    } catch (e) { }
  }

  private restore(): void {
    let v: string | null = null;
    try { v = localStorage.getItem(STORE_KEY); } catch (e) { }
    const manual = !!v && v.startsWith("manual");
    const until = v ? Number(v.replace(/^manual:?/, "")) : NaN;   // old "manual" (no cap): treated as expired
    if (isFinite(until) && until > Date.now() && until <= Date.now() + MAX_MUTE_MIN * 60000) {
      this.mutedManual = manual;
      this.mutedUntil = until;
    } else {
      this.save(); // expired or absent: clear it
      return;
    }
    this.startTick();
    this.emit();
  }
}
