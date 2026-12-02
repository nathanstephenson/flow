import { useEffect, useRef, useState } from "react";

import type { DictationEngine } from "../../src/protocol/settings.ts";
import { authenticatedFetch } from "@/authentication.ts";
import { toast } from "@/components/ui/toaster.tsx";
import { DictationWindow, wav, type Taken } from "@/dictation-window.ts";

export type DictationState = "idle" | "recording" | "transcribing";

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type RecognitionGlobals = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };

const WORKLET = `registerProcessor("dictation", class extends AudioWorkletProcessor {
  process([input]) {
    if (input[0]) this.port.postMessage(input[0].slice());
    return true;
  }
});`;

const Recognition = typeof window === "undefined"
  ? undefined
  : (window as RecognitionGlobals).SpeechRecognition ?? (window as RecognitionGlobals).webkitSpeechRecognition;

export function dictationAvailable(engine: DictationEngine): boolean {
  if (engine === "browser") return Recognition !== undefined;
  if (engine === "whisper") return typeof AudioWorkletNode !== "undefined" && navigator.mediaDevices !== undefined;
  return false;
}

/** `onText` receives everything heard since `toggle` started this dictation, each time it changes. */
export function useDictation(engine: DictationEngine, onText: (text: string) => void) {
  const [state, setState] = useState<DictationState>("idle");
  const latest = useRef(onText);
  latest.current = onText;
  const stop = useRef<() => void>(undefined);
  const cancel = useRef<() => void>(undefined);

  useEffect(() => () => cancel.current?.(), []);

  const listen = (): void => {
    const recognition = new Recognition!();
    recognition.lang = "en-US";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => latest.current(Array.from(event.results, (result) => result[0]?.transcript ?? "").join("").trim());
    recognition.onerror = (event) => {
      if (event.error !== "aborted" && event.error !== "no-speech") toast.error(`Dictation failed: ${event.error}`);
    };
    recognition.onend = () => setState("idle");
    stop.current = () => recognition.stop();
    cancel.current = () => recognition.abort();
    recognition.start();
    setState("recording");
  };

  const record = async (): Promise<void> => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error("The browser refused access to the microphone");
      return;
    }
    const context = new AudioContext();
    const module = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    await context.audioWorklet.addModule(module);
    URL.revokeObjectURL(module);
    const node = new AudioWorkletNode(context, "dictation");
    const heard = new DictationWindow(context.sampleRate);
    node.port.onmessage = (event: MessageEvent<Float32Array>) => heard.push(event.data);
    context.createMediaStreamSource(stream).connect(node);

    let stopping = false;
    let cancelled = false;
    let wake = () => {};
    const release = () => {
      node.port.onmessage = null;
      stream.getTracks().forEach((track) => track.stop());
    };
    const send = async (taken: Taken): Promise<void> => {
      const text = await transcribe(wav(taken.audio), heard.prompt());
      if (!cancelled) latest.current(heard.settle(text, taken));
    };
    const end = () => {
      stopping = true;
      release();
      wake();
    };
    stop.current = end;
    cancel.current = () => {
      cancelled = true;
      end();
    };
    setState("recording");
    try {
      while (!stopping) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 500);
        });
        const taken = stopping ? undefined : heard.take();
        if (taken) await send(taken);
      }
      if (!cancelled) setState("transcribing");
      for (let taken = heard.take(true); taken && !cancelled; taken = heard.take(true)) await send(taken);
    } catch (error) {
      if (!cancelled) toast.error(error instanceof Error ? error.message : "Dictation failed");
    } finally {
      release();
      void context.close();
      if (!cancelled) setState("idle");
    }
  };

  const transcribe = async (audio: Blob, prompt: string): Promise<string> => {
    const response = await authenticatedFetch(`/api/dictation?prompt=${encodeURIComponent(prompt)}`, {
      method: "POST",
      headers: { "content-type": audio.type },
      body: audio,
    });
    const body = (await response.json()) as { text?: string; error?: string };
    if (!response.ok) throw new Error(body.error ?? `Dictation failed (${response.status})`);
    return body.text ?? "";
  };

  const toggle = (): void => {
    if (state === "recording") {
      stop.current?.();
      return;
    }
    if (state !== "idle") return;
    if (engine === "browser") listen();
    else if (engine === "whisper") void record();
  };

  return { available: dictationAvailable(engine), state, toggle };
}
