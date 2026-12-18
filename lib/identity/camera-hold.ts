const normalGapMs = 600;
export const sampleIntervalMs = 250;
export const maxDetectorMs = 1200;
const durationMs = 1000;

export class CameraHold {
  private start: number | null = null;
  private last = -Infinity;
  private frame = -Infinity;
  private samples = 0;
  private gapMs = normalGapMs;

  reset() {
    this.start = null;
    this.last = this.frame = -Infinity;
    this.samples = 0;
    this.gapMs = normalGapMs;
  }

  // Low frame rate streams may present the same frame across two polls.
  // Don't infer twice or advance the timer on that duplicate.
  waitingForFrame(now: number, frame: number) {
    return frame === this.frame && now - this.last <= this.gapMs;
  }

  // Only the last prospective shot needs a full resolution copy.
  due(now: number) {
    return this.start !== null && this.samples >= 2 &&
      now - this.last <= this.gapMs && now - this.start >= durationMs;
  }

  observe(sampled: number, received: number, frame: number, ready: boolean, latestFrame = frame) {
    const latency = received - sampled;
    // Slow inference is only usable if the camera continued to produce frames.
    if (!ready || latency < 0 || latency > maxDetectorMs || frame <= this.frame ||
        (latency > normalGapMs && latestFrame <= frame)) {
      this.reset();
      return 0;
    }
    if (this.start === null || sampled - this.last > this.gapMs || latency > this.gapMs) {
      this.start = sampled;
      this.samples = 0;
      this.gapMs = normalGapMs;
    }
    // Allow one poll of jitter above the slowest result in this hold.
    // A single delayed response cannot finish a hold on a faster device.
    this.gapMs = Math.min(maxDetectorMs, Math.max(this.gapMs, latency + sampleIntervalMs));
    this.last = sampled;
    this.frame = frame;
    this.samples++;
    return Math.min(1, (this.samples - 1) / 2, (sampled - this.start) / durationMs);
  }
}
