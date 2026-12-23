import { Layers, LoaderCircle } from "lucide-react";
import { createContext, useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { isToolKey } from "@client/tool-chains.ts";
import { toolPrecis } from "@client/tool-summary.ts";
import { useEntry } from "@/agent-session-view.tsx";
import { ToolIcon } from "@/components/tool-icon.tsx";
import { useMountOnOpen } from "@/lib/use-mount-on-open.ts";
import type { AgentSessionView } from "@/store/contract.ts";
import { backgroundKeyOf } from "@/presentation/background-rows.ts";
import { todoPrecis } from "@/presentation/todo-list.ts";
import { chainSummary } from "@/presentation/tool-display.ts";

/** True inside a Tool Chain, where a failed card does not open itself: the chain header names it. */
export const InToolChain = createContext(false);

/**
 * A Tool Chain: two or more adjacent tool calls, as one line.
 *
 * Twelve greps in a row are twelve cards between the reader and the prose that follows, and eleven
 * of them say the same thing. So the run collapses to the two facts worth carrying — how many ran,
 * and what the latest one is — and the cards live behind a disclosure.
 *
 * **Members mount when the chain first opens, and then stay mounted.** Most chains are never opened,
 * and their members are most of the transcript's text. The browser's find-in-page does not reach a
 * chain that was never opened; the transcript's own search reads the Entries, so it does. Native
 * `<details>` for `ToolCallEntryView`'s reasons, too: the state survives in the DOM of a list that
 * never unmounts, and it is keyboard-accessible without a line of code.
 *
 * It opens for nobody, and neither do its failed members. The header says what the chain did and
 * whether it ended badly: red only when its last call failed. A failure a later call recovered from
 * is a muted count, because a chain that shouted at every missed grep would be noise.
 */
export function ToolChain({
  view,
  keys,
  children,
}: {
  view: AgentSessionView;
  keys: readonly string[];
  children: ReactNode;
}) {
  // A chain carries the thinking between its calls, but the header speaks about tools: what they
  // did, and the latest one while it runs.
  const toolKeys = useMemo(() => keys.filter(isToolKey), [keys]);
  const calls = keys.filter((key) => isToolKey(key) || key.startsWith("background_call:")).length;
  // One hook, not one per member: a chain grows as tools land, and a hook per key would change the
  // hook count between renders.
  const latest = useEntry(view, toolKeys[toolKeys.length - 1] ?? "");
  const { actions, failed, lastFailed } = useChainSummary(view, toolKeys);
  const inBackground = useChainBackgroundRunning(view, toolKeys);
  const [mounted, mount] = useMountOnOpen();
  const running = latest?.kind === "tool" && latest.status === "running" ? latest : undefined;
  const precis = running === undefined ? undefined : running.todos ? todoPrecis(running.todos) : toolPrecis(running);

  return (
    <details data-entry-keys={keys.join(" ")} onClick={mount} onToggle={mount} className="text-foreground">
      <summary className="flex cursor-default items-center gap-2 rounded-md px-1.5 py-1 select-none hover:bg-muted/50 cursor-tilt relative [--tilt-angle-x:10deg] [--tilt-angle-y:1.5deg] [--tilt-lift:1.005]">
        <Layers className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 shrink truncate text-sm text-muted-foreground" title={`${calls} tools`}>{actions}</span>
        {running ? (
          <>
            <span className="shrink-0 text-muted-foreground/60" aria-hidden>
              ·
            </span>
            <ToolIcon name={running.name} call={running} className="text-muted-foreground" />
            <span className="shrink-0 text-sm text-muted-foreground">{running.name}</span>
            {precis === undefined ? null : (
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground/80">{precis}</span>
            )}
          </>
        ) : null}
        {lastFailed ? (
          <span className="ml-auto shrink-0 text-xs text-destructive">failed</span>
        ) : running !== undefined || inBackground > 0 ? (
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
            {inBackground > 0 ? `${inBackground} in background` : <span className="sr-only">running</span>}
          </span>
        ) : failed > 0 ? (
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{failed === 1 ? "1 error" : `${failed} errors`}</span>
        ) : null}
      </summary>

      {mounted ? (
        <div className="mt-0.5 ml-3 border-l pl-2">
          <InToolChain.Provider value>{children}</InToolChain.Provider>
        </div>
      ) : null}
    </details>
  );
}

/**
 * The chain's summary, as a JSON string: `useSyncExternalStore` compares snapshots by identity and
 * calls `getSnapshot` twice per render, so a fresh object each time would loop forever.
 */
function useChainSummary(view: AgentSessionView, toolKeys: readonly string[]): ReturnType<typeof chainSummary> {
  const subscribe = useCallback((listener: () => void) => view.subscribeTranscript(listener), [view]);
  const snapshot = useCallback(() => {
    const calls = toolKeys.map((key) => view.getEntry(key)).filter((entry) => entry?.kind === "tool");
    return JSON.stringify(chainSummary(calls));
  }, [view, toolKeys]);
  const json = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => JSON.parse(json) as ReturnType<typeof chainSummary>, [json]);
}

/**
 * How many of a chain's tool calls are still running in the background. Their rows are inside the
 * closed chain, and this is what keeps "not finished" on screen (ADR 0021). A number, for the reason
 * `useChainSummary` gives.
 */
function useChainBackgroundRunning(view: AgentSessionView, toolKeys: readonly string[]): number {
  const subscribe = useCallback((listener: () => void) => view.subscribeTranscript(listener), [view]);
  const snapshot = useCallback(() => {
    let running = 0;
    for (const key of toolKeys) {
      const entry = view.getEntry(backgroundKeyOf(key));
      if (entry?.kind === "background_call" && entry.status === "running") running += 1;
    }
    return running;
  }, [view, toolKeys]);
  return useSyncExternalStore(subscribe, snapshot);
}
