import { useEffect, useRef, useState } from "react";

import type { DictationEngine } from "../../src/protocol/settings.ts";
import { authenticatedFetch } from "@/authentication.ts";
import { toast } from "@/components/ui/toaster.tsx";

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

const Recognition = typeof window === "undefined"
  ? undefined
  : (window as RecognitionGlobals).SpeechRecognition ?? (window as RecognitionGlobals).webkitSpeechRecognition;

export function dictationAvailable(engine: DictationEngine): boolean {
  if (engine === "browser") return Recognition !== undefined;
  if (engine === "whisper") return typeof MediaRecorder !== "undefined" && navigator.mediaDevices !== undefined;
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
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const release = () => stream.getTracks().forEach((track) => track.stop());
    recorder.ondataavailable = (event) => chunks.push(event.data);
    recorder.onstop = () => {
      release();
      void transcribe(new Blob(chunks, { type: recorder.mimeType }));
    };
    stop.current = () => recorder.stop();
    cancel.current = () => {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
      release();
    };
    recorder.start();
    setState("recording");
  };

  const transcribe = async (audio: Blob): Promise<void> => {
    setState("transcribing");
    try {
      const response = await authenticatedFetch("/api/dictation", {
        method: "POST",
        headers: { "content-type": audio.type || "application/octet-stream" },
        body: audio,
      });
      const body = (await response.json()) as { text?: string; error?: string };
      if (!response.ok) throw new Error(body.error ?? `Dictation failed (${response.status})`);
      if (body.text) latest.current(body.text);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Dictation failed");
    } finally {
      setState("idle");
    }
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
