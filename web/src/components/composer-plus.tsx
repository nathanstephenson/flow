import { ImagePlus, Plus } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

export function ComposerPlus({ attachments, extras, changed, onFiles }: {
  attachments: boolean;
  extras: ReactNode;
  changed: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  if (!attachments && !extras) return null;

  const picker = (
    <input
      ref={input}
      type="file"
      accept="image/*"
      multiple
      hidden
      onChange={(event) => {
        const files = [...(event.target.files ?? [])];
        event.target.value = "";
        if (files.length > 0) onFiles(files);
      }}
    />
  );
  const button = { type: "button", variant: "ghost", size: "icon", className: "corner-round relative ml-2 shrink-0 rounded-full" } as const;

  if (!extras) {
    return (
      <>
        {picker}
        <Tooltip>
          <TooltipTrigger render={<Button {...button} aria-label="Attach image" onClick={() => input.current?.click()} />}>
            <Plus aria-hidden />
          </TooltipTrigger>
          <TooltipContent>Attach image</TooltipContent>
        </Tooltip>
      </>
    );
  }

  return (
    <>
      {picker}
      <Popover>
        <PopoverTrigger render={<Button {...button} aria-label="More options" />}>
          <Plus aria-hidden />
          {changed ? <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" /> : null}
        </PopoverTrigger>
        <PopoverContent align="start" className="grid w-80 gap-1 p-1">
          {attachments ? (
            <Button type="button" variant="ghost" size="sm" className="justify-start" onClick={() => input.current?.click()}>
              <ImagePlus aria-hidden />
              Attach image
            </Button>
          ) : null}
          {extras}
        </PopoverContent>
      </Popover>
    </>
  );
}
