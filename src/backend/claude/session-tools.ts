import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import {
  sessionListInput, sessionInspectInput, sessionCreateInput, sessionSendInput, sessionSettleInput, showImageInput, showArtifactInput, artifactCommentsInput, artifactReplyInput,
  sessionListDescription, sessionInspectDescription, sessionCreateDescription, sessionSendDescription, sessionSettleDescription, showImageDescription,
  showArtifactDescription, artifactCommentsDescription, artifactReplyDescription,
  type SessionTools,
} from "../session-tools.ts";

export const SESSION_TOOL_PREFIX = "mcp__flow_sessions__";
/** Pre-approved: they read host state or write only this Agent Session's own records. */
export const claudeSessionReadTools = ["session_list", "session_inspect", "session_settle", "show_image", "show_artifact", "artifact_comments", "artifact_reply"].map(name => `${SESSION_TOOL_PREFIX}${name}`);

export function sessionToolsServer(sessions?: SessionTools) {
  if (!sessions) return {};
  return { flow_sessions: createSdkMcpServer({ name: "flow_sessions", alwaysLoad: true, tools: [
    tool("session_list", sessionListDescription, sessionListInput.shape, async input => ({ content: [{ type: "text", text: JSON.stringify(await sessions.list(input)) }] })),
    tool("session_inspect", sessionInspectDescription, sessionInspectInput.shape, async input => ({ content: [{ type: "text", text: JSON.stringify(await sessions.inspect(input)) }] })),
    tool("session_create", sessionCreateDescription, sessionCreateInput.shape, async (input, extra) => ({ content: [{ type: "text", text: JSON.stringify(await sessions.create(input, (extra as { signal?: AbortSignal } | undefined)?.signal)) }] })),
    tool("session_send", sessionSendDescription, sessionSendInput.shape, async (input, extra) => ({ content: [{ type: "text", text: JSON.stringify(await sessions.send(input, (extra as { signal?: AbortSignal } | undefined)?.signal)) }] })),
    tool("session_settle", sessionSettleDescription, sessionSettleInput.shape, async (input, extra) => ({ content: [{ type: "text", text: JSON.stringify(await sessions.settle(input, (extra as { signal?: AbortSignal } | undefined)?.signal)) }] })),
    tool("show_image", showImageDescription, showImageInput.shape, async (input, extra) => ({ content: [{ type: "text", text: JSON.stringify(await sessions.showImage(input, toolUseId(extra), (extra as { signal?: AbortSignal } | undefined)?.signal)) }] })),
    tool("show_artifact", showArtifactDescription, showArtifactInput.shape, async (input, extra) => ({ content: [{ type: "text", text: JSON.stringify(await sessions.showArtifact(input, toolUseId(extra), (extra as { signal?: AbortSignal } | undefined)?.signal)) }] })),
    tool("artifact_comments", artifactCommentsDescription, artifactCommentsInput.shape, async input => ({ content: [{ type: "text", text: JSON.stringify(await sessions.artifactComments(input)) }] })),
    tool("artifact_reply", artifactReplyDescription, artifactReplyInput.shape, async (input, extra) => ({ content: [{ type: "text", text: JSON.stringify(await sessions.artifactReply(artifactReplyInput.parse(input), (extra as { signal?: AbortSignal } | undefined)?.signal)) }] })),
  ] }) };
}

/** The CLI names the calling tool_use in the request's `_meta`, which is the transcript's callId. */
function toolUseId(extra: unknown): string | undefined {
  const id = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta?.["claudecode/toolUseId"];
  return typeof id === "string" ? id : undefined;
}
