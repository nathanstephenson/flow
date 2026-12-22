import { useState } from "react";
import { compactTokens, money } from "@client/context-usage.ts";
import type { SpendSource, SpendSummary, SpendTotal, SpendWindowName } from "../../../src/protocol/spend.ts";
import { SPEND_WINDOWS } from "../../../src/protocol/spend.ts";
import type { SpendMeasure } from "../presentation/spend-chart.ts";
import { PlanLimitsRow } from "./plan-limits.tsx";
import { SettingsGroup } from "./settings-parts.tsx";
import { SpendChart } from "./spend-chart.tsx";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs.tsx";
import { useWorkflowResource } from "./workflow-api.ts";

const WINDOW_LABELS: Record<SpendWindowName, { short: string; long: string }> = {
  day: { short: "24 h", long: "24 hours" },
  week: { short: "7 d", long: "7 days" },
  month: { short: "30 d", long: "30 days" },
  lifetime: { short: "All", long: "Lifetime" },
};

const SOURCE_LABELS: Record<SpendSource, string> = {
  session: "Agent Sessions", workflow: "Workflow Executions", naming: "Naming",
  publish: "Commit and Pull Request text", tour: "Pull Request Tour", builder: "Workflow Builder",
};

export function SpendPage() {
  const { data, error } = useWorkflowResource<SpendSummary>("/api/spend", 30_000);
  const [name, setName] = useState<SpendWindowName>("day");
  const [measure, setMeasure] = useState<SpendMeasure>("costUSD");
  const selected = data?.[name];
  const empty = selected !== undefined && selected.tokens === 0 && selected.costUSD === 0;
  return (
    <main className="min-h-0 overflow-y-auto p-4 pt-12 sm:p-8" aria-label="Spend">
      <div className="mx-auto grid max-w-3xl gap-6">
        <h1 className="text-2xl font-semibold">Spend</h1>
        <PlanLimitsRow />
        <div className="flex items-center justify-between gap-3">
          <Tabs value={name} onValueChange={(value) => setName(value as SpendWindowName)}>
            <TabsList aria-label="Time window">
              {SPEND_WINDOWS.map((item) => (
                <TabsTrigger key={item} value={item} aria-label={WINDOW_LABELS[item].long}>{WINDOW_LABELS[item].short}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Tabs value={measure} onValueChange={(value) => setMeasure(value as SpendMeasure)}>
            <TabsList aria-label="Measure">
              <TabsTrigger value="costUSD">Cost</TabsTrigger>
              <TabsTrigger value="tokens">Tokens</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {data && selected && (
          <>
            <div className="grid grid-cols-3 gap-3">
              <Stat label="Cost" value={cost(selected)} />
              <Stat label="Tokens" value={compactTokens(selected.tokens)} />
              <Stat label="Cache reads" value={compactTokens(selected.cached)} />
            </div>
            {empty ? (
              <p className="text-sm text-muted-foreground">Nothing was spent in this window.</p>
            ) : (
              <>
                <SpendChart window={selected} order={data.lifetime.models.map((model) => model.id)} measure={measure} />
                <SettingsGroup title="By model">
                  <Rows rows={selected.models.map((model) => ({ label: model.id, total: model, mono: true }))} />
                </SettingsGroup>
                <SettingsGroup title="By source">
                  <Rows rows={selected.sources.map((source) => ({ label: SOURCE_LABELS[source.source], total: source }))} />
                </SettingsGroup>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}

function cost(total: SpendTotal): string {
  return total.costUSD === 0 && total.tokens > 0 ? "—" : money(total.costUSD);
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function Rows({ rows }: { rows: { label: string; total: SpendTotal; mono?: boolean }[] }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_5rem_6rem_5rem] gap-x-4 gap-y-1 text-sm">
      <span className="text-muted-foreground">Name</span>
      <span className="text-right text-muted-foreground">Tokens</span>
      <span className="text-right text-muted-foreground">Cache reads</span>
      <span className="text-right text-muted-foreground">Cost</span>
      {rows.map(({ label, total, mono }) => (
        <span key={label} className="contents">
          <span className={mono ? "truncate font-mono text-xs leading-5" : "truncate"}>{label}</span>
          <span className="text-right tabular-nums">{compactTokens(total.tokens)}</span>
          <span className="text-right tabular-nums">{compactTokens(total.cached)}</span>
          <span className="text-right tabular-nums">{cost(total)}</span>
        </span>
      ))}
    </div>
  );
}
