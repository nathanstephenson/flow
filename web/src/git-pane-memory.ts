import type { PullRequestDetails } from "../../src/protocol/pull-request.ts";
import type { StackStatus } from "../../src/protocol/stack.ts";

export type GitTab = "Changes" | "Pull request" | "Stack";
type Memory = { tab?: GitTab; pullRequest?: PullRequestDetails | null; stack?: { branch: string | undefined; status: StackStatus }; stackRead?: Promise<StackStatus> | undefined };

const memories = new Map<string, Memory>();

export function gitPaneMemory(sessionId: string): Memory {
  let memory = memories.get(sessionId);
  if (!memory) memories.set(sessionId, memory = {});
  return memory;
}
