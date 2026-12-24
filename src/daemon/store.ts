import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { ATTACHMENT_MEDIA_TYPES, type AttachmentMediaType } from "../protocol/attachments.ts";
import type { AgentPermissionMode, Capabilities, EffortLevel, LoggedEvent, Spend } from "../protocol/events.ts";
import type { Branch } from "../protocol/git.ts";
import type { SessionAttention, SessionLifecycle, SessionStatus } from "../protocol/commands.ts";
import type { SettleAfterMerge } from "./stack.ts";

/**
 * On-disk home of Presentation Transcripts.
 *
 * Layout is one directory per Agent Session:
 *   <root>/sessions/<id>/meta.json        durable facts about the session
 *   <root>/sessions/<id>/transcript.jsonl one LoggedEvent per line, append-only
 *   <root>/sessions/<id>/index.json       what loading needs from the transcript, derived from it (ADR 0057)
 *   <root>/sessions/<id>/attachments/<id> one Attachment's bytes, named by the id the transcript uses
 *
 * Appends are synchronous. A Presentation Transcript's whole value is that its order is the order
 * things happened, and buffering writes to gain throughput on a single local daemon would trade
 * that away for nothing.
 */

/**
 * Where an Agent Session's title came from, and so what may overwrite it — see
 * `SessionRecord.titleSource` in ./host.ts, which is where the rule lives.
 *
 * Not on the wire. A client is handed `SessionSummary.title` and has no decision to make about its
 * provenance; publishing this would be a field nothing reads, able to go stale unnoticed.
 */
export type TitleSource = "scope" | "first-line" | "summary";

export type SessionMeta = {
  mcpConnectionIds?: string[];
  id: string;
  scope: string;
  backend: string;
  title: string;
  /**
   * Where the title came from — see `SessionRecord.titleSource`.
   *
   * Optional, and absent in every meta.json written before Agent Sessions were named by a model.
   * `SessionHost.load` infers it from the title for those, so nothing has to be migrated.
   */
  titleSource?: TitleSource;
  outputPreview?: string;
  createdAt: string;
  updatedAt: string;
  /** Opaque token letting a Backend Adapter continue this Conversation Context. */
  resumeToken?: string;
  /**
   * The conversation this Agent Session was imported from (ADR 0047). Absent for one made here.
   *
   * Kept apart from `resumeToken`, which it starts out equal to for a `continue` import: the token
   * moves whenever the backend forks the conversation, and this has to keep naming the original so
   * the import picker can say it was already brought in.
   */
  imported?: { conversationId: string };
  /** A Rewind not yet followed by a turn: the next Backend Session ends its context before this user message. */
  rewindTo?: string;
  modelId?: string;
  effort?: EffortLevel;
  permissionMode?: AgentPermissionMode;
  /** Creation-time configured Effort still needs exact capability validation before first work. */
  initialEffortUnconfirmed?: boolean;
  /**
   * Lifecycle as of the last write; on load, `live` becomes Dormant (ADR 0003).
   *
   * Optional because `readMeta` is a bare `JSON.parse` cast and a file written before the
   * lifecycle/activity split has only `status`. `SessionHost.load` reads that as the fallback and
   * rewrites the meta in this shape, so the migration completes on one boot.
   */
  lifecycle?: SessionLifecycle;
  /**
   * The pre-split field, still written as a mirror of `lifecycle` and never read when `lifecycle`
   * is present.
   *
   * Kept so rolling the daemon back does not read every Settled Agent Session as Dormant, which
   * would leave them un-reapable and on disk for good. Removable once no shipped daemon reads it.
   *
   * @deprecated Read `lifecycle`.
   */
  status?: SessionStatus;
  /** When this Agent Session last became its owner's turn. See `SessionSummary.restingAt`. */
  restingAt?: string;
  /** When this Agent Session was Settled, and so what ADR 0006's retention window runs from. */
  settledAt?: string;
  settleAfterMerge?: SettleAfterMerge;
  /**
   * The newest qualifying inbox event. Optional is the migration: records written before attention
   * existed start read rather than flooding the inbox after an upgrade.
   */
  latestAttention?: Omit<SessionAttention, "group"> & { key: string };
  /** Newest qualifying outcome, retained independently of later input requests. */
  latestOutcome?: Omit<SessionAttention, "group"> & { key: string };
  /** Recent qualifying keys retained across restart for bounded replay deduplication. */
  seenAttentionKeys?: string[];
  /** Highest attention version a client actually observed. Machine-wide, not per front-end. */
  readAttentionVersion?: number;
  /**
   * The worktree this Agent Session's Scope *is*, when the Session Host made it. Absent for a Scope
   * its owner named, which is every session before worktrees existed and most sessions after.
   *
   * Recorded rather than worked out from the Scope's path. Deriving it — "does this Scope sit
   * beneath `<root>/worktrees`" — would be shorter, and is how `Project.group` is derived, but the
   * two questions are not alike: a wrong group shows a wrong heading, while a wrong answer here
   * runs `git worktree remove` on a directory nobody asked us to own. The state root is an
   * environment variable and can differ between the daemon that created a worktree and the one that
   * reaps it, and a Scope beneath it can be typed by hand, since `/api/directories` completes paths
   * anywhere on the machine. So the prefix is both losable and forgeable, while a fact written once
   * by the code that ran `git worktree add` is neither.
   *
   * `repo` cannot be recovered from the path at all — the segment there is the repository's
   * *basename* — and `branch` is flattened on its way into the path, so both are written down.
   */
  worktree?: { path: string; repo: string; branch: string };
  readOnly?: true;
  scheduledOccurrenceId?: string;
  parentId?: string;
};

