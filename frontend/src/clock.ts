// Playback clock. Time advances from the wall clock, never from the frame count.

export class PlaybackClock {
  private base = 0;
  private stamp = 0;
  private _playing = false;
  private _speed = 5;
  private listeners = new Set<() => void>();
  start = 0;
  end = 1;
  /** Bumped whenever the state changes other than by time passing. */
  version = 0;

  get playing() { return this._playing; }
  get speed() { return this._speed; }

  now(): number {
    if (!this._playing) return this.base;
    const t = this.base + ((performance.now() - this.stamp) / 1000) * this._speed;
    if (t < this.end) return t;
    this.base = this.end;
    this._playing = false;
    queueMicrotask(() => this.emit());
    return this.end;
  }

  private rebase(t: number) {
    this.base = Math.min(this.end, Math.max(this.start, t));
    this.stamp = performance.now();
  }

  setRange(start: number, end: number, at = start) {
    this.start = start;
    this.end = end;
    this.rebase(at);
    this.emit();
  }
  play() {
    if (this.base >= this.end) this.base = this.start;
    this.stamp = performance.now();
    this._playing = true;
    this.emit();
  }
  pause() {
    this.rebase(this.now());
    this._playing = false;
    this.emit();
  }
  seek(t: number) { this.rebase(t); this.emit(); }
  setSpeed(s: number) { this.rebase(this.now()); this._speed = s; this.emit(); }

  subscribe = (f: () => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  private emit() { this.version++; this.listeners.forEach((f) => f()); }
}
