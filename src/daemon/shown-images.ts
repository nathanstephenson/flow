import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ATTACHMENT_MEDIA_TYPES, MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_BASE64_BYTES, type AttachmentMediaType } from "../protocol/attachments.ts";

/**
 * Shown Images (CONTEXT.md): image files an agent shows the human with `show_image`.
 *
 * They reuse the Attachment rules (ADR 0014) for what an image may be — the same four media types,
 * the same 5 MB cap and the same `<uuid>.<ext>` ids — and the Attachment directory for where the
 * bytes live, so the existing route serves them and a Reap removes them. They are still not
 * Attachments: nothing here is ever sent to a model.
 */

export class ShownImageRefused extends Error {}

/** The largest file whose base64 form fits the Attachment cap, which is counted in base64 characters. */
export const MAX_SHOWN_IMAGE_BYTES = Math.floor(MAX_ATTACHMENT_BASE64_BYTES / 4) * 3;

/**
 * The media type the bytes actually are. Read from the content rather than the extension, because the
 * id's extension becomes the `content-type` the route serves, and a file named `.png` can be anything.
 */
export function sniffImage(bytes: Uint8Array): AttachmentMediaType | undefined {
  const at = (offset: number, ascii: string) => [...ascii].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  if (bytes[0] === 0x89 && at(1, "PNG\r\n\x1a\n")) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  return undefined;
}

export type ShownImageFile = { path: string; mediaType: AttachmentMediaType; bytes: Buffer };

/**
 * Read every requested image, or refuse the whole call. Each path is resolved against the Scope and
 * then through `realpath`, so a symlink inside the Scope cannot reach a file outside it; the bytes are
 * read from the resolved path once, so what is checked is what is copied.
 */
export async function readShownImages(scope: string, paths: string[]): Promise<ShownImageFile[]> {
  if (paths.length === 0) throw new ShownImageRefused("Name at least one image");
  if (paths.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new ShownImageRefused(`At most ${MAX_ATTACHMENTS_PER_MESSAGE} images can be shown at once`);
  const root = await scopeRoot(scope, ShownImageRefused);
  const files: ShownImageFile[] = [];
  for (const path of paths) {
    const actual = await resolveInScope(root, scope, path, root, ShownImageRefused, "Images");
    const handle = await open(actual, "r").catch(() => { throw new ShownImageRefused(`${path}: cannot be read`); });
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new ShownImageRefused(`${path}: not a file`);
      if (stat.size > MAX_SHOWN_IMAGE_BYTES) throw new ShownImageRefused(`${path}: larger than the 5 MB limit`);
      const bytes = await handle.readFile();
      if (bytes.length > MAX_SHOWN_IMAGE_BYTES) throw new ShownImageRefused(`${path}: larger than the 5 MB limit`);
      const mediaType = sniffImage(bytes);
      if (!mediaType) throw new ShownImageRefused(`${path}: not a PNG, JPEG, GIF or WebP image`);
      files.push({ path, mediaType, bytes });
    } finally {
      await handle.close();
    }
  }
  return files;
}

/** Store the images under fresh ids in `dir`, all or none. */
export function writeShownImages(dir: string, files: ShownImageFile[]): string[] {
  mkdirSync(dir, { recursive: true });
  const ids: string[] = [];
  try {
    for (const file of files) {
      const id = `${randomUUID()}.${ATTACHMENT_MEDIA_TYPES[file.mediaType]}`;
      writeFileSync(join(dir, id), file.bytes, { flag: "wx" });
      ids.push(id);
    }
  } catch (error) {
    for (const id of ids) rmSync(join(dir, id), { force: true });
    throw error;
  }
  return ids;
}

/** The Scope through `realpath`, or a refusal of the given kind. Shared with Artifacts. */
export async function scopeRoot(scope: string, Refused: new (message: string) => Error): Promise<string> {
  return await realpath(scope).catch(() => { throw new Refused("The Scope is not readable"); });
}

/**
 * Resolve `path` (absolute, or relative to `base`) through `realpath` and require the result to be
 * strictly inside `root`, so a symlink inside the Scope cannot reach a file outside it. Refuses with
 * the given kind and a message naming what the files are (`Images`, `Assets`, ...).
 */
export async function resolveInScope(
  root: string, scope: string, path: string, base: string,
  Refused: new (message: string) => Error, what: string,
): Promise<string> {
  const requested = isAbsolute(path) ? path : resolve(base, path);
  const actual = await realpath(requested).catch(() => {
    throw new Refused(`${path}: not found. ${what} must be files inside your Scope (${scope}) that the Session Host can read; write them there first`);
  });
  if (!inside(root, actual)) throw new Refused(`${path}: outside your Scope (${scope}); only files inside it can be shown`);
  return actual;
}

export function inside(root: string, path: string): boolean {
  const between = relative(root, path);
  return between === "" ? false : !between.startsWith(`..${sep}`) && between !== ".." && !isAbsolute(between);
}
