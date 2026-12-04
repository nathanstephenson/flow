import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PullRequestDetails, PullRequestListItem } from "../../../src/protocol/pull-request.ts";
import type { StackView } from "../../../src/protocol/stack.ts";
import { useAgentSessions } from "@/agent-sessions.tsx";
import type { DraftStash } from "@/drafts.ts";
import { useHost } from "@/host.tsx";
import { appendToComposer } from "@/components/composer.tsx";
import { CreatingAgentSession, ProjectPicker, type Creating } from "@/components/new-agent-session-page.tsx";
import { PullRequestPane } from "@/components/pull-request-pane.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { failureText } from "@/presentation/git.ts";
import { groupProjects } from "@/presentation/projects.ts";
import { pullRequestNumber } from "@/presentation/pull-request.ts";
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
          <PullRequestList key={project} project={project} onOpen={(number) => onNavigate(project, number)} />
        )}
      </div>
    </main>
  );
}

function PullRequestList({ project, onOpen }: { project: string; onOpen: (number: number) => void }) {
  const { connection } = useHost();
  const [read, setRead] = useState<{ query: string; list: PullRequestListItem[] } | { query: string; error: string }>();
  const [text, setText] = useState("");
  const number = pullRequestNumber(text);
  const query = number ? "" : text.trim();

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => void connection.command<PullRequestListItem[]>({ type: "project_pull_requests", project, ...(query ? { query } : {}) }).then(
      (list) => { if (!cancelled) setRead({ query, list }); },
      (failure: unknown) => { if (!cancelled) setRead({ query, error: failureText(failure) }); },
    ), query ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [connection, project, query]);

  return (
    <>
      <form aria-label="Open pull request" className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (number) onOpen(number);
      }}>
        <Input aria-label="Search, or open by number or URL" placeholder="Search, or open by number or URL" value={text} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" disabled={!number}>Open</Button>
      </form>
      {!read ? <p>Reading pull requests…</p> : "error" in read ? <p role="alert">{read.error}</p> : read.list.length === 0 ? (
        <p className="text-muted-foreground">{read.query ? "No pull requests match." : "No open pull requests."}</p>
      ) : (
        <section aria-label={read.query ? "Matching pull requests" : "Open pull requests"} aria-busy={read.query !== query} className="grid gap-3">
          {read.list.map((item) => (
            <button key={item.id} className="rounded-lg border p-4 text-left hover:bg-muted focus-visible:outline-2" onClick={() => onOpen(item.number)}>
              <span className="flex flex-wrap items-center gap-2">
                <strong>#{item.number} {item.title}</strong>
                {item.state === "MERGED" ? <Badge variant="outline">Merged</Badge> : item.state === "CLOSED" ? <Badge variant="outline">Closed</Badge> : null}
                {item.isDraft ? <Badge variant="outline">Draft</Badge> : null}
                {item.reviewRequested ? <Badge variant="secondary">Review requested</Badge> : null}
              </span>
              <span className="block text-sm text-muted-foreground">by {item.author}</span>
            </button>
          ))}
        </section>
      )}
    </>
  );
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
  const session = pr ? sessions.find(({ git }) => git?.pr?.number === pr.number && git.pr.url.toLowerCase().startsWith(`https://github.com/${pr.repo.toLowerCase()}/pull/`)) : undefined;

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
      <div className="flex flex-wrap gap-2">
        {session ? <Button size="sm" onClick={() => onSession(session.id)}>Open Agent Session</Button> : <Button size="sm" disabled={!ref || fork || starting} onClick={() => {
          setError("");
          start().catch((failure: unknown) => setError(failureText(failure)));
        }}>Start Agent Session</Button>}
      </div>
      {fork ? <p className="text-xs text-muted-foreground">This pull request comes from a fork. Flow can start an Agent Session only on a branch in the base repository.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <PullRequestPane target={{ project }} number={number} disabled={starting} onRead={setPr}
        onAddToDraft={session ? (block) => appendToComposer(null, drafts, session.id, block) : undefined}
        stack={{ read: (pr) => connection.command<StackView | null>({ type: "pull_request_stack", project, pr }).then(view => view ?? undefined), sessionId: session?.id, changed: (session?.git?.changed ?? 0) > 0, onOpen }} />
    </div>
  );
}