/** Increase when a field of `TranscriptFacts`, or the way it is derived, changes. */
const INDEX_VERSION = 1;

/** What `SessionHost.load` derives from a transcript with nothing left open (ADR 0057). */
export type TranscriptFacts = {
  lastSeq: number;
  lastEvent: string | undefined;
  backendEpoch: number;
  outputPreview: string | undefined;
  branch: Branch | undefined;
  capabilities: Capabilities | undefined;
  spend: Spend | undefined;
  /** The last Spend of each Workflow Execution, by its id. */
  workflowSpend: Record<string, Spend>;
};

export function defaultStateRoot(): string {
  return process.env["FLOW_STATE_DIR"] ?? join(homedir(), ".flow");
}

/** Splits a line that an earlier host made by appending to a torn one. */
const EVENT_START = /(?=\{"seq":\d+,"sessionId":"[^"]*","at":")/;

function parseEvent(text: string): LoggedEvent | undefined {
  try {
    return JSON.parse(text) as LoggedEvent;
  } catch {
    return undefined;
  }
}

function endsMidLine(fd: number): boolean {
  const { size } = fstatSync(fd);
  const last = Buffer.alloc(1);
  return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last.toString() !== "\n";
}

export class TranscriptStore {
  readonly root: string;
  onSessionDeleted?: (sessionId: string) => void;
  /** Transcripts with a damaged line or a failed append, which are never indexed (ADR 0057). */
  private readonly torn = new Set<string>();

  constructor(root: string = defaultStateRoot()) {
    this.root = root;
  }

  sessionDir(sessionId: string): string {
    return join(this.root, "sessions", sessionId);
  }

  /**
   * Where host-created worktrees live: `<root>/worktrees/<repo>/<branch>`.
   *
   * Beneath the state root so the Session Host plainly owns them — a directory it made and may
   * later remove must not sit among the ones its owner is curating, and a worktree beside its
   * repository would be offered as a Candidate, which is the self-growing noise ADR 0011 exists to
   * prevent. A sibling of `sessions/` rather than a child of one, which is also why
   * `deleteSession` can never remove a worktree as a side effect.
   *
   * Nested by repository so the leading segments read as `repo/branch` to a client showing a
   * Scope's last two, and so two repositories that both have a `main` do not fight over one
   * directory.
   */
  worktreesRoot(): string {
    return join(this.root, "worktrees");
  }

