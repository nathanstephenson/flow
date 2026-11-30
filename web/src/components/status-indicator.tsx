import { useId, useLayoutEffect, useRef, useState } from "react";
import type { SessionStatus } from "../../../src/protocol/commands.ts";
import { cornerPath } from "@/lib/squircle.ts";
import { cn } from "@/lib/utils.ts";

/** Native status hues shared by dots, rail edges and selected rail flow.
 * Background work lifts only Idle to Running's hue, never Awaiting or a stopped Lifecycle.
 * Dormant is grey because an edge cannot carry the dot's hollow/filled distinction.
 * Ended retains the native error red; Settled is a quieter muted indicator.
 */
const STATUS_COLOR: Record<SessionStatus, string> = {
  running: "var(--status-active)",
  idle: "var(--foreground)",
  awaiting: "var(--status-awaiting)",
  dormant: "var(--muted-foreground)",
  settled: "color-mix(in srgb, var(--muted-foreground) 55%, transparent)",
  ended: "var(--destructive)",
};

export function statusIndicatorColor(status: SessionStatus, working = false): string {
  return STATUS_COLOR[status === "idle" && working ? "running" : status];
}

/**
 * Filled means a Backend Session is attached. Hollow means nothing is running (ADR 0003).
 *
 * The three filled states are exactly the derived activities, which is the same cut the Session
 * Host draws between a Lifecycle it stores and an activity it works out.
 */
function isAttached(status: SessionStatus): boolean {
  return status === "running" || status === "idle" || status === "awaiting";
}

export function StatusDot({
  status,
  working,
  className,
}: {
  status: SessionStatus;
  working?: boolean | undefined;
  className?: string | undefined;
}) {
  return (
    <span
      aria-hidden
      style={{ color: statusIndicatorColor(status, working) }}
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        isAttached(status) ? "bg-current" : "border-[1.5px] border-current",
        className,
      )}
    />
  );
}

export function ComposerActivity({ status }: { status: SessionStatus }) {
  if (status !== "running" && status !== "awaiting") return null;
  return <ComposerActivityOutline status={status} />;
}

function ComposerActivityOutline({ status }: { status: SessionStatus }) {
  const id = useId();
  const maskId = `${id}-mask`;
  const glowId = `${id}-glow`;
  const svg = useRef<SVGSVGElement>(null);
  const [paths, setPaths] = useState({ cutout: "", shape: "" });

  useLayoutEffect(() => {
    const element = svg.current!;
    const exponent = CSS.supports("corner-shape", "squircle") ? 4 : 2;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      const radius = parseFloat(getComputedStyle(element.parentElement!).borderTopLeftRadius);
      setPaths({
        cutout: cornerPath(0, 0, width, height, radius, exponent),
        shape: cornerPath(1, 1, width - 2, height - 2, radius, exponent),
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <svg ref={svg} className="composer-activity" data-status={status} aria-hidden>
      <defs>
        {/* WebKit can skip CSS blur() on SVG. Use an SVG filter with room for the soft edge. */}
        <filter id={glowId} filterUnits="userSpaceOnUse" x="-50%" y="-50%" width="200%" height="200%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="-50%" y="-50%" width="200%" height="200%">
          <rect x="-50%" y="-50%" width="200%" height="200%" fill="white" />
          <path d={paths.cutout} fill="black" />
        </mask>
      </defs>
      {/* Keep filter and mask on the same shape: an ancestor mask clips the blur's overflow in
          WebKit. The mask still removes all glow from inside the Composer. */}
      <path className="composer-activity-shape composer-activity-glow" d={paths.shape} pathLength="100"
        filter={`url(#${glowId})`} mask={`url(#${maskId})`} />
      <path className="composer-activity-shape composer-activity-outline" d={paths.shape} pathLength="100" />
    </svg>
  );
}
