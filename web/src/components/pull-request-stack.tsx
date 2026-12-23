import { useState } from "react";
import { GitBranch, Layers } from "lucide-react";
import type { StackReview, StackView } from "../../../src/protocol/stack.ts";
import type { MergeMethod } from "../../../src/protocol/pull-request.ts";
import { useHost } from "@/host.tsx";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { PullRequestIcon } from "@/components/pull-request-indicators.tsx";
import { failureText, pullRequestIndicators } from "@/presentation/git.ts";
import { methodLabels, stackMergeable } from "@/presentation/pull-request.ts";

type Props = {
  view: StackView;
  /** The Agent Session whose Scope switches branch and merges the Stack. Without one, a row opens its pull request. */
  sessionId?: string | undefined;
  /** The Scope has uncommitted changes, so it cannot switch branch or merge the Stack. */
  changed?: boolean;
  disabled?: boolean;
  defaultOpen?: boolean;
  onChange?: () => void;
  onOpen?: (number: number) => void;
};

const states = ["OPEN", "MERGED", "CLOSED"];

export function PullRequestStack({ view, sessionId, changed = false, disabled = false, defaultOpen = false, onChange, onOpen }: Props) {
  const { connection } = useHost();
  const [open, setOpen] = useState(defaultOpen ? ["stack"] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [output, setOutput] = useState("");
  const [review, setReview] = useState<StackReview>();
  const [method, setMethod] = useState<MergeMethod>();
  const branches = [...view.branches].reverse();
  const blocked = busy || disabled || changed;

  async function command(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    setOutput("");
    try { await run(); }
    catch (failure) { setReview(undefined); setError(failureText(failure)); }
    finally { setBusy(false); }
  }
  const change = (input: { action: "checkout"; branches: string[] } | { action: "merge"; token: string; method: MergeMethod }) => command(async () => {
    setReview(undefined);
    await connection.command({ type: "change_stack", sessionId: sessionId!, input });
    setOutput(input.action === "checkout" ? `Switched to ${input.branches[0]}.` : "Stack merged.");
    onChange?.();
  });
  const prepareMerge = () => command(async () => {
    const prepared = await connection.command<StackReview>({ type: "prepare_stack", sessionId: sessionId!, action: "merge" });
    setMethod(prepared.mergeMethods?.[0]);
    setReview(prepared);
  });

  const chain = branches.flatMap(branch => branch.pr ? [`#${branch.pr.number}`] : []).reverse().join(" › ");
  return (
    <section aria-label="Stack" className="rounded-lg border bg-card text-xs">
      <Accordion value={open} onValueChange={setOpen}>
        <AccordionItem value="stack">
          <AccordionTrigger className="gap-2 px-3 py-2">
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <StackHeading branches={view.branches} />
              {open.length ? null : <span className="min-w-0 truncate font-mono font-normal text-muted-foreground">{chain}</span>}
            </span>
          </AccordionTrigger>
          <AccordionContent className="border-t p-1">
            <StackBranches
              view={view}
              disabled={branch => sessionId !== undefined ? branch.isCurrent || branch.isMerged || blocked : branch.isCurrent || !branch.pr || !onOpen}
              title={branch => sessionId !== undefined ? `Switch to ${branch.name}` : branch.pr ? `Open #${branch.pr.number}` : undefined}
              onSelect={branch => { if (sessionId !== undefined) void change({ action: "checkout", branches: [branch.name] }); else if (branch.pr) onOpen?.(branch.pr.number); }}
            />
            {sessionId !== undefined && changed ? <p className="px-2 pb-1 text-muted-foreground">Commit or discard the uncommitted changes to switch branch or merge the stack.</p> : null}
            {sessionId !== undefined && stackMergeable(view) && !review ? (
              <div className="border-t px-2 pt-2 pb-1">
                <Button size="sm" disabled={blocked} onClick={() => void prepareMerge()}>Merge stack</Button>
              </div>
            ) : null}
            {review && method ? (
              <form aria-label="Confirm merge stack" className="space-y-2 border-t px-2 pt-2 pb-1" onSubmit={event => { event.preventDefault(); if (!blocked) void change({ action: "merge", token: review.token, method }); }}>
                <p>Merge every pull request of this stack on GitHub, from the bottom up. If one cannot merge, none merges.</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={method} disabled={blocked} onValueChange={(value: MergeMethod | null) => { if (value) setMethod(value); }}>
                    <SelectTrigger size="sm" aria-label="Merge method"><SelectValue>{methodLabels[method]}</SelectValue></SelectTrigger>
                    <SelectContent>{(review.mergeMethods ?? []).map(value => <SelectItem key={value} value={value}>{methodLabels[value]}</SelectItem>)}</SelectContent>
                  </Select>
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setReview(undefined)}>Cancel</Button>
                  <Button type="submit" size="sm" disabled={blocked}>Confirm and merge</Button>
                </div>
              </form>
            ) : null}
            {error ? <p role="alert" className="px-2 pb-1">{error}</p> : null}
            {output ? <p role="status" className="px-2 pb-1 text-muted-foreground">{output}</p> : null}
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </section>
  );
}

type Branch = StackView["branches"][number];

export function StackHeading({ branches }: { branches: Branch[] }) {
  return <>
    <Layers aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    <span className="shrink-0 font-medium">Stack</span>
    {branches.length ? <span className="shrink-0 whitespace-nowrap text-muted-foreground">{branches.findIndex(branch => branch.isCurrent) + 1} of {branches.length}</span> : null}
  </>;
}

export function StackBranches({ view, disabled, title, onSelect, hint }: {
  view: StackView;
  disabled: (branch: Branch) => boolean;
  title: (branch: Branch) => string | undefined;
  onSelect: (branch: Branch) => void;
  hint?: (branch: Branch) => string;
}) {
  return (
    <ol aria-label="Stack pull requests">
      {[...view.branches].reverse().map(branch => {
        const pr = branch.pr;
        const indicators = pr && states.includes(pr.state) ? pullRequestIndicators({ number: pr.number, state: pr.state as "OPEN", isDraft: pr.isDraft ?? false, checks: pr.checks ?? "none" }) : undefined;
        const note = hint?.(branch);
        return (
          <li key={branch.name}>
            <Button
              variant="ghost"
              className={`h-auto w-full min-w-0 justify-start gap-2 px-2 py-1.5 text-left text-xs font-normal ${branch.isCurrent ? "bg-muted disabled:opacity-100" : ""}`}
              title={branch.isCurrent ? undefined : title(branch)}
              aria-current={branch.isCurrent ? "true" : undefined}
              disabled={disabled(branch)}
              onClick={() => onSelect(branch)}
            >
              <span className="flex shrink-0 items-center gap-0.5">
                {indicators ? <PullRequestIcon indicator={indicators.state} className="size-3" /> : null}
                {indicators?.checks ? <PullRequestIcon indicator={indicators.checks} className="size-3" /> : null}
                {indicators ? <span className="sr-only">{indicators.text}</span> : null}
              </span>
              {pr ? <span className="text-muted-foreground">#{pr.number}</span> : null}
              <span className={`min-w-0 flex-1 truncate ${branch.isCurrent ? "font-medium" : ""}`}>{pr?.title ?? branch.name}</span>
              {note ? <span className="shrink-0 text-muted-foreground">{note}</span> : null}
            </Button>
          </li>
        );
      })}
      <li className="flex items-center gap-2 px-2 py-1.5 text-muted-foreground"><GitBranch aria-hidden className="size-3.5" /><span className="font-mono">{view.trunk}</span><span>Trunk</span></li>
    </ol>
  );
}
