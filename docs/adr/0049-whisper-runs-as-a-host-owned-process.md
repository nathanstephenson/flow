# Whisper runs as a host-owned process

Status: the WebM upload and the ffmpeg requirement are superseded by
[0050](0050-whisper-dictation-sends-live-windows-from-the-browser.md).

Dictation has two engines, selected by a Setting: the browser's own speech recognition, or
whisper.cpp on the Session Host. For whisper, the Session Host starts `whisper-server` when it
starts, and stops it when it stops or when the Setting changes. The Session Host downloads the
selected English model from Hugging Face into `<stateRoot>/whisper/`. The browser sends the
recording as recorded (WebM/Opus), and `whisper-server --convert` changes it with ffmpeg.

The model stays in memory for the life of the Session Host, so the first dictation has no delay.

## Considered options

- **A whisper-server URL in Settings.** Less code, but the operator must install, start and keep a
  second service, and the Session Host cannot report why dictation does not work.
- **Start on first use, or stop when idle.** Uses less memory, but the first dictation after a
  start waits for the model to load.
- **Convert to WAV in the browser.** No ffmpeg on the host, but uploads are approximately ten
  times larger.
- **Model path in Settings.** No network access, but the operator must find and download the file.

## Consequences

- The Session Host needs `whisper-server` and `ffmpeg` on PATH (or a `whisper-server` path in
  Settings). If one is missing, the Settings page shows the reason and `/api/dictation` answers 409.
- The first start with a new model needs network access and disk space for the model.
- `whisper-server` runs outside Filesystem Isolation. It is a Session Host service, not Agent
  Session work.
