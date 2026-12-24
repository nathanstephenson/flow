import { ChevronRight } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { useMountOnOpen } from "@/lib/use-mount-on-open.ts";
import type { AgentSessionView } from "@/store/contract.ts";
import { chainSummary } from "@/presentation/tool-display.ts";
import { attemptDuration } from "@/presentation/workflow-execution.ts";

/**
 * The work of a finished turn, as one line: how long it took, how many tools ran, and whether it
 * ended badly. The final message stays outside, so the answer is what the reader sees.
 *
 * Native `<details>`, with a body that mounts when it first opens, for the reasons `ToolChain` gives.
 */
export function TurnSummary({
  view,
  keys,
  turn,
  children,
}: {
  view: AgentSessionView;
  keys: readonly string[];
  turn: { user: string; final: string } | undefined;
  children: ReactNode;
}) {
  const { label, failed, lastFailed } = useTurnSummary(view, keys, turn);
  const [mounted, mount] = useMountOnOpen();
  return (
    <details data-entry-keys={keys.join(" ")} onClick={mount} onToggle={mount} className="group/turn text-foreground">
      <summary className="flex cursor-default items-center gap-2 rounded-md px-1.5 py-1 select-none hover:bg-muted/50">
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/turn:rotate-90" />
        <span className="min-w-0 truncate text-sm text-muted-foreground">{label}</span>
        {lastFailed ? (
          <span className="ml-auto shrink-0 text-xs text-destructive">failed</span>
        ) : failed > 0 ? (
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{failed === 1 ? "1 error" : `${failed} errors`}</span>
        ) : null}
      </summary>
      {mounted ? <div className="mt-0.5 ml-3 border-l pl-2">{children}</div> : null}
    </details>
  );
}

/** A JSON string snapshot, for the reason `useChainSummary` gives. */
function useTurnSummary(view: AgentSessionView, keys: readonly string[], turn: { user: string; final: string } | undefined) {
  const subscribe = useCallback((listener: () => void) => view.subscribeTranscript(listener), [view]);
  const snapshot = useCallback(() => {
    const calls = keys.map((key) => view.getEntry(key)).filter((entry) => entry?.kind === "tool");
    const { failed, lastFailed } = chainSummary(calls);
    const user = turn && view.getEntry(turn.user);
    const final = turn && view.getEntry(turn.final);
    const at = user?.kind === "user" ? user.at : undefined;
    const endedAt = final?.kind === "assistant" ? final.endedAt : undefined;
    const worked = at && endedAt ? `Worked for ${attemptDuration(Date.parse(at), Date.parse(endedAt))}` : "Worked";
    const label = calls.length === 0 ? worked : `${worked} · ${calls.length === 1 ? "1 tool" : `${calls.length} tools`}`;
    return JSON.stringify({ label, failed, lastFailed });
  }, [view, keys, turn]);
  const json = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => JSON.parse(json) as { label: string; failed: number; lastFailed: boolean }, [json]);
}
