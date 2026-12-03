import type { IncomingMessage, ServerResponse } from "node:http";

import { ARTIFACT_ID, ARTIFACT_THREAD_ID, parseArtifactAnchor, type ArtifactCommentsChanged } from "../protocol/artifacts.ts";
import { ArtifactNotFound, ArtifactRefused, type ArtifactService } from "./artifacts.ts";
import type { OidcGate } from "./auth.ts";
import { readBody, send } from "./http.ts";

const SESSION_ID = /^[0-9A-Za-z_-]{1,200}$/;
const MAX_BODY = 64 * 1024;

/**
 * The Artifact routes (ADR 0051), behind the same bearer check as every other `/api` route.
 *
 * - `GET  /api/sessions/:id/artifacts` — the Artifacts, with revisions and open-thread counts.
 * - `GET  /api/sessions/:id/artifacts/events` — comment changes, as SSE. Never transcript.
 * - `GET  /api/sessions/:id/artifacts/:artifactId/revisions/:n/document` — one revision as a
 *   self-contained document, **as JSON**: it is shown only through a sandboxed `srcdoc`, never as a
 *   page of this origin, so it is never served as `text/html`.
 * - `GET|POST /api/sessions/:id/artifacts/:artifactId/comments` — the threads; start one.
 * - `POST  …/comments/:threadId/replies` — reply.
 * - `PATCH …/comments/:threadId` — resolve or reopen.
 * - `DELETE …/comments/:threadId/replies/:commentId` — delete one of the human's own comments.
 *
 * Every id in a path is checked against its exact shape before it reaches the filesystem.
 */
export async function artifactRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  artifacts: ArtifactService,
  kit: string | undefined,
  auth?: { oidc: OidcGate; browserSessionId: string },
): Promise<boolean> {
  const match = /^\/api\/sessions\/([^/]+)\/artifacts(?:\/(.*))?$/.exec(pathname);
  if (!match) return false;
  const sessionId = match[1]!;
  const rest = (match[2] ?? "").split("/").filter(part => part !== "");
  const method = request.method ?? "GET";
  try {
    if (!SESSION_ID.test(sessionId)) throw new ArtifactNotFound("No such Agent Session");

    if (rest.length === 0) {
      if (method !== "GET") return notAllowed(response);
      send(response, 200, { artifacts: artifacts.list(sessionId) });
      return true;
    }

    if (rest.length === 1 && rest[0] === "events") {
      if (method !== "GET") return notAllowed(response);
      artifacts.list(sessionId);
      stream(response, artifacts, sessionId, auth);
      return true;
    }

    const artifactId = rest[0]!;
    if (!ARTIFACT_ID.test(artifactId)) throw new ArtifactNotFound("No such Artifact");

    if (rest.length === 4 && rest[1] === "revisions" && rest[3] === "document") {
      if (method !== "GET") return notAllowed(response);
      const revision = /^[1-9]\d{0,8}$/.test(rest[2]!) ? Number(rest[2]) : Number.NaN;
      if (!Number.isSafeInteger(revision)) throw new ArtifactNotFound("No such Artifact Revision");
      const document = artifacts.document(sessionId, artifactId, revision, kit);
      const payload = JSON.stringify(document);
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      });
      response.end(payload);
      return true;
    }

    if (rest[1] !== "comments") throw new ArtifactNotFound("No such route");

    if (rest.length === 2) {
      if (method === "GET") {
        send(response, 200, { threads: artifacts.threads(sessionId, artifactId) });
        return true;
      }
      if (method === "POST") {
        const input = await json(request);
        const anchor = input.anchor === undefined || input.anchor === null ? undefined : parseArtifactAnchor(input.anchor);
        if (input.anchor !== undefined && input.anchor !== null && anchor === undefined) throw new ArtifactRefused("Invalid anchor");
        const thread = artifacts.startThread(sessionId, artifactId, {
          author: "human", body: text(input.body),
          ...(anchor ? { anchor } : {}),
          ...(revisionOf(input.revision) === undefined ? {} : { revision: revisionOf(input.revision)! }),
        });
        send(response, 201, { thread });
        return true;
      }
      return notAllowed(response);
    }

    const threadId = rest[2]!;
    if (!ARTIFACT_THREAD_ID.test(threadId)) throw new ArtifactNotFound("No such comment thread");

    if (rest.length === 3) {
      if (method !== "PATCH") return notAllowed(response);
      const input = await json(request);
      if (typeof input.resolved !== "boolean") throw new ArtifactRefused("resolved must be true or false");
      send(response, 200, { thread: artifacts.reply(sessionId, artifactId, threadId, { author: "human", resolved: input.resolved }) });
      return true;
    }

    if (rest[3] !== "replies") throw new ArtifactNotFound("No such route");

    if (rest.length === 4) {
      if (method !== "POST") return notAllowed(response);
      const input = await json(request);
      const revision = revisionOf(input.revision);
      send(response, 201, { thread: artifacts.reply(sessionId, artifactId, threadId, {
        author: "human", body: text(input.body), ...(revision === undefined ? {} : { revision }),
      }) });
      return true;
    }

    if (rest.length === 5) {
      if (method !== "DELETE") return notAllowed(response);
      const commentId = rest[4]!;
      if (!ARTIFACT_THREAD_ID.test(commentId)) throw new ArtifactNotFound("No such comment");
      artifacts.deleteComment(sessionId, artifactId, threadId, commentId, "human");
      send(response, 200, { ok: true });
      return true;
    }

    throw new ArtifactNotFound("No such route");
  } catch (error) {
    if (error instanceof ArtifactNotFound) send(response, 404, { error: error.message });
    else if (error instanceof ArtifactRefused) send(response, 409, { error: error.message });
    else if (error instanceof BadRequest) send(response, 400, { error: error.message });
    else throw error;
    return true;
  }
}

class BadRequest extends Error {}

function notAllowed(response: ServerResponse): true {
  send(response, 405, { error: "Method not allowed" });
  return true;
}

async function json(request: IncomingMessage): Promise<Record<string, unknown>> {
  let raw: string;
  try { raw = await readBody(request, MAX_BODY); } catch { throw new BadRequest("Request body too large"); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new BadRequest("Invalid JSON"); }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new BadRequest("Expected a JSON object");
  return parsed as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new BadRequest("body must be a string");
  return value;
}

function revisionOf(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new BadRequest("revision must be a positive integer");
  return value;
}

function stream(response: ServerResponse, artifacts: ArtifactService, sessionId: string, auth?: { oidc: OidcGate; browserSessionId: string }): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  response.flushHeaders();
  const unsubscribe = artifacts.subscribe(sessionId, (change: ArtifactCommentsChanged) => {
    response.write(`data: ${JSON.stringify(change)}\n\n`);
  });
  const heartbeat = setInterval(() => response.write(": keepalive\n\n"), 15_000);
  heartbeat.unref();
  const detachAuth = auth ? auth.oidc.registerConnection(auth.browserSessionId, () => response.end()) : undefined;
  response.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    detachAuth?.();
  });
}
