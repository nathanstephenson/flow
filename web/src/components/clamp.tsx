import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

/**
 * Long content, cut to `collapsed` height with a fade and a button to show the rest. The content
 * stays in the DOM either way, so find-in-page still reaches it; only the box is shorter.
 */
export function Clamp({
  collapsed,
  expanded,
  more,
  className,
  children,
}: {
  collapsed: string;
  expanded?: string;
  more: string;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const [all, setAll] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div
        ref={box}
        className={cn(
          className,
          all ? expanded : [collapsed, "overflow-hidden"],
          overflows && !all && "[mask-image:linear-gradient(to_bottom,black_60%,transparent)]",
        )}
      >
        {children}
      </div>
      {overflows || all ? (
        <Button variant="ghost" size="xs" className="-ml-2 text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show less" : more}
        </Button>
      ) : null}
    </>
  );
}
