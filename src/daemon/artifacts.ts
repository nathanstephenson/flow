import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, extname, join } from "node:path";

import {
  ARTIFACT_ID, MAX_ARTIFACT_ASSETS, MAX_ARTIFACT_BUNDLE_BYTES, MAX_ARTIFACT_COMMENT_BODY,
  MAX_ARTIFACT_COMMENTS_PER_THREAD, MAX_ARTIFACT_HTML_BYTES, MAX_ARTIFACT_THREADS,
  type ArtifactAnchor, type ArtifactCommentAuthor, type ArtifactCommentsChanged, type ArtifactSummary, type ArtifactThread,
} from "../protocol/artifacts.ts";
import type { AgentEvent, LoggedEvent } from "../protocol/events.ts";
import { artifactBridgeScript } from "../client/artifact-bridge.ts";
import { resolveInScope, scopeRoot, sniffImage } from "./shown-images.ts";

/**
 * Artifacts (CONTEXT.md, ADR 0051): interactive HTML documents an agent shows the human with
 * `show_artifact`, their revisions, and the comments on them.
 *
 * A revision is copied out of the Scope when the tool is called — the HTML and every asset it
 * references by a relative path inside the Scope — and stored under `artifacts/<id>/r<n>/`. A client
 * never loads those files directly: it asks for a revision and gets one self-contained document,
 * with the CSP first, every asset inlined as a `data:` URI, and the comment bridge added.
 */

export class ArtifactRefused extends Error {}
export class ArtifactNotFound extends Error {}

export type ArtifactAsset = { key: string; mediaType: string; bytes: Buffer };
export type ArtifactBundle = {
  html: Buffer;
  /** Stored assets, keyed by content hash and extension. */
  assets: ArtifactAsset[];
  /** Original reference in the HTML → stored asset key. */
  refs: Record<string, string>;
  /** Per stored stylesheet: original reference in that CSS → stored asset key. */
  cssRefs: Record<string, Record<string, string>>;
  /** References left as they were: remote, root-relative or otherwise not bundled. They will not load. */
  skipped: string[];
};

type Manifest = Pick<ArtifactBundle, "refs" | "cssRefs" | "skipped"> & {
  html: string;
  assets: Record<string, { mediaType: string }>;
};

const EXTENSION_TYPES: Record<string, string> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".vtt": "text/vtt",
};

const RASTER = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

// ---------------------------------------------------------------------------------------------
// Scanning

/** A span of an HTML or CSS string holding one reference, so it can be read or replaced in place. */
export type RefSpan = { start: number; end: number; value: string; kind: "url" | "srcset" | "css" };

const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "iframe", "noembed", "noframes"]);
const URL_ATTRIBUTES = new Set(["src", "poster", "data"]);

/**
 * The asset references in an HTML string: `src`, `poster`, `srcset`, `href` on a `<link>` that is a
 * stylesheet or icon, `href`/`xlink:href` on SVG `<image>`, and `url()`/`@import` in `<style>` and
 * `style=""`. A cheap scanner rather than a parser (no new dependency): what it misses is not inlined
 * and is blocked by the CSP, so a miss is a broken image and never a leak.
 */