  /** A directory a Backend Adapter may use for its own session state, beside our transcript. */
  backendDir(sessionId: string): string {
    const dir = join(this.sessionDir(sessionId), "backend");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Where an Agent Session's Attachments live, beside its transcript rather than in a store of their
   * own. That siting is what makes them last exactly as long as the record that refers to them:
   * `deleteSession` already removes the whole directory, so a Reap (ADR 0006) takes them with it and
   * no attachment can outlive the transcript that is the only thing naming it.
   */
  attachmentsDir(sessionId: string): string {
    return join(this.sessionDir(sessionId), "attachments");
  }

  /**
   * Where an Agent Session's Artifacts live: `artifacts/<artifactId>/r<n>/` for each revision and
   * `comments.json` beside them. Beside the transcript for the reason Attachments are (ADR 0051).
   */
  artifactsDir(sessionId: string): string {
    return join(this.sessionDir(sessionId), "artifacts");
  }

  /**
   * Write one Attachment and return the id that names it.
   *
   * Stored decoded, so the HTTP route can hand the bytes to an `<img>` without re-reading them
   * through a decoder — the base64 an SDK wants is rebuilt at dispatch instead, which happens once
   * per turn where a render happens on every scroll.
   */
  writeAttachment(sessionId: string, mediaType: AttachmentMediaType, base64: string): string {
    const id = `${randomUUID()}.${ATTACHMENT_MEDIA_TYPES[mediaType]}`;
    const dir = this.attachmentsDir(sessionId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id), Buffer.from(base64, "base64"));
    return id;
  }

  /** One Attachment's bytes, or `undefined` if nothing is stored under that id. */
  readAttachment(sessionId: string, attachmentId: string): Buffer | undefined {
    try {
      return readFileSync(join(this.attachmentsDir(sessionId), attachmentId));
    } catch {
      return undefined;
    }
  }

  writeMeta(meta: SessionMeta): void {
    mkdirSync(this.sessionDir(meta.id), { recursive: true });
    writeFileSync(join(this.sessionDir(meta.id), "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  }

  append(entry: LoggedEvent): void {
    mkdirSync(this.sessionDir(entry.sessionId), { recursive: true });
    try {
      const fd = openSync(join(this.sessionDir(entry.sessionId), "transcript.jsonl"), "a+");
      try {
        appendFileSync(fd, `${endsMidLine(fd) ? "\n" : ""}${JSON.stringify(entry)}\n`);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      this.torn.add(entry.sessionId);
      throw error;
    }
  }

  readEntries(sessionId: string): LoggedEvent[] {
    const path = join(this.sessionDir(sessionId), "transcript.jsonl");
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      return [];
    }
    if (raw && !raw.endsWith("\n")) this.torn.add(sessionId);
    const entries: LoggedEvent[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      const whole = parseEvent(line);
      if (!whole) this.torn.add(sessionId);
      for (const entry of whole ? [whole] : line.split(EVENT_START).flatMap((part) => parseEvent(part) ?? [])) {
        entry.seq = entries.length + 1;
        entries.push(entry);
      }
    }
    return entries;
  }

  /** The facts written for exactly this transcript file, or `undefined` when it has to be read. */
  readIndex(sessionId: string): TranscriptFacts | undefined {
    try {
      const index = JSON.parse(readFileSync(join(this.sessionDir(sessionId), "index.json"), "utf8"));
      const { size, mtimeMs } = this.transcriptStat(sessionId);
      return index.version === INDEX_VERSION && index.size === size && index.mtimeMs === mtimeMs ? index.facts : undefined;
    } catch {
      return undefined;
    }
  }

  /** Answers whether the transcript can now be read back from disk as it is in memory. */
  writeIndex(sessionId: string, facts: TranscriptFacts): boolean {
    if (this.torn.has(sessionId)) return false;
    try {
      const { size, mtimeMs } = this.transcriptStat(sessionId);
      writeFileSync(join(this.sessionDir(sessionId), "index.json"), `${JSON.stringify({ version: INDEX_VERSION, size, mtimeMs, facts })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private transcriptStat(sessionId: string): { size: number; mtimeMs: number } {
    return statSync(join(this.sessionDir(sessionId), "transcript.jsonl"));
  }

  readMeta(sessionId: string): SessionMeta | undefined {
    try {
      return JSON.parse(readFileSync(join(this.sessionDir(sessionId), "meta.json"), "utf8")) as SessionMeta;
    } catch {
      return undefined;
    }
  }

  /**
   * Remove an Agent Session from disk entirely: transcript, meta, and the backend's state dir.
   *
   * This is the one operation that destroys a Presentation Transcript. ADR 0001 makes a transcript
   * append-only so that what a human saw is never quietly altered; removing one wholesale is a
   * different act, and a deliberate one (ADR 0006).
   */
  deleteSession(sessionId: string): void {
    rmSync(this.sessionDir(sessionId), { recursive: true, force: true });
    this.onSessionDeleted?.(sessionId);
  }

  async listSessionIds(): Promise<string[]> {
    try {
      const entries = await readdir(join(this.root, "sessions"), { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      return [];
    }
  }
}
