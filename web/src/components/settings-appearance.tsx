import { defaultFonts } from "../../../src/protocol/fonts.ts";
import { useHost } from "@/host.tsx";
import { FALLBACK_FONTS } from "@/fonts.ts";
import { familyNames } from "@/presentation/font-family.ts";
import { CommitInput, ResetButton, SettingsGroup, useSaveSettings } from "@/components/settings-parts.tsx";

/**
 * Appearance: the two typefaces.
 *
 * They exist as Settings because of a rendering failure with no other fix. A Powerline or Nerd Font
 * prompt draws its separators from the Private Use Area — U+E0B0, U+E0A0 — which no stock system
 * font carries, so a Shell renders them as tofu until it is told a font that has them. Bundling one
 * was the alternative and it is the worse trade: the right font is the one already installed on the
 * machine doing the reading, and only its owner knows which that is.
 *
 * Each field previews itself in the family it names, which is the only honest test of whether the
 * browser can resolve it — a name that resolves to nothing falls through to the next in the stack
 * silently, and a preview is how that becomes visible.
 */
export function AppearanceSettings() {
  const { config } = useHost();
  const { save } = useSaveSettings();

  const current = config.fonts ?? FALLBACK_FONTS;
  const defaults = defaultFonts();

  return (
    <SettingsGroup title="Typefaces">
      <FontField
        label="Interface"
        hint="Labels, transcript prose, buttons."
        value={current.chrome}
        fallback={defaults.chrome}
        onCommit={(chrome) => void save({ fonts: { chrome } }, "Interface typeface saved.")}
        preview="The quick brown fox"
      />

      <FontField
        label="Monospace"
        hint="The Shell terminal, Scopes, ids, counts."
        value={current.monospace}
        fallback={defaults.monospace}
        onCommit={(monospace) => void save({ fonts: { monospace } }, "Monospace typeface saved.")}
        // The glyphs this Setting exists for, written as escapes so they survive every editor and
        // diff on the way here. If they render as boxes, the named font is not installed where the
        // *browser* is running — a different machine from the Session Host's often enough to be
        // worth being able to see.
        preview={"~/code \ue0b0 \ue0a0 main \ue0b0 \u2714 1234567890"}
      />
    </SettingsGroup>
  );
}

function FontField({
  label,
  hint,
  value,
  fallback,
  onCommit,
  preview,
}: {
  label: string;
  hint: string;
  value: string;
  fallback: string;
  onCommit: (value: string) => void;
  preview: string;
}) {
  // Taken apart the same way the browser will take it apart, which is the point of showing it: a
  // stray quote or an unclosed one silently changes where the boundaries are (font-family.ts).
  const families = familyNames(value);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex flex-col">
          <span className="text-sm font-medium">{label}</span>
          <span className="text-xs text-muted-foreground">{hint}</span>
        </span>
        {value === fallback ? null : <ResetButton label="Use the default" onClick={() => onCommit(fallback)} />}
      </div>
      <CommitInput
        className="font-mono text-xs"
        aria-label={`${label} typeface`}
        value={value}
        onCommit={onCommit}
        spellCheck={false}
        autoComplete="off"
      />

      {/*
       * Painted in the saved value, so an unresolvable family shows as the fallback here. `style`
       * rather than a class because the value is arbitrary text: the CSSOM validates it and drops a
       * malformed one, which is the same protection `applyFonts` relies on.
       */}
      <p
        aria-hidden
        className="truncate rounded-md border bg-muted/40 px-2 py-1.5 text-sm"
        style={{ fontFamily: value }}
      >
        {preview}
      </p>
      <p className="text-xs text-muted-foreground">
        {families.length} famil{families.length === 1 ? "y" : "ies"}: {families.join(" → ") || "none"}
      </p>
    </div>
  );
}
