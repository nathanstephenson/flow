import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import type { McpConnection } from "../../../src/protocol/mcp.ts";
import { useHost } from "@/host.tsx";
import { InfoButton, SettingsGroup, useSaveSettings } from "./settings-parts.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { Input } from "./ui/input.tsx";
import { Switch } from "./ui/switch.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.tsx";
import { signInMcp } from "./mcp-actions.ts";
import { useWorkflowResource, workflowApi } from "./workflow-api.ts";
import { toast } from "./ui/toaster.tsx";
import { connectionId } from "@/presentation/mcp-id.ts";

type HeaderRow = { name: string; kind: "value" | "secret"; value: string };

export default function McpSettings() {
  const { config } = useHost();
  const { save, saving } = useSaveSettings();
  const secrets = useWorkflowResource<{ names: string[] }>("/api/secrets");
  const [signedIn, setSignedIn] = useState<string[]>();
  const [authRevision, setAuthRevision] = useState(0);
  const [authFailed, setAuthFailed] = useState(false);
  const [signingOut, setSigningOut] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    setSignedIn(undefined);
    setAuthFailed(false);
    void workflowApi<{ signedIn: string[] }>(
      "/api/mcp/auth", "GET", undefined, controller.signal,
    )
      .then((status) => {
        if (!controller.signal.aborted) setSignedIn(status.signedIn);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setAuthFailed(true);
          toast.error(String(error));
        }
      });
    return () => controller.abort();
  }, [config.mcp, authRevision]);
  const signOut = async (id: string) => {
    setSigningOut(id);
    try {
      await workflowApi(`/api/mcp/${id}/logout`, "POST");
      setSignedIn((current) => current?.filter((entry) => entry !== id));
      setAuthRevision((current) => current + 1);
      toast.info(
        "MCP signed out. Existing Agent Sessions can reconnect with Retry.",
      );
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSigningOut(undefined);
    }
  };
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const patchHeader = (index: number, patch: Partial<HeaderRow>) =>
    setHeaders((rows) =>
      rows.map((row, at) => (at === index ? { ...row, ...patch } : row)),
    );
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [target, setTarget] = useState("");
  const [args, setArgs] = useState("[]");
  const [oauth, setOauth] = useState(false);
  const [enabledByDefault, setEnabled] = useState(true);
  const add = () => {
    setEditing(undefined);
    setName("");
    setTarget("");
    setArgs("[]");
    setOauth(false);
    setHeaders([]);
    setEnabled(true);
    setOpen(true);
  };
  const connections = config.mcp ?? [];
  return (
    <SettingsGroup
      title="MCP connections"
      info={
        <>
              <p>Tools only. Changes apply when the next Backend Session opens.</p>
              <p>Local commands run on this machine with your access.</p>
              <p>OAuth uses one identity for each connection on this machine.</p>
        </>
      }
      action={
        <Button size="sm" variant="outline" onClick={add}>
          <Plus aria-hidden />
          Add
        </Button>
      }
    >
      {connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">No connections</p>
      ) : (
        <ul className="flex flex-col rounded-lg border">
          {connections.map((connection) => (
            <li
              key={connection.id}
              className="flex flex-wrap items-center gap-2 border-b px-3 py-2 last:border-b-0"
            >
              <span className="min-w-0 flex-1 text-sm">{connection.name}</span>
              <Switch
                aria-label={`Default for new Agent Sessions: ${connection.name}`}
                checked={connection.enabledByDefault}
                disabled={saving}
                onCheckedChange={(checked) =>
                  void save(
                    {
                      mcp: connections.map((entry) =>
                        entry.id === connection.id ? { ...entry, enabledByDefault: checked } : entry,
                      ),
                    },
                    "Connection saved",
                  )
                }
              />
              {connection.transport === "http" && connection.oauth && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    (!authFailed && signedIn === undefined) || signingOut !== undefined
                  }
                  onClick={() => {
                    if (authFailed) setAuthRevision((current) => current + 1);
                    else
                      void (signedIn?.includes(connection.id)
                        ? signOut(connection.id)
                        : signInMcp(connection.id));
                  }}
                >
                  {authFailed
                    ? "Retry sign-in status"
                    : signingOut === connection.id
                      ? "Signing out…"
                      : signedIn === undefined
                        ? "Checking sign-in…"
                        : signedIn.includes(connection.id) ? "Sign out" : "Sign in"}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditing(connection.id);
                  setName(connection.name);
                  setTransport(connection.transport);
                  setTarget(
                    connection.transport === "http"
                      ? connection.url
                      : connection.command,
                  );
                  setArgs(
                    connection.transport === "stdio"
                      ? JSON.stringify(connection.args)
                      : "[]",
                  );
                  setOauth(connection.transport === "http" && connection.oauth);
                  setHeaders(
                    connection.transport === "http"
                      ? Object.entries(connection.headers).map(
                          ([name, source]) =>
                            "secret" in source
                              ? { name, kind: "secret" as const, value: source.secret }
                              : { name, kind: "value" as const, value: source.value },
                        )
                      : [],
                  );
                  setEnabled(connection.enabledByDefault);
                  setOpen(true);
                }}
              >
                Edit
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={saving}
                onClick={() =>
                  void save(
                    {
                      mcp: connections.filter(
                        (entry) => entry.id !== connection.id,
                      ),
                    },
                    "Connection deleted",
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
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit connection" : "Add connection"}</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              let connection: McpConnection;
              const rows = headers.filter((row) => row.name.trim() && row.value);
              if (new Set(rows.map((row) => row.name.trim())).size !== rows.length) {
                toast.error("Header names must be unique");
                return;
              }
              const headerMap = Object.fromEntries(
                rows.map((row) => [
                  row.name.trim(),
                  row.kind === "secret"
                    ? { secret: row.value }
                    : { value: row.value },
                ]),
              );
              const common = {
                id: editing ?? connectionId(name, connections.map((connection) => connection.id)),
                name,
                enabledByDefault,
              };
              try {
                const parsed: unknown = transport === "stdio" ? JSON.parse(args) : [];
                if (
                  !Array.isArray(parsed) ||
                  parsed.some((value) => typeof value !== "string")
                )
                  throw new Error();
                connection =
                  transport === "http"
                    ? { ...common, transport, url: target, oauth, headers: headerMap }
                    : {
                        ...common,
                        transport,
                        command: target,
                        args: parsed as string[],
                      };
              } catch {
                toast.error("Arguments must be a JSON array of strings");
                return;
              }
              void save(
                {
                  mcp: [
                    ...connections.filter((entry) => entry.id !== editing),
                    connection,
                  ],
                },
                "Connection saved",
              ).then((saved) => {
                if (saved) setOpen(false);
              });
            }}
          >
            <label className="grid gap-1 text-sm">
              Name
              <Input
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <Select
              value={transport}
              onValueChange={(value) => {
                if (value === "stdio" || value === "http") setTransport(value);
              }}
            >
              <SelectTrigger aria-label="Transport">
                <SelectValue>{() => transport === "stdio" ? "Local command" : "Remote HTTP"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stdio">Local command</SelectItem>
                <SelectItem value="http">Remote HTTP</SelectItem>
              </SelectContent>
            </Select>
            <label className="grid gap-1 text-sm">
              {transport === "http" ? "URL" : "Command"}
              <Input
                required
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              />
            </label>
            {transport === "stdio" ? (
              <label className="grid gap-1 text-sm">
                Arguments (JSON array)
                <Input
                  value={args}
                  onChange={(event) => setArgs(event.target.value)}
                />
              </label>
            ) : (
              <>
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={oauth} onCheckedChange={setOauth} />
                  Use OAuth
                </label>
                <div className="grid gap-2">
                  <span className="flex items-center gap-1 text-sm">
                    Headers
                    <InfoButton label="Headers">
                      <p>A secret keeps the value on this machine.</p>
                      <p>A literal value is stored in the Settings file. Anything signed in to Flow can read it.</p>
                    </InfoButton>
                  </span>
                  {oauth &&
                    headers.some(
                      (row) => row.name.trim().toLowerCase() === "authorization",
                    ) && (
                      <p className="text-muted-foreground text-xs">
                        OAuth is on, so its token replaces the Authorization header.
                      </p>
                    )}
                  {headers.map((row, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: rows have no stable identity while being typed
                    <div key={index} className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label="Header name"
                        placeholder="Header name"
                        className="min-w-32 flex-1"
                        value={row.name}
                        onChange={(event) =>
                          patchHeader(index, { name: event.target.value })
                        }
                      />
                      <Select
                        value={row.kind}
                        onValueChange={(value) => {
                          if (value === "value" || value === "secret")
                            patchHeader(index, { kind: value, value: "" });
                        }}
                      >
                        <SelectTrigger aria-label="Header source" className="w-36">
                          <SelectValue>
                            {() => (row.kind === "secret" ? "Secret" : "Value")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="secret">Secret</SelectItem>
                          <SelectItem value="value">Value</SelectItem>
                        </SelectContent>
                      </Select>
                      {row.kind === "secret" ? (
                        <Select
                          value={row.value}
                          onValueChange={(value) =>
                            patchHeader(index, { value: value ?? "" })
                          }
                        >
                          <SelectTrigger
                            aria-label="Header secret"
                            className="min-w-32 flex-1"
                          >
                            <SelectValue>
                              {() => row.value || "Choose a secret"}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {secrets.data?.names.map((name) => (
                              <SelectItem key={name} value={name}>
                                {name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          aria-label="Header value"
                          placeholder="Value"
                          className="min-w-32 flex-1"
                          value={row.value}
                          onChange={(event) =>
                            patchHeader(index, { value: event.target.value })
                          }
                        />
                      )}
                      <Button
                        size="sm"
                        variant="destructive"
                        type="button"
                        onClick={() =>
                          setHeaders((rows) =>
                            rows.filter((_, at) => at !== index),
                          )
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    className="justify-self-start"
                    onClick={() =>
                      setHeaders((rows) => [
                        ...rows,
                        { name: "", kind: "secret", value: "" },
                      ])
                    }
                  >
                    Add header
                  </Button>
                </div>
              </>
            )}
            <DialogFooter>
              <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" disabled={saving} type="submit">
                {editing ? "Save" : "Add connection"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsGroup>
  );
}
