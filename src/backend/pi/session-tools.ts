import { Type } from "typebox";
import { z } from "zod";
import {
  sessionListInput, sessionInspectInput, sessionCreateInput, sessionSendInput, sessionSettleInput, showImageInput, showArtifactInput, artifactCommentsInput, artifactReplyInput,
  sessionListDescription, sessionInspectDescription, sessionCreateDescription, sessionSendDescription, sessionSettleDescription, showImageDescription,
  showArtifactDescription, artifactCommentsDescription, artifactReplyDescription,
  type SessionTools,
} from "../session-tools.ts";

export function piSessionTools(sessions?: SessionTools) {
  if (!sessions) return [];
  return [
    { name: "session_list", label: "List Agent Sessions", description: sessionListDescription,
      parameters: Type.Unsafe<z.input<typeof sessionListInput>>(z.toJSONSchema(sessionListInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof sessionListInput>) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.list(input)) }], details: {} }) },
    { name: "session_inspect", label: "Inspect Agent Session", description: sessionInspectDescription,
      parameters: Type.Unsafe<z.input<typeof sessionInspectInput>>(z.toJSONSchema(sessionInspectInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof sessionInspectInput>) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.inspect(input)) }], details: {} }) },
    { name: "session_create", label: "Create Agent Session", description: sessionCreateDescription,
      parameters: Type.Unsafe<z.input<typeof sessionCreateInput>>(z.toJSONSchema(sessionCreateInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof sessionCreateInput>, signal?: AbortSignal) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.create(input, signal)) }], details: {} }) },
    { name: "session_send", label: "Send to Agent Session", description: sessionSendDescription,
      parameters: Type.Unsafe<z.input<typeof sessionSendInput>>(z.toJSONSchema(sessionSendInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof sessionSendInput>, signal?: AbortSignal) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.send(input, signal)) }], details: {} }) },
    { name: "session_settle", label: "Settle Agent Session", description: sessionSettleDescription,
      parameters: Type.Unsafe<z.input<typeof sessionSettleInput>>(z.toJSONSchema(sessionSettleInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof sessionSettleInput>, signal?: AbortSignal) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.settle(input, signal)) }], details: {} }) },
    { name: "show_image", label: "Show image", description: showImageDescription,
      parameters: Type.Unsafe<z.input<typeof showImageInput>>(z.toJSONSchema(showImageInput, { io: "input" })),
      execute: async (id: string, input: z.input<typeof showImageInput>, signal?: AbortSignal) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.showImage(input, id, signal)) }], details: {} }) },
    { name: "show_artifact", label: "Show artifact", description: showArtifactDescription,
      parameters: Type.Unsafe<z.input<typeof showArtifactInput>>(z.toJSONSchema(showArtifactInput, { io: "input" })),
      execute: async (id: string, input: z.input<typeof showArtifactInput>, signal?: AbortSignal) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.showArtifact(input, id, signal)) }], details: {} }) },
    { name: "artifact_comments", label: "Read artifact comments", description: artifactCommentsDescription,
      parameters: Type.Unsafe<z.input<typeof artifactCommentsInput>>(z.toJSONSchema(artifactCommentsInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof artifactCommentsInput>) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.artifactComments(input)) }], details: {} }) },
    { name: "artifact_reply", label: "Reply to artifact comment", description: artifactReplyDescription,
      parameters: Type.Unsafe<z.input<typeof artifactReplyInput>>(z.toJSONSchema(artifactReplyInput, { io: "input" })),
      execute: async (_id: string, input: z.input<typeof artifactReplyInput>, signal?: AbortSignal) => ({ content: [{ type: "text" as const, text: JSON.stringify(await sessions.artifactReply(input, signal)) }], details: {} }) },
  ];
}
