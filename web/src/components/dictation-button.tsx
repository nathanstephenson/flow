import { Loader2, Mic, MicOff } from "lucide-react";

import { useHost } from "@/host.tsx";
import { useDictation } from "@/dictation.ts";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

export function DictationButton({
  disabled,
  onStart,
  onText,
}: {
  disabled: boolean;
  onStart: () => void;
  onText: (text: string) => void;
}) {
  const { config } = useHost();
  const { available, state, toggle } = useDictation(config.dictation?.engine ?? "off", onText);
  if (!available) return null;

  const label = state === "recording" ? "Stop dictation" : state === "transcribing" ? "Transcribing…" : "Dictate";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-pressed={state === "recording"}
            disabled={disabled || state === "transcribing"}
            className={cn("corner-round rounded-full", state === "recording" && "text-destructive hover:text-destructive")}
            onClick={() => {
              if (state === "idle") onStart();
              toggle();
            }}
          />
        }
      >
        {state === "transcribing" ? <Loader2 className="animate-spin" aria-hidden /> : state === "recording" ? <MicOff aria-hidden /> : <Mic aria-hidden />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