export function scanHtml(html: string): RefSpan[] {
  const spans: RefSpan[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) break;
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      at = close === -1 ? html.length : close + 3;
      continue;
    }
    const name = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(open, open + 64));
    if (!name) { at = open + 1; continue; }
    const tag = name[1]!.toLowerCase();
    const attributes: { name: string; start: number; end: number; value: string }[] = [];
    let cursor = open + name[0].length;
    let closed = false;
    while (cursor < html.length) {
      while (cursor < html.length && /[\s/]/.test(html[cursor]!)) cursor++;
      if (html[cursor] === ">") { cursor++; closed = true; break; }
      const attr = /^[^\s/>=]+/.exec(html.slice(cursor, cursor + 256));
      if (!attr) { cursor++; continue; }
      const attrName = attr[0].toLowerCase();
      cursor += attr[0].length;
      let probe = cursor;
      while (probe < html.length && /\s/.test(html[probe]!)) probe++;
      if (html[probe] !== "=") { attributes.push({ name: attrName, start: cursor, end: cursor, value: "" }); continue; }
      probe++;
      while (probe < html.length && /\s/.test(html[probe]!)) probe++;
      const quote = html[probe];
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, probe + 1);
        const stop = end === -1 ? html.length : end;
        attributes.push({ name: attrName, start: probe + 1, end: stop, value: html.slice(probe + 1, stop) });
        cursor = stop + 1;
      } else {
        const unquoted = /^[^\s>]*/.exec(html.slice(probe))![0];
        attributes.push({ name: attrName, start: probe, end: probe + unquoted.length, value: unquoted });
        cursor = probe + unquoted.length;
      }
    }
    const get = (key: string) => attributes.find(attribute => attribute.name === key);
    for (const attribute of attributes) {
      if (attribute.end <= attribute.start) continue;
      if (URL_ATTRIBUTES.has(attribute.name) && !(attribute.name === "data" && tag !== "object")) {
        spans.push({ start: attribute.start, end: attribute.end, value: decodeEntities(attribute.value), kind: "url" });
      } else if (attribute.name === "srcset" || attribute.name === "imagesrcset") {
        spans.push({ start: attribute.start, end: attribute.end, value: decodeEntities(attribute.value), kind: "srcset" });
      } else if (attribute.name === "href" || attribute.name === "xlink:href") {
        const rel = (get("rel")?.value ?? "").toLowerCase();
        const bundled = tag === "link" ? /\b(stylesheet|icon|preload|modulepreload)\b/.test(rel) : tag === "image" || tag === "feimage";
        if (bundled) spans.push({ start: attribute.start, end: attribute.end, value: decodeEntities(attribute.value), kind: "url" });
      } else if (attribute.name === "style") {
        for (const span of scanCss(attribute.value)) spans.push({ ...span, start: attribute.start + span.start, end: attribute.start + span.end });
      }
    }
    at = closed ? cursor : html.length;
    if (closed && RAW_TEXT.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, at);
      const stop = end === -1 ? html.length : end;
      if (tag === "style") for (const span of scanCss(html.slice(at, stop))) spans.push({ ...span, start: at + span.start, end: at + span.end });
      at = stop;
    }
  }
  return spans;
}

/** `url(...)` and `@import "..."` references in CSS, as spans of the bare reference. */
export function scanCss(css: string): RefSpan[] {
  const spans: RefSpan[] = [];
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
  for (let match = pattern.exec(css); match; match = pattern.exec(css)) {
    const group = [1, 2, 3, 4, 5].find(index => match![index] !== undefined);
    if (group === undefined) continue;
    const value = match[group]!;
    const offset = match.index + match[0].indexOf(value, group === 3 ? 4 : 0);
    spans.push({ start: offset, end: offset + value.length, value, kind: "css" });
  }
  return spans;
}

/** The individual URLs in a `srcset` value, with their offsets inside it. */
function srcsetParts(value: string): { start: number; end: number; url: string }[] {
  const parts: { start: number; end: number; url: string }[] = [];
  const pattern = /\s*([^\s,]+)(?:\s+[^,]*)?(?:,|$)/g;
  for (let match = pattern.exec(value); match && match[0] !== ""; match = pattern.exec(value)) {
    const start = match.index + match[0].indexOf(match[1]!);
    parts.push({ start, end: start + match[1]!.length, url: match[1]! });
  }
  return parts;
}

