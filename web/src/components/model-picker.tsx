import type { Capabilities, EffortLevel, ModelInfo } from "../../../src/protocol/events.ts";
import { effortCapability, modelChoicesOf, type ModelChoice } from "@client/model-choices.ts";
import { Button } from "@/components/ui/button.tsx";
import { QUIET_TRIGGER } from "@/lib/quiet-trigger.ts";
import { cn } from "@/lib/utils.ts";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox.tsx";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";

/**
 * Which model is in force, and how to change it.
 *
 * Two controls behind one threshold, because the two backends are genuinely different: Claude
 * reports a handful of models and the pi backend "can offer hundreds". Under thirty choices a Select
 * is the better control — it type-to-filters for free and it is the accessible path we did not have
 * to build — and above it a Combobox with a filter input is the only usable one. Six lines of hedge
 * beats picking one and being wrong for half the users.
 */
const COMBOBOX_THRESHOLD = 30;

/*
 * All three triggers wear `QUIET_TRIGGER`, because all three sit in the composer's bottom strip
 * beside the branch and the Conversation Context meter — a row of readings, not a row of pills. The
 * Combobox's Button becomes `ghost` for the same reason: `outline` draws a border the strip does not
 * want, and `ghost`'s hover surface is cancelled by the shared class.
 */

/** Above this many *filtered* matches the list stops mounting rows and says so. */
const RENDER_LIMIT = 100;

export type ModelPickerProps = {
  /**
   * The models on offer.
   *
   * A bare list rather than `Capabilities`, because there are now two ways one arrives: on
   * `session_started` for an Agent Session that exists, and from `GET /api/models` for the New Agent
   * Session view, which has no session to read (ADR 0020). Only `.models` was ever used.
   */
  models: readonly ModelInfo[] | undefined;
  model: ModelInfo | undefined;
  disabled?: boolean | undefined;
  /**
   * Set where this sits in the composer's bottom strip, which is a row of readings rather than a row
   * of controls. The New Agent Session view leaves it off: there the picker is a form field somebody
   * is meant to notice, and inheriting the quiet styling would hide the control the page is built
   * around.
   */
  quiet?: boolean | undefined;
  /** Every backend's models, from `backendModelChoices`; picking one also picks its backend. */
  choices?: ModelChoice[] | undefined;
  backend?: string | undefined;
  onSelect: (modelId: string, backend?: string) => void;
};

export function ModelPicker(props: ModelPickerProps) {
  const choices = props.choices ?? modelChoicesOf(props.models);
  // A backend that reports no models has no picker, the same rule Effort follows.
  if (choices.length === 0) return null;
  return choices.length <= COMBOBOX_THRESHOLD ? <ModelSelect {...props} choices={choices} /> : <ModelCombobox {...props} choices={choices} />;
}

type WithChoices = Omit<ModelPickerProps, "choices"> & { choices: ModelChoice[] };

const keyOf = (choice: ModelChoice): string => choice.backend === undefined ? choice.model.id : `${choice.backend}/${choice.model.id}`;

const selectedOf = ({ choices, model, backend }: WithChoices): ModelChoice | null =>
  choices.find((choice) => !choice.problem && choice.model.id === model?.id && choice.backend === backend) ?? null;

