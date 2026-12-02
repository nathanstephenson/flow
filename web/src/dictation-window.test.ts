import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DictationWindow, downsample, wav } from "./dictation-window.ts";

const RATE = 16_000;
const loud = (seconds: number) => new Float32Array(seconds * RATE).fill(0.5);
const quiet = (seconds: number) => new Float32Array(seconds * RATE);

describe("dictation window", () => {
  it("downsamples to 16 kHz by averaging", () => {
    assert.deepEqual([...downsample(Float32Array.from([0, 0.5, 1, 0.25, 0.25, 0.25]), 48_000)], [0.5, 0.25]);
  });

  it("encodes 16-bit mono WAV", async () => {
    const file = wav(Float32Array.from([1, -1]));
    const view = new DataView(await file.arrayBuffer());
    assert.equal(file.type, "audio/wav");
    assert.equal(file.size, 48);
    assert.equal(new TextDecoder().decode(new Uint8Array(await file.arrayBuffer(), 0, 4)), "RIFF");
    assert.equal(view.getUint32(24, true), 16_000);
    assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true)], [32767, -32767]);
  });

  it("shows live text, then commits at a pause after five seconds", () => {
    const heard = new DictationWindow(RATE);
    heard.push(loud(3));
    heard.push(quiet(0.5));
    const early = heard.take()!;
    assert.equal(early.final, false);
    assert.equal(heard.settle(" hello [BLANK_AUDIO]", early), "hello");
    assert.equal(heard.take(), undefined);

    heard.push(loud(2));
    heard.push(quiet(0.5));
    const paused = heard.take()!;
    assert.equal(paused.final, true);
    assert.equal(heard.settle(" hello there", paused), "hello there");
    assert.equal(heard.prompt(), "hello there");
    assert.equal(heard.take(), undefined);

    heard.push(loud(1));
    assert.equal(heard.settle("again", heard.take()!), "hello there again");
  });

  it("forces a commit at ten seconds and keeps 200 ms", () => {
    const heard = new DictationWindow(RATE);
    heard.push(loud(11));
    const forced = heard.take()!;
    assert.equal(forced.final, true);
    assert.equal(forced.length, 10 * RATE);
    heard.settle("long", forced);
    assert.equal(heard.take()!.length, 1.2 * RATE);
  });

  it("takes everything when stopping", () => {
    const heard = new DictationWindow(RATE);
    heard.push(loud(11));
    for (const length of [10 * RATE, RATE]) {
      const taken = heard.take(true)!;
      assert.deepEqual([taken.length, taken.final], [length, true]);
      heard.settle("part", taken);
    }
    assert.equal(heard.take(true), undefined);
  });
});
