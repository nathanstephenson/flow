export const SAMPLE_RATE = 16_000;

export type Taken = { audio: Float32Array; length: number; final: boolean; forced: boolean };

export class DictationWindow {
  private readonly rate: number;
  private chunks: Float32Array[] = [];
  private committed = "";
  private seen = 0;

  constructor(rate: number) {
    this.rate = rate;
  }

  push(samples: Float32Array): void {
    this.chunks.push(samples);
  }

  take(stopping = false): Taken | undefined {
    const all = flatten(this.chunks);
    this.chunks = [all];
    if (all.length === 0 || (!stopping && all.length === this.seen)) return undefined;
    this.seen = all.length;
    const length = Math.min(all.length, 10 * this.rate);
    const window = all.subarray(0, length);
    const forced = !stopping && length === 10 * this.rate;
    const final = stopping || forced || (length >= 5 * this.rate && quietTail(window, this.rate));
    return { audio: downsample(window, this.rate), length, final, forced };
  }

  settle(text: string, taken: Taken): string {
    const heard = text.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
    if (!taken.final) return join(this.committed, heard);
    this.committed = join(this.committed, heard);
    const drop = taken.forced ? taken.length - 0.2 * this.rate : taken.length;
    this.chunks = [flatten(this.chunks).subarray(drop)];
    this.seen = 0;
    return this.committed;
  }

  prompt(): string {
    return this.committed.slice(-500);
  }
}

export function downsample(samples: Float32Array, rate: number): Float32Array {
  const ratio = rate / SAMPLE_RATE;
  const output = new Float32Array(Math.floor(samples.length / ratio));
  for (let index = 0; index < output.length; index++) {
    const start = Math.floor(index * ratio);
    const end = Math.max(start + 1, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let at = start; at < end; at++) sum += samples[at]!;
    output[index] = sum / (end - start);
  }
  return output;
}

export function wav(samples: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (offset: number, value: string) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

function quietTail(samples: Float32Array, rate: number): boolean {
  const frame = Math.floor(rate / 10);
  const levels: number[] = [];
  for (let start = 0; start + frame <= samples.length; start += frame) {
    let sum = 0;
    for (let at = start; at < start + frame; at++) sum += samples[at]! ** 2;
    levels.push(Math.sqrt(sum / frame));
  }
  const loudest = Math.max(...levels);
  return loudest > 0 && levels.slice(-3).every((level) => level < loudest / 10);
}

function flatten(chunks: Float32Array[]): Float32Array {
  if (chunks.length === 1) return chunks[0]!;
  const all = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return all;
}

function join(before: string, after: string): string {
  return [before, after].filter(Boolean).join(" ");
}
