# Whisper dictation sends live windows from the browser

Whisper dictation shows text in the Composer while the user speaks. Every 0.5 s, the browser sends
the audio that is not yet committed to `/api/dictation` as 16 kHz mono WAV, with the committed text
as the whisper prompt. The window is committed at a pause after 5 s, or at 10 s with 200 ms of
overlap. Each request contains at most 10 s of audio, so the time per update does not increase with
the length of the dictation.

This reverses the option that 0049 rejected, "Convert to WAV in the browser". A window is at most
approximately 320 KB, so the upload size is not a problem. WebM cannot be cut at a random point, so
WAV is necessary. `whisper-server` reads WAV directly, so the Session Host no longer needs ffmpeg.

## Considered options

- **Send all the audio again on each update.** Less code, but each update gets slower as the
  dictation gets longer.
- **Commit at a fixed 10 s.** Less code, but words at the cut can be lost or shown two times.