function decodeEntities(value: string): string {
  return value.replace(/&(amp|quot|apos|lt|gt|#39|#34);/g, (_, name: string) =>
    ({ amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'", "#34": '"' })[name] ?? _);
}

/** Whether a reference names a file to bundle, rather than a `data:`/remote URL or a fragment. */
export function localRef(ref: string): string | undefined {
  const trimmed = ref.trim();
  if (trimmed === "" || trimmed.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) return undefined;
  if (trimmed.startsWith("/")) return undefined;
  const path = trimmed.replace(/[?#].*$/, "");
  try { return decodeURIComponent(path); } catch { return path; }
}

function skippedRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (trimmed === "" || trimmed.startsWith("#") || /^(data|blob|about|javascript):/i.test(trimmed)) return false;
  return localRef(trimmed) === undefined;
}

// ---------------------------------------------------------------------------------------------
// Reading

async function readLimited(path: string, label: string, max: number): Promise<Buffer> {
  const handle = await open(path, "r").catch(() => { throw new ArtifactRefused(`${label}: cannot be read`); });
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new ArtifactRefused(`${label}: not a file`);
    if (stat.size > max) throw new ArtifactRefused(`${label}: larger than the ${Math.round(max / 1024 / 1024)} MB limit`);
    const bytes = await handle.readFile();
    if (bytes.length > max) throw new ArtifactRefused(`${label}: larger than the ${Math.round(max / 1024 / 1024)} MB limit`);
    return bytes;
  } finally {
    await handle.close();
  }
}

/**
 * Read an HTML file in the Scope and every asset it references, or refuse the whole call.
 *
 * Each path goes through the Shown Image checks: resolved against the Scope (assets against the HTML's
 * directory, or a stylesheet's) and then through `realpath`, strictly inside the Scope. Stylesheets
 * are followed one level: their `url()`s are bundled, but a stylesheet they import is not read for
 * more. Every missing or outside-Scope reference is listed in one refusal, so the agent can fix them
 * all at once.
 */
export async function readArtifactBundle(scope: string, path: string): Promise<ArtifactBundle> {
  const root = await scopeRoot(scope, ArtifactRefused);
  const htmlPath = await resolveInScope(root, scope, path, root, ArtifactRefused, "Artifacts");
  if (!/\.html?$/i.test(htmlPath)) throw new ArtifactRefused(`${path}: not an .html file`);
  const html = await readLimited(htmlPath, path, MAX_ARTIFACT_HTML_BYTES);
  const source = html.toString("utf8");

  const assets = new Map<string, ArtifactAsset>();
  const byPath = new Map<string, string>();
  const refs: Record<string, string> = {};
  const cssRefs: Record<string, Record<string, string>> = {};
  const skipped = new Set<string>();
  const problems: string[] = [];
  let total = html.length;

  const load = async (ref: string, base: string, followCss: boolean): Promise<string | undefined> => {
    const local = localRef(ref);
    if (local === undefined) { if (skippedRef(ref)) skipped.add(ref); return undefined; }
    let actual: string;
    try { actual = await resolveInScope(root, scope, local, base, ArtifactRefused, "Assets"); }
    catch (error) { if (error instanceof ArtifactRefused) { problems.push(error.message); return undefined; } throw error; }
    const known = byPath.get(actual);
    if (known) return known;
    if (assets.size >= MAX_ARTIFACT_ASSETS) { problems.push(`more than ${MAX_ARTIFACT_ASSETS} assets`); return undefined; }
    let bytes: Buffer;
    try { bytes = await readLimited(actual, ref, MAX_ARTIFACT_BUNDLE_BYTES); }
    catch (error) { if (error instanceof ArtifactRefused) { problems.push(error.message); return undefined; } throw error; }
    total += bytes.length;
    if (total > MAX_ARTIFACT_BUNDLE_BYTES) throw new ArtifactRefused(`${path}: the HTML and its assets are larger than the 25 MB limit`);
    const extension = extname(actual).toLowerCase();
    const sniffed = RASTER.has(extension) ? sniffImage(bytes) : undefined;
    if (RASTER.has(extension) && !sniffed) { problems.push(`${ref}: not a PNG, JPEG, GIF or WebP image`); return undefined; }
    const mediaType = sniffed ?? EXTENSION_TYPES[extension] ?? "application/octet-stream";
    const key = `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}${/^\.[a-z0-9]{1,8}$/.test(extension) ? extension : ""}`;
    byPath.set(actual, key);
    assets.set(key, { key, mediaType, bytes });
    if (followCss && mediaType === "text/css") {
      const map: Record<string, string> = {};
      for (const span of scanCss(bytes.toString("utf8"))) {
        const stored = await load(span.value, dirname(actual), false);
        if (stored) map[span.value] = stored;
      }
      if (Object.keys(map).length > 0) cssRefs[key] = map;
    }
    return key;
  };

  const base = dirname(htmlPath);
  for (const span of scanHtml(source)) {
    const urls = span.kind === "srcset" ? srcsetParts(span.value).map(part => part.url) : [span.value];
    for (const url of urls) {
      if (refs[url] !== undefined) continue;
      const stored = await load(url, base, true);
      if (stored) refs[url] = stored;
    }
  }
  if (problems.length > 0) {
    throw new ArtifactRefused(`${path}: these references cannot be bundled:\n- ${[...new Set(problems)].join("\n- ")}\nReferenced files must be inside your Scope.`);
  }
  return { html, assets: [...assets.values()], refs, cssRefs, skipped: [...skipped] };
}

// ---------------------------------------------------------------------------------------------
// Storing

export function revisionDir(artifactsDir: string, artifactId: string, revision: number): string {
  if (!ARTIFACT_ID.test(artifactId) || !Number.isSafeInteger(revision) || revision < 1) throw new ArtifactNotFound("No such Artifact Revision");
  return join(artifactsDir, artifactId, `r${revision}`);
}

/** Store one revision, all or none: written to a temporary directory, then renamed into place. */
export function writeArtifactRevision(artifactsDir: string, artifactId: string, revision: number, bundle: ArtifactBundle): { html: string; assets: string[] } {
  const target = revisionDir(artifactsDir, artifactId, revision);
  if (existsSync(target)) throw new ArtifactRefused(`Revision ${revision} of this Artifact already exists`);
  const temporary = join(artifactsDir, artifactId, `.r${revision}-${randomUUID()}`);
  try {
    mkdirSync(join(temporary, "assets"), { recursive: true });
    writeFileSync(join(temporary, "index.html"), bundle.html, { flag: "wx" });
    for (const asset of bundle.assets) writeFileSync(join(temporary, "assets", asset.key), asset.bytes, { flag: "wx" });
    const manifest: Manifest = {
      html: "index.html",
      assets: Object.fromEntries(bundle.assets.map(asset => [asset.key, { mediaType: asset.mediaType }])),
      refs: bundle.refs, cssRefs: bundle.cssRefs, skipped: bundle.skipped,
    };
    writeFileSync(join(temporary, "manifest.json"), `${JSON.stringify(manifest)}\n`, { flag: "wx" });
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return { html: "index.html", assets: bundle.assets.map(asset => asset.key) };
}

// ---------------------------------------------------------------------------------------------
// Rendering

const CSP = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'";

export const ARTIFACT_CSP = CSP;

function dataUri(mediaType: string, bytes: Buffer): string {
  return `data:${mediaType};base64,${bytes.toString("base64")}`;
}

function replaceSpans(source: string, spans: { start: number; end: number; text: string }[]): string {
  let out = "";
  let at = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start < at) continue;
    out += source.slice(at, span.start) + span.text;
    at = span.end;
  }
  return out + source.slice(at);
}

const FLOW_KIT_META = /<meta\b[^>]*\bname\s*=\s*["']?flow-kit\b/i;

/**
 * One revision as a single self-contained document (ADR 0051): the CSP `<meta>` first of all, then
 * the bridge, then the agent's HTML with every stored reference replaced by a `data:` URI. A leading
 * doctype in the agent's HTML is dropped, since a doctype after content would put the document in
 * quirks mode, and `<meta http-equiv="refresh">` is disarmed. The Artifact Kit follows the bridge when
 * the agent's HTML asks for it with `<meta name="flow-kit">`.
 */
export function renderArtifactDocument(dir: string, nonce: string, kit?: string): string {
  let manifest: Manifest;
  let html: string;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
    html = readFileSync(join(dir, "index.html"), "utf8");
  } catch {
    throw new ArtifactNotFound("No such Artifact Revision");
  }
  const cache = new Map<string, string>();
  const uriOf = (key: string): string | undefined => {
    const cached = cache.get(key);
    if (cached) return cached;
    const asset = manifest.assets[key];
    if (!asset || !/^[0-9a-f]{32}(\.[a-z0-9]{1,8})?$/.test(key)) return undefined;
    let bytes: Buffer;
    try { bytes = readFileSync(join(dir, "assets", key)); } catch { return undefined; }
    if (asset.mediaType === "text/css") {
      const map = manifest.cssRefs[key] ?? {};
      const css = bytes.toString("utf8");
      const rewritten = replaceSpans(css, scanCss(css).flatMap(span => {
        const stored = map[span.value];
        const uri = stored && stored !== key ? uriOf(stored) : undefined;
        return uri ? [{ start: span.start, end: span.end, text: uri }] : [];
      }));
      bytes = Buffer.from(rewritten, "utf8");
    }
    const uri = dataUri(asset.mediaType, bytes);
    cache.set(key, uri);
    return uri;
  };

  const replacements: { start: number; end: number; text: string }[] = [];
  for (const span of scanHtml(html)) {
    if (span.kind === "srcset") {
      const parts = srcsetParts(span.value);
      let changed = false;
      const rewritten = replaceSpans(span.value, parts.flatMap(part => {
        const stored = manifest.refs[part.url];
        const uri = stored ? uriOf(stored) : undefined;
        if (uri) changed = true;
        return uri ? [{ start: part.start, end: part.end, text: uri }] : [];
      }));
      if (changed) replacements.push({ start: span.start, end: span.end, text: escapeAttribute(rewritten) });
      continue;
    }
    const stored = manifest.refs[span.value];
    const uri = stored ? uriOf(stored) : undefined;
    if (uri) replacements.push({ start: span.start, end: span.end, text: span.kind === "css" ? uri : escapeAttribute(uri) });
  }
  let body = replaceSpans(html, replacements);
  body = body.replace(/^﻿?\s*<!doctype[^>]*>/i, "");
  body = body.replace(/(<meta\b[^>]*\bhttp-equiv\s*=\s*["']?)refresh\b/gi, "$1x-refresh-disabled");

  const kitScript = kit && FLOW_KIT_META.test(html) ? `<script>${kit.replace(/<\/script/gi, "<\\/script")}</script>` : "";
  return `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8"><script>${artifactBridgeScript(nonce)}</script>${kitScript}\n${body}`;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------------------------
// Comments

/**
 * The comments of one Artifact, in `comments.json` beside its revisions.
 *
 * Every change is a synchronous read, change and atomic write (a temporary file, then a rename), so
 * two writers — the human through the API and the agent through `artifact_reply` — can never
 * interleave inside one change: Node runs each to completion before the next starts.
 */
export class ArtifactComments {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private get path(): string {
    return join(this.dir, "comments.json");
  }

  read(): ArtifactThread[] {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { threads?: ArtifactThread[] };
      return Array.isArray(parsed.threads) ? parsed.threads : [];
    } catch {
      return [];
    }
  }

  change(update: (threads: ArtifactThread[]) => ArtifactThread[]): ArtifactThread[] {
    const next = update(this.read());
    mkdirSync(this.dir, { recursive: true });
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify({ threads: next })}\n`);
      renameSync(temporary, this.path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    return next;
  }
}

function body(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") throw new ArtifactRefused("A comment needs some text");
  if (trimmed.length > MAX_ARTIFACT_COMMENT_BODY) throw new ArtifactRefused(`A comment is at most ${MAX_ARTIFACT_COMMENT_BODY} characters`);
  return trimmed;
}

// ---------------------------------------------------------------------------------------------
// The service

export type ArtifactRevisionInfo = { revision: number; title: string; callId: string; at: string; files: { html: string; assets: string[] } };
export type ArtifactInfo = { artifactId: string; title: string; revisions: ArtifactRevisionInfo[] };

export type ArtifactServiceOptions = {
  /** Undefined when this Session Host keeps no state, which means it has no Artifacts. */
  dir: (sessionId: string) => string | undefined;
  /** The transcript. Throws for an unknown Agent Session. */
  events: (sessionId: string) => LoggedEvent[];
};

/**
 * An Agent Session's Artifacts, as the Session Host and its HTTP routes see them.
 *
 * Which Artifacts and revisions exist is read from the Presentation Transcript's `shown_artifact`
 * events — the one record of what the human was shown — so a Fork's prefix and a Rewind see the
 * right set without a second index. The comments are the only mutable part, and every change to
 * them is announced to `subscribe`rs, never written to the transcript.
 */
export class ArtifactService {
  private readonly listeners = new Map<string, Set<(change: ArtifactCommentsChanged) => void>>();

  private readonly options: ArtifactServiceOptions;

  constructor(options: ArtifactServiceOptions) {
    this.options = options;
  }

  artifacts(sessionId: string): ArtifactInfo[] {
    const found = new Map<string, ArtifactInfo>();
    for (const { event, at } of this.options.events(sessionId)) {
      if (event.type !== "shown_artifact") continue;
      const info = found.get(event.artifactId) ?? { artifactId: event.artifactId, title: event.title, revisions: [] };
      info.title = event.title;
      info.revisions.push({ revision: event.revision, title: event.title, callId: event.callId, at, files: event.files });
      found.set(event.artifactId, info);
    }
    return [...found.values()];
  }

  artifact(sessionId: string, artifactId: string): ArtifactInfo {
    const info = ARTIFACT_ID.test(artifactId) ? this.artifacts(sessionId).find(item => item.artifactId === artifactId) : undefined;
    if (!info) throw new ArtifactNotFound(`No Artifact ${artifactId} in this Agent Session`);
    return info;
  }

  list(sessionId: string): ArtifactSummary[] {
    return this.artifacts(sessionId).map(info => {
      const threads = this.comments(sessionId, info.artifactId).read();
      return {
        artifactId: info.artifactId, title: info.title,
        revisions: info.revisions.map(revision => revision.revision),
        threads: threads.length, openThreads: threads.filter(thread => !thread.resolved).length,
      };
    });
  }

  private root(sessionId: string): string {
    const dir = this.options.dir(sessionId);
    if (!dir) throw new ArtifactRefused("Artifacts need a persistent Session Host");
    return dir;
  }

  /**
   * Store a new revision of `artifactId`, or of a new Artifact when it is absent, and return the
   * event to append. Numbering is read and the files written with no await between them, so two
   * calls cannot take the same number.
   */
  addRevision(sessionId: string, bundle: ArtifactBundle, title: string, callId: string, artifactId?: string): Extract<AgentEvent, { type: "shown_artifact" }> {
    const root = this.root(sessionId);
    let id: string;
    let revision: number;
    if (artifactId === undefined) {
      id = randomUUID();
      revision = 1;
    } else {
      const info = this.artifacts(sessionId).find(item => item.artifactId === artifactId);
      if (!info) throw new ArtifactRefused(`No Artifact ${artifactId} in this Agent Session. Omit artifact to start a new one, or use an artifactId that show_artifact returned here`);
      id = artifactId;
      revision = Math.max(...info.revisions.map(item => item.revision)) + 1;
    }
    const files = writeArtifactRevision(root, id, revision, bundle);
    return { type: "shown_artifact", callId, artifactId: id, revision, title, files };
  }

  /** One revision as a self-contained document, with the nonce its bridge answers to. */
  document(sessionId: string, artifactId: string, revision: number, kit?: string): { html: string; nonce: string; revision: number; title: string } {
    const info = this.artifact(sessionId, artifactId);
    const found = info.revisions.find(item => item.revision === revision);
    if (!found) throw new ArtifactNotFound(`No revision ${revision} of Artifact ${artifactId}`);
    const nonce = randomBytes(16).toString("base64url");
    const html = renderArtifactDocument(revisionDir(this.root(sessionId), artifactId, revision), nonce, kit);
    return { html, nonce, revision, title: found.title };
  }

  private comments(sessionId: string, artifactId: string): ArtifactComments {
    const root = this.options.dir(sessionId);
    return new ArtifactComments(root ? join(root, artifactId) : join("/nonexistent-flow-artifacts", artifactId));
  }

  threads(sessionId: string, artifactId: string): ArtifactThread[] {
    this.artifact(sessionId, artifactId);
    return this.comments(sessionId, artifactId).read();
  }

  private change(sessionId: string, artifactId: string, update: (threads: ArtifactThread[], latest: number) => ArtifactThread[]): ArtifactThread[] {
    const info = this.artifact(sessionId, artifactId);
    this.root(sessionId);
    const latest = Math.max(...info.revisions.map(item => item.revision));
    const threads = this.comments(sessionId, artifactId).change(current => update(current, latest));
    for (const listener of this.listeners.get(sessionId) ?? []) {
      try { listener({ type: "artifact_comments_changed", artifactId, threads }); } catch { /* a closed stream */ }
    }
    return threads;
  }

  private revisionOf(info: ArtifactInfo, revision: number | undefined): number {
    const latest = Math.max(...info.revisions.map(item => item.revision));
    if (revision === undefined) return latest;
    if (!info.revisions.some(item => item.revision === revision)) throw new ArtifactRefused(`No revision ${revision} of this Artifact`);
    return revision;
  }

  startThread(sessionId: string, artifactId: string, input: { body: string; anchor?: ArtifactAnchor; revision?: number; author: ArtifactCommentAuthor }): ArtifactThread {
    const revision = this.revisionOf(this.artifact(sessionId, artifactId), input.revision);
    const text = body(input.body);
    const thread: ArtifactThread = {
      id: randomUUID(), revision, resolved: false,
      ...(input.anchor ? { anchor: input.anchor } : {}),
      comments: [{ id: randomUUID(), author: input.author, body: text, createdAt: new Date().toISOString(), revision }],
    };
    this.change(sessionId, artifactId, threads => {
      if (threads.length >= MAX_ARTIFACT_THREADS) throw new ArtifactRefused(`An Artifact has at most ${MAX_ARTIFACT_THREADS} comment threads`);
      return [...threads, thread];
    });
    return thread;
  }

  /** Reply to a thread, set whether it is resolved, or both. */
  reply(sessionId: string, artifactId: string, threadId: string, input: { body?: string; resolved?: boolean; revision?: number; author: ArtifactCommentAuthor }): ArtifactThread {
    const info = this.artifact(sessionId, artifactId);
    if (input.body === undefined && input.resolved === undefined) throw new ArtifactRefused("Give a reply, a resolved state, or both");
    const revision = this.revisionOf(info, input.revision);
    const text = input.body === undefined ? undefined : body(input.body);
    let updated: ArtifactThread | undefined;
    this.change(sessionId, artifactId, threads => {
      if (!threads.some(thread => thread.id === threadId)) throw new ArtifactNotFound(`No comment thread ${threadId} on this Artifact`);
      return threads.map(thread => {
      if (thread.id !== threadId) return thread;
      if (text !== undefined && thread.comments.length >= MAX_ARTIFACT_COMMENTS_PER_THREAD) throw new ArtifactRefused(`A thread has at most ${MAX_ARTIFACT_COMMENTS_PER_THREAD} comments`);
      updated = {
        ...thread,
        ...(input.resolved === undefined ? {} : { resolved: input.resolved }),
        comments: text === undefined ? thread.comments
          : [...thread.comments, { id: randomUUID(), author: input.author, body: text, createdAt: new Date().toISOString(), revision }],
      };
      return updated;
      });
    });
    if (!updated) throw new ArtifactNotFound(`No comment thread ${threadId} on this Artifact`);
    return updated;
  }

  /**
   * Delete one of `author`'s own comments. A thread left with no comments goes with it; one with
   * replies keeps them.
   */
  deleteComment(sessionId: string, artifactId: string, threadId: string, commentId: string, author: ArtifactCommentAuthor): void {
    let found = false;
    this.change(sessionId, artifactId, threads => threads.flatMap(thread => {
      if (thread.id !== threadId) return [thread];
      const comment = thread.comments.find(item => item.id === commentId);
      if (!comment) return [thread];
      if (comment.author !== author) throw new ArtifactRefused("Only your own comments can be deleted");
      found = true;
      const comments = thread.comments.filter(item => item.id !== commentId);
      return comments.length === 0 ? [] : [{ ...thread, comments }];
    }));
    if (!found) throw new ArtifactNotFound(`No comment ${commentId} in thread ${threadId}`);
  }

  subscribe(sessionId: string, listener: (change: ArtifactCommentsChanged) => void): () => void {
    const set = this.listeners.get(sessionId) ?? new Set();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(sessionId);
    };
  }

  /** Close the streams of an Agent Session that was Reaped. */
  forget(sessionId: string): void {
    this.listeners.delete(sessionId);
  }
}

/** Copy the named revisions and the comments of an Artifact into a Fork's directory. */
export function copyArtifactRevision(fromDir: string, toDir: string, artifactId: string, revision: number): void {
  const from = revisionDir(fromDir, artifactId, revision);
  const to = revisionDir(toDir, artifactId, revision);
  if (!existsSync(from) || existsSync(to)) return;
  copyDirectory(from, to);
  const comments = join(fromDir, artifactId, "comments.json");
  if (existsSync(comments)) writeFileSync(join(toDir, artifactId, "comments.json"), readFileSync(comments));
}

function copyDirectory(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) copyDirectory(join(from, entry.name), join(to, entry.name));
    else if (entry.isFile()) writeFileSync(join(to, entry.name), readFileSync(join(from, entry.name)));
  }
}

