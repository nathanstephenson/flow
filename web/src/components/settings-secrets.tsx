import { useState } from "react";
import { Plus } from "lucide-react";
import { workflowApi, useWorkflowResource } from "./workflow-api.ts";
import { SettingsGroup } from "./settings-parts.tsx";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { toast } from "./ui/toaster.tsx";

export default function SecretsSettings() {
  const { data, error } = useWorkflowResource<{ names: string[] }>(
    "/api/secrets",
  );
  const [open, setOpen] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const edit = (secret?: string) => {
    setReplacing(secret !== undefined);
    setName(secret ?? "");
    setValue("");
    setOpen(true);
  };
  const act = async (fn: () => Promise<unknown>, announced: string) => {
    try {
      await fn();
      toast.info(announced);
      return true;
    } catch (e) {
      toast.error(String(e));
      return false;
    }
  };
  return (
    <SettingsGroup
      title="Secrets"
      info={
        <>
              <p>Values are write-only. References resolve when a step executes.</p>
              <p>Output redaction cannot stop code from showing a secret.</p>
        </>
      }
      action={
        <Button size="sm" variant="outline" onClick={() => edit()}>
          <Plus aria-hidden />
          Add
        </Button>
      }
    >
      {error && (
        <p className="text-xs text-muted-foreground" role="status">
          {error}
        </p>
      )}
      {data?.names.length === 0 ? (
        <p className="text-sm text-muted-foreground">No secrets</p>
      ) : (
        <ul className="flex flex-col rounded-lg border">
          {data?.names.map((n) => (
            <li key={n} className="flex items-center gap-2 border-b px-3 py-2 last:border-b-0">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {n}
              </span>
              <Button size="sm" variant="outline" onClick={() => edit(n)}>
                Replace
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() =>
                  void act(
                    () => workflowApi(`/api/secrets/${encodeURIComponent(n)}`, "DELETE"),
                    "Secret deleted",
                  )
                }
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{replacing ? "Replace secret" : "Add secret"}</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void act(
                () => workflowApi(`/api/secrets/${encodeURIComponent(name)}`, "PUT", { value }),
                "Secret saved",
              ).then((saved) => {
                if (saved) setOpen(false);
              });
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium">Name</span>
              <Input
                autoComplete="off"
                required
                readOnly={replacing}
                pattern="[A-Za-z_][A-Za-z0-9_-]*"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium">Value</span>
              <Input
                type="password"
                autoComplete="new-password"
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            <DialogFooter>
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsGroup>
  );
}
