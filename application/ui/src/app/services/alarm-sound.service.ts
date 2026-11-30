import { Injectable, OnDestroy } from "@angular/core";
import { BehaviorSubject } from "rxjs";
import { ToastrService } from "ngx-toastr";

/**
 * The alarm sound (assets/audio/alarm.wav, looped until the alarm is acknowledged) and its mute switch.
 *
 * - play(): a new alarm. Rings unless muted; while muted it is remembered as "waiting".
 * - stop(): the alarm was acknowledged, or "Stop this sound" was pressed: silence, nothing waiting.
 * - mute(minutes | null): silence now and for that long (null = until unmuted by hand). The alarm list,
 *   markers and the bell still show every alarm; only the sound is off.
 * - unmute(): sound back on. If an alarm arrived or was ringing during the mute and was not acknowledged,
 *   it rings again, so muting never hides an unacknowledged alarm for good.
 *
 * Timed mutes end by themselves with a notice. The mute survives a page reload (browser storage), and a
 * timed mute keeps its original end time.
 */
export interface AlarmSoundState {
  muted: boolean;
  until: number | null;      // epoch ms; null = until unmuted by hand (only when muted)
  remainingS: number | null; // seconds left of a timed mute
  waiting: boolean;          // an alarm would be ringing now if not muted
}

const STORE_KEY = "c2.alarmSound.mutedUntil"; // epoch ms, or "manual"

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
    return this.mutedManual || (this.mutedUntil !== null && Date.now() < this.mutedUntil);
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

  /** minutes = null: until unmuted by hand. */
  mute(minutes: number | null): void {
    if (!this.audio.paused) this.pending = true; // ringing now = an unacknowledged alarm: ring again on unmute
    this.silence();
    this.mutedManual = minutes === null;
    this.mutedUntil = minutes === null ? null : Date.now() + minutes * 60000;
    this.save();
    this.startTick();
    this.emit();
  }

  unmute(byTimer = false): void {
    const wasMuted = this.muted || this.mutedManual || this.mutedUntil !== null;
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
      if (!this.mutedManual && this.mutedUntil !== null && Date.now() >= this.mutedUntil) {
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
    const timed = muted && !this.mutedManual && this.mutedUntil !== null;
    return {
      muted,
      until: timed ? this.mutedUntil : null,
      remainingS: timed ? Math.max(0, Math.ceil((this.mutedUntil - Date.now()) / 1000)) : null,
      waiting: muted && this.pending,
    };
  }

  private emit(): void {
    this.state$.next(this.snapshot());
  }

  private save(): void {
    try {
      if (this.mutedManual) localStorage.setItem(STORE_KEY, "manual");
      else if (this.mutedUntil !== null) localStorage.setItem(STORE_KEY, String(this.mutedUntil));
      else localStorage.removeItem(STORE_KEY);
    } catch (e) { }
  }

  private restore(): void {
    let v: string | null = null;
    try { v = localStorage.getItem(STORE_KEY); } catch (e) { }
    if (v === "manual") {
      this.mutedManual = true;
    } else if (v && Number(v) > Date.now()) {
      this.mutedUntil = Number(v);
    } else {
      this.save(); // expired or absent: clear it
      return;
    }
    this.startTick();
    this.emit();
  }
}
