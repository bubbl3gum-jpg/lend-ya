// At four samples per second allow one skipped interval, but never let a
// stalled detector, a frozen camera or one good frame run out a timer.
export const maxGapMs = 600;
const durationMs = 1000;

export class CameraHold {
  private start: number | null = null;
  private last = -Infinity;
  private frame = -Infinity;

  reset() {
    this.start = null;
    this.last = this.frame = -Infinity;
  }

  // Only the last prospective shot needs a full resolution copy.
  due(now: number) {
    return this.start !== null && now - this.last <= maxGapMs && now - this.start >= durationMs;
  }

  observe(sampled: number, received: number, frame: number, ready: boolean) {
    if (!ready || received - sampled > maxGapMs || frame <= this.frame) {
      this.reset();
      return 0;
    }
    if (this.start === null || sampled - this.last > maxGapMs) this.start = sampled;
    this.last = sampled;
    this.frame = frame;
    return Math.min(1, (sampled - this.start) / durationMs);
  }
}
