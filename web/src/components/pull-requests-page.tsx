import { AlertCircle, ArrowRight, Bot, CheckCheck, ChevronLeft, Eye, GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { relativeTime } from "../../../src/client/relative-time.ts";
import type { PullRequestDetails, PullRequestListItem, PullRequestListState } from "../../../src/protocol/pull-request.ts";
import type { StackView } from "../../../src/protocol/stack.ts";
import { useAgentSessions } from "@/agent-sessions.tsx";
import type { DraftStash } from "@/drafts.ts";
import { useHost } from "@/host.tsx";
import { Kbd } from "@/components/agent-session-nav.tsx";
import { appendToComposer } from "@/components/composer.tsx";
import { CreatingAgentSession, ProjectPicker, type Creating } from "@/components/new-agent-session-page.tsx";
import { PullRequestIcon, PullRequestIndicators } from "@/components/pull-request-indicators.tsx";
import { PullRequestPane } from "@/components/pull-request-pane.tsx";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { failureText, pullRequestIndicators } from "@/presentation/git.ts";
import { groupProjects } from "@/presentation/projects.ts";
import { pullRequestNumber, pullRequestSession, reviewGroups } from "@/presentation/pull-request.ts";
import { cn } from "@/lib/utils.ts";

type Props = {
  project: string | undefined;
  pullRequest: number | undefined;
  drafts: DraftStash;
  onNavigate: (project?: string, pullRequest?: number) => void;
  onSession: (sessionId: string) => void;
};

export function PullRequestsPage({ project, pullRequest, drafts, onNavigate, onSession }: Props) {
  const { config } = useHost();
  const projects = config.projectList ?? [];
  const main = useRef<HTMLElement>(null);
  const [creating, setCreating] = useState<Creating>();
  return (
    <main ref={main} className={cn("@container/pull-requests relative min-h-0 overflow-y-auto p-4 pt-12 sm:p-8", creating && "overflow-hidden")} aria-label="Pull Requests">
      {creating ? <CreatingAgentSession {...creating} /> : null}
      <div inert={creating !== undefined} className={cn("mx-auto grid max-w-3xl grid-cols-1 gap-6", project && pullRequest && "max-w-6xl", creating && "animate-out fade-out-0 fill-mode-forwards")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex items-center gap-2">
            {project && pullRequest ? (
              <Tooltip>
                <TooltipTrigger render={<Button size="icon-sm" variant="ghost" className="@min-[81rem]/pull-requests:absolute @min-[81rem]/pull-requests:right-full @min-[81rem]/pull-requests:mr-2" onClick={() => onNavigate(project)} />}>
                  <ChevronLeft aria-hidden />
                  <span className="sr-only">All pull requests</span>
                </TooltipTrigger>
                <TooltipContent>All pull requests</TooltipContent>
              </Tooltip>
            ) : null}
            <h1 className="text-2xl font-semibold">Pull Requests</h1>
          </div>
          {projects.length > 0 && !(project && pullRequest) ? (
            <ProjectPicker
              groups={groupProjects(projects)}
              projects={projects}
              project={projects.find((candidate) => candidate.path === project)}
              onPick={(picked) => onNavigate(picked.path)}
            />
          ) : null}
        </div>
        {projects.length === 0 ? (
          <p className="text-muted-foreground">No Projects yet. Add one under Settings → Projects.</p>
        ) : !project ? (
          <p className="text-muted-foreground">Choose a Project.</p>
        ) : pullRequest ? (
          <PullRequestDetail
            key={`${project}:${pullRequest}`}
            project={project}
            number={pullRequest}
            drafts={drafts}
            onSession={onSession}
            onOpen={(other) => onNavigate(project, other)}
            onCreating={(text) => setCreating(text === undefined ? undefined : { text, attachments: [], from: document.activeElement?.getBoundingClientRect(), scrolled: main.current?.scrollTop ?? 0 })}
          />
        ) : (
          <PullRequestList key={project} project={project} onOpen={(number) => onNavigate(project, number)} onSession={onSession} />
        )}
      </div>
    </main>
  );
}

type Listing = { list: PullRequestListItem[]; closed?: PullRequestListItem[] } | { error: string };

function PullRequestList({ project, onOpen, onSession }: { project: string; onOpen: (number: number) => void; onSession: (sessionId: string) => void }) {
  const { connection } = useHost();
  const [read, setRead] = useState<{ view: string; listing: Listing }>();
  const [text, setText] = useState("");
  const [state, setState] = useState<PullRequestListState>("open");
  const number = pullRequestNumber(text);
  const query = number ? "" : text.trim();
  const view = query ? `search:${query}` : state;

  useEffect(() => {
    let cancelled = false;
    const list = (input: { query: string } | { state: PullRequestListState }) => connection.command<PullRequestListItem[]>({ type: "project_pull_requests", project, ...input });
    async function load(): Promise<Listing> {
      if (query) return { list: await list({ query }) };
      const found = await list({ state });
      return state === "open" && found.length === 0 ? { list: found, closed: (await list({ state: "closed" })).slice(0, 10) } : { list: found };
    }
    const timer = setTimeout(() => void load().catch((failure: unknown) => ({ error: failureText(failure) })).then((listing) => {
      if (!cancelled) setRead({ view, listing });
    }), query ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [connection, project, query, state, view]);

  const listing = read?.listing;
  const rows = (label: string, items: PullRequestListItem[]) => <PullRequestRows label={label} items={items} grouped={read?.view === "open"} onOpen={onOpen} onSession={onSession} />;
  return (
    <div className="grid gap-4">
      <form aria-label="Find pull request" className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (number) onOpen(number);
      }}>
        <Tabs value={text.trim() ? null : state} onValueChange={(value: PullRequestListState) => { setText(""); setState(value); }}>
          <TabsList aria-label="Pull request state">
            <TabsTrigger value="open">Open</TabsTrigger>
            <TabsTrigger value="closed">Closed</TabsTrigger>
          </TabsList>
        </Tabs>
        <Input className="min-w-48 flex-1" aria-label="Search, or open by number or URL" placeholder="Search, or open by number or URL" value={text} onChange={(event) => setText(event.target.value)} />
        {number ? (
          <Button type="submit" variant="secondary" className="w-full justify-start">
            <ArrowRight aria-hidden />Open #{number}
            <span className="ml-auto"><Kbd>Enter</Kbd></span>
          </Button>
        ) : null}
      </form>
      {number ? null : !listing ? <p>Reading pull requests…</p> : (
        <div aria-busy={read.view !== view} className="grid gap-3 transition-opacity aria-busy:opacity-60">
          {"error" in listing ? <p role="alert">{listing.error}</p> : listing.list.length ? rows("Pull requests", listing.list) : (
            <p className="text-muted-foreground">
              {read.view === "open" ? "No open pull requests." : read.view === "closed" ? "No closed pull requests." : "No pull requests match."}
              {"closed" in listing && listing.closed?.length ? " Recently closed:" : null}
            </p>
          )}
          {"closed" in listing && listing.closed?.length ? rows("Recently closed pull requests", listing.closed) : null}
        </div>
      )}
    </div>
  );
}

function PullRequestRows({ label, items, grouped = false, onOpen, onSession }: { label: string; items: PullRequestListItem[]; grouped?: boolean; onOpen: (number: number) => void; onSession: (sessionId: string) => void }) {
  const { sessions } = useAgentSessions();
  const linked = new Map(items.map((item) => [item.id, pullRequestSession(sessions, item)]));
  const hasLinks = [...linked.values()].some(Boolean);
  const groups = grouped ? reviewGroups(items) : undefined;
  const row = (item: PullRequestListItem) => {
    const session = linked.get(item.id);
    return (
      <li key={item.id} className="flex items-center hover:bg-muted">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2" onClick={() => onOpen(item.number)}>
          {item.state === "OPEN" ? <PullRequestIndicators pr={item} className="w-6.5" /> : (
            <span className="w-6.5 shrink-0"><PullRequestIcon indicator={pullRequestIndicators(item).state} className="size-3" /><span className="sr-only">{pullRequestIndicators(item).state.label}</span></span>
          )}
          <span className="shrink-0 tabular-nums">#{item.number}</span>
          <span className="min-w-0 flex-1 truncate text-sm text-foreground" title={item.title}>{item.title}</span>
          {item.baseBranch ? (
            <span className="hidden max-w-40 min-w-0 shrink-0 items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-mono @2xl/pull-requests:flex" title={`Base Branch: ${item.baseBranch}`}>
              <GitBranch aria-hidden className="size-3 shrink-0" /><span className="truncate">{item.baseBranch}</span>
            </span>
          ) : null}
          {!item.mine ? <span className="max-w-24 shrink-0 truncate">{item.author}</span> : item.state === "OPEN" && !item.reviewDecision && item.reviewers.length ? (
            <span className="hidden max-w-40 shrink-0 truncate @lg/pull-requests:inline" title={`Waiting on ${item.reviewers.join(", ")}`}>waiting on {item.reviewers[0]}{item.reviewers.length > 1 ? ` +${item.reviewers.length - 1}` : null}</span>
          ) : null}
          {item.state === "OPEN" ? <ReviewIcon item={item} /> : null}
          <span className="hidden min-w-20 shrink-0 text-right tabular-nums @lg/pull-requests:inline"><span className="text-diff-added">+{item.additions}</span> <span className="text-destructive">−{item.deletions}</span></span>
          <time className="min-w-8 shrink-0 text-right whitespace-nowrap tabular-nums @lg/pull-requests:w-20" dateTime={item.updatedAt} title={`Updated ${new Date(item.updatedAt).toLocaleString()}`}>{relativeTime(item.updatedAt)}</time>
        </button>
        {hasLinks ? (
          <span className="flex w-8 shrink-0">
            {session ? (
              <Tooltip>
                <TooltipTrigger render={<Button size="icon-xs" variant="ghost" aria-label={`Open Agent Session of #${item.number}`} onClick={() => onSession(session.id)} />}><Bot aria-hidden /></TooltipTrigger>
                <TooltipContent>Open Agent Session</TooltipContent>
              </Tooltip>
            ) : null}
          </span>
        ) : null}
      </li>
    );
  };
  const box = "divide-y overflow-hidden rounded-lg border bg-card";
  return groups ? (
    <Accordion multiple aria-label={label} className={box} defaultValue={groups.map(({ name }) => name)}>
      {groups.map((group) => (
        <AccordionItem key={group.name} value={group.name}>
          <AccordionTrigger className="rounded-none bg-muted/50 px-3 py-1.5 text-xs">{group.name}<span className="font-normal text-muted-foreground tabular-nums">{group.items.length}</span></AccordionTrigger>
          <AccordionContent className="border-t pb-0"><ul aria-label={group.name} className="divide-y">{group.items.map(row)}</ul></AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  ) : <ul aria-label={label} className={box}>{items.map(row)}</ul>;
}

function ReviewIcon({ item }: { item: PullRequestListItem }) {
  const [Icon, label, tone] = item.reviewRequested ? [Eye, "Your review is requested", "text-status-active"] as const
    : item.reviewDecision === "APPROVED" ? [CheckCheck, "Approved", "text-diff-added"] as const
    : item.reviewDecision === "CHANGES_REQUESTED" ? [AlertCircle, "Changes requested", "text-status-active"] as const
    : [];
  return Icon ? <span title={label} className={cn("shrink-0", tone)}><Icon aria-hidden className="size-3.5" /><span className="sr-only">{label}</span></span> : null;
}

function PullRequestDetail({ project, number, drafts, onSession, onCreating, onOpen }: {
  project: string;
  number: number;
  drafts: DraftStash;
  onSession: (sessionId: string) => void;
  onOpen: (number: number) => void;
  onCreating: (text: string | undefined) => void;
}) {
  const { connection } = useHost();
  const { sessions, nudge } = useAgentSessions();
  const [started, setStarted] = useState<string>();
  const [pr, setPr] = useState<PullRequestDetails | null>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const ref = pr ? { repo: pr.repo, number: pr.number, id: pr.id } : undefined;
  const fork = Boolean(pr && pr.headRepository?.toLowerCase() !== pr.repo.toLowerCase());
  const session = pr ? pullRequestSession(sessions, pr) : undefined;

  useEffect(() => {
    if (started && sessions.some((session) => session.id === started)) onSession(started);
  }, [sessions, started, onSession]);

  async function start() {
    setStarting(true);
    onCreating("");
    try {
      setStarted(await connection.command<string>({ type: "start_pull_request_session", project, pr: ref! }));
      nudge();
    } catch (failure) {
      setStarting(false);
      onCreating(undefined);
      throw failure;
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 text-sm">
      {fork ? <p className="text-xs text-muted-foreground">This pull request comes from a fork. Flow can start an Agent Session only on a branch in the base repository.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <PullRequestPane target={{ project }} number={number} disabled={starting} onRead={setPr}
        headerAction={session ? <Button size="sm" className="shrink-0" onClick={() => onSession(session.id)}>Open Agent Session</Button> : <Button size="sm" className="shrink-0" disabled={!ref || fork || starting} onClick={() => {
          setError("");
          start().catch((failure: unknown) => setError(failureText(failure)));
        }}>Start Agent Session</Button>}
        onAddToDraft={session ? (block) => appendToComposer(null, drafts, session.id, block) : undefined}
        stack={{ read: (pr) => connection.command<StackView | null>({ type: "pull_request_stack", project, pr }).then(view => view ?? undefined), sessionId: session?.id, changed: (session?.git?.changed ?? 0) > 0, onOpen }} />
    </div>
  );
}