function ModelSelect(props: WithChoices) {
  const { choices, model, backend, disabled, quiet, onSelect } = props;
  const selected = selectedOf(props);
  return (
    <Select
      value={selected ? keyOf(selected) : null}
      disabled={disabled}
      onValueChange={(value) => {
        const choice = choices.find((candidate) => keyOf(candidate) === value);
        if (choice) onSelect(choice.model.id, choice.backend);
      }}
    >
      <SelectTrigger aria-label="Model" size="sm" className={cn("min-w-0 max-w-full", quiet && QUIET_TRIGGER)}>
        <SelectValue className="min-w-0">{() => <span className="truncate">{modelLabel(model, backend)}</span>}</SelectValue>
      </SelectTrigger>
      <SelectContent className="w-auto min-w-(--anchor-width)">
        {groupByProvider(choices).map((group) => (
          <SelectGroup key={group.provider}>
            <SelectLabel>{group.provider}</SelectLabel>
            {group.items.map((choice) => (
              <SelectItem key={keyOf(choice)} value={keyOf(choice)} disabled={!!choice.problem} title={choice.problem}>
                {modelLabel(choice.model)}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Base UI's Combobox, fed the provider groups `modelChoices()` already produces.
 *
 * `Group`/`GroupLabel`/`Collection` map one-to-one onto that output, which is why there is no `cmdk`
 * here and no Popover+Command scaffolding: the grouping, the filtering and the empty state are all
 * parts of the component.
 */
function ModelCombobox(props: WithChoices) {
  const { choices, model, backend, disabled, quiet, onSelect } = props;
  const groups = groupByProvider(choices);
  // The value is the choice object rather than the id, because the items *are* choice objects — and
  // the model in force arrives from the stream as a fresh ModelInfo, so identity comparison would
  // never match. Comparing on the key is what puts the check mark on the right row.
  const selected = selectedOf(props);

  return (
    <Combobox
      items={groups}
      limit={RENDER_LIMIT}
      disabled={disabled}
      value={selected}
      isItemEqualToValue={(left: ModelChoice, right: ModelChoice) => keyOf(left) === keyOf(right)}
      itemToStringLabel={(choice: ModelChoice) => modelLabel(choice.model)}
      itemToStringValue={keyOf}
      onValueChange={(value) => {
        const choice = value as ModelChoice | null;
        if (choice && !choice.problem) onSelect(choice.model.id, choice.backend);
      }}
    >
      {/*
       * Upstream's ComboboxTrigger carries no chrome of its own — it is styled for the icon-button
       * slot inside ComboboxInput's InputGroup — so a standalone closed trigger has to be given a
       * Button to render as, or the two halves of this one control (Select under thirty choices,
       * Combobox over) would not look like the same control.
       */}
      <ComboboxTrigger
        aria-label="Model"
        render={
          quiet ? (
            <Button variant="ghost" size="sm" className={cn(QUIET_TRIGGER, "min-w-0 max-w-full")} />
          ) : (
            <Button variant="outline" className="w-full justify-between font-normal" />
          )
        }
      >
        <span className="min-w-0 truncate">
          <ComboboxValue>{(choice: ModelChoice | null) => modelLabel(choice?.model ?? model, backend)}</ComboboxValue>
        </span>
      </ComboboxTrigger>
      <ComboboxContent>
        {/*
         * `showTrigger={false}` matters: left at its default, ComboboxInput renders a second
         * ComboboxTrigger inside the popup, which mounts later than the real one above and so
         * becomes what Base UI anchors to. The popup then measures a 28px icon button inside itself,
         * `--anchor-width` collapses, and it lands in the corner of the viewport at that width.
         */}
        <ComboboxInput showTrigger={false} placeholder={`Filter ${choices.length} models`} />
        <ComboboxList>
          {(group: ProviderGroup) => (
            <ComboboxGroup key={group.provider} items={group.items}>
              <ComboboxLabel>{group.provider}</ComboboxLabel>
              <ComboboxCollection>
                {(choice: ModelChoice) => (
                  <ComboboxItem key={keyOf(choice)} value={choice} disabled={!!choice.problem} title={choice.problem}>
                    {modelLabel(choice.model)}
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
        <ComboboxEmpty>No model matches.</ComboboxEmpty>
        {choices.length > RENDER_LIMIT ? (
          <p className="border-t px-2 py-1.5 text-xs text-muted-foreground">
            Showing at most {RENDER_LIMIT} matches — keep typing.
          </p>
        ) : null}
      </ComboboxContent>
    </Combobox>
  );
}

/**
 * The Effort control, which is absent rather than disabled when the model in force has no Effort
 * levels — Claude's haiku reports none, and a permanently greyed control that cannot ever be used
 * teaches nothing except that the UI knows about a setting you cannot have.
 */
export function EffortPicker({
  capabilities,
  model,
  effort,
  disabled,
  unavailableReason,
  onSelect,
}: {
  capabilities: Capabilities | undefined;
  model: ModelInfo | undefined;
  effort: EffortLevel | undefined;
  disabled?: boolean | undefined;
  unavailableReason?: string | undefined;
  onSelect: (effort: EffortLevel) => void;
}) {
  const capability = effortCapability(capabilities, model);
  if (capability.status === "none" && !unavailableReason) return null;
  const levels: EffortLevel[] = capability.levels;
  const unavailable = unavailableReason ?? (capability.status === "unknown" ? capability.reason : undefined);

  return (
    <Select
      value={effort && levels.includes(effort) ? effort : null}
      disabled={disabled || !!unavailable}
      onValueChange={(value) => {
        if (typeof value === "string") onSelect(value as EffortLevel);
      }}
    >
      <SelectTrigger aria-label="Effort" size="sm" className={QUIET_TRIGGER} title={unavailable}>
        {/*
          * "default" rather than the control's own name, which is what it used to show.
          *
          * Unset here does not mean the turn will think at no effort — it means the backend never
          * told us, and it is running at whatever it chose. pi says so from the moment it starts;
          * Claude reports its level only in the init message that comes with the first turn, so on a
          * fresh Claude session this stands until you send something, and then fills itself in.
          */}
        <SelectValue placeholder={unavailable ? "effort unavailable" : "default"}>
          {() => unavailable ? "effort unavailable" : effort ?? "default"}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {levels.map((level) => (
          <SelectItem key={level} value={level}>
            {level}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type ProviderGroup = { provider: string; items: ModelChoice[] };

/**
 * `modelChoices()` returns a flat list already sorted by provider, so the grouping is a fold rather
 * than a sort. The flat shape stays shared and the grouping stays local.
 */
function groupByProvider(choices: ModelChoice[]): ProviderGroup[] {
  const groups: ProviderGroup[] = [];
  for (const choice of choices) {
    const last = groups[groups.length - 1];
    if (last && last.provider === choice.provider) last.items.push(choice);
    else groups.push({ provider: choice.provider, items: [choice] });
  }
  return groups;
}

function modelLabel(model: ModelInfo | undefined, backend?: string): string {
  return model?.label ?? model?.id ?? backend ?? "model";
}
