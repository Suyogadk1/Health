/** Session-local PCM with a bounded lead-in, onset detection, and automatic end of turn. */
export class TurnDetector {
  private frames: Float32Array[] = [];
  private duration = 0;
  private loud = 0;
  private quiet = 0;
  private speaking = false;
  private noise = 0.002;
  private peak = 0;

  constructor(private rate: number, private endPause: number) {}

  finish() {
    const turn = this.speaking ? this.frames : undefined;
    this.frames = [];
    this.speaking = false;
    this.duration = this.loud = this.quiet = this.peak = 0;
    return turn;
  }

  push(frame: Float32Array, playback: boolean): { onset?: true; turn?: Float32Array[] } {
    if (!frame.length) return {};
    const ms = frame.length * 1000 / this.rate;
    let squared = 0;
    for (const sample of frame) squared += sample * sample;
    const rms = Math.sqrt(squared / frame.length);
    const floor = this.speaking ? Math.max(0.004, 2 * this.noise, Math.min(0.016, 0.1 * this.peak))
      : Math.max(playback ? 0.017 : 0.007, this.noise * (playback ? 4 : 3));
    const active = rms >= floor;
    if (!playback && !this.speaking && !active) this.noise = 0.96 * this.noise + 0.04 * Math.min(rms, 0.008);
    this.frames.push(frame);
    this.duration += ms;
    if (!this.speaking) {
      while (this.duration > 450 && this.frames.length > 1) {
        this.duration -= this.frames.shift()!.length * 1000 / this.rate;
      }
      this.loud = active ? this.loud + ms : 0;
      if (this.loud < (playback ? 155 : 85)) return {};
      this.speaking = true;
      this.peak = rms;
      return { onset: true };
    }
    this.quiet = active ? 0 : this.quiet + ms;
    if (active) this.peak = Math.max(rms, this.peak * 0.99);
    return this.quiet >= this.endPause || this.duration >= 45_000 ? { turn: this.finish() } : {};
  }
}

export function toWav(frames: Float32Array[], sourceRate: number) {
  const rate = 16000;
  const ratio = sourceRate / rate;
  const input = new Float32Array(frames.reduce((size, frame) => size + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    input.set(frame, offset);
    offset += frame.length;
  }
  const samples = Math.floor(input.length / ratio);
  const bytes = new ArrayBuffer(44 + samples * 2);
  const wave = new DataView(bytes);
  const tag = (at: number, value: string) => [...value].forEach((c, i) => wave.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF"); wave.setUint32(4, bytes.byteLength - 8, true);
  tag(8, "WAVE"); tag(12, "fmt "); wave.setUint32(16, 16, true);
  wave.setUint16(20, 1, true); wave.setUint16(22, 1, true);
  wave.setUint32(24, rate, true); wave.setUint32(28, rate * 2, true);
  wave.setUint16(32, 2, true); wave.setUint16(34, 16, true);
  tag(36, "data"); wave.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.max(start + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const value = Math.max(-1, Math.min(1, sum / (end - start)));
    wave.setInt16(44 + i * 2, value * (value < 0 ? 32768 : 32767), true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}
