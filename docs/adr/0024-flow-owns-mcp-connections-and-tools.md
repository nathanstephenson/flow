# 24. Flow owns MCP connections and tools

## Status

Accepted.

## Decision

Settings hold MCP Connections. Each has a stable ID, a display name, a local command or remote HTTP URL, and an `enabledByDefault` value that defaults to true. Only tools are supported. Flow does not load Pi extensions or Claude project MCP settings to supply these tools.

An Agent Session stores its selected connection IDs. Defaults apply only at creation. Revive preserves the IDs and reads the current definitions. Deleted definitions are ignored when creating or reviving an Agent Session; deletion does not change an open Backend Session. Existing Agent Sessions without stored selections receive none.

Each Backend Session owns its MCP clients and local processes. Workflow authoring separately owns temporary discovery clients without an Agent Session (ADR 0031); these list schemas but never call tools. The official MCP SDK supplies stdio and Streamable HTTP transports. Connection startup is asynchronous and bounded, so an unavailable service cannot stop an Agent Session from opening. Connection status is separate from the Presentation Transcript. Retry reconnects the selected definition snapshot, not newly edited Settings. Retry requires an Idle Agent Session without Subagents, Background Calls, or Workflow Steps in flight and refuses to interrupt an active MCP call. New model work waits for any Retry already in progress, within the limit below.

Pi receives ordinary custom tools and keeps extensions disabled. Claude receives Flow-owned SDK servers that forward tool calls to the same clients. Tool registration removes and re-adds these servers at the safe boundary before model work starts; replacing servers under the same IDs does not refresh the Claude SDK tool catalog. Subagents and Workflow Steps inherit those clients. Existing permission rules remain in force: Claude asks for ungranted tools; Pi parent turns and ordinary Subagents run tools without Flow Permission Prompts; Workflow Steps obey their configured permission mode.

OAuth uses one identity per connection and endpoint on the machine. Credentials are stored in a separate file with mode `0600`, never in Settings or Settings responses. Sign-in is available from Settings without an Agent Session. It uses the browser's Flow origin for the callback, five-minute single-use random state, PKCE, and the official SDK's authorization-server discovery and client registration. This also works through a forwarded port or reverse proxy that preserves the browser's Host header. The callback does not require the Flow cookie: OAuth returns from another site, where the Strict cookie is withheld. After state validation and token exchange, a same-origin page navigates back to the initiating Agent Session view, with the Settings open again if sign-in started there, and with a success or failure notice. Existing Backend Sessions still reconnect through Retry. Settings shows Sign out when credentials are saved. Sign-out clears the connection's saved tokens and client registration and cancels its pending sign-in; it does not revoke access at the provider or sign out of Flow. Changed endpoints cannot receive credentials from the old endpoint.

An HTTP connection can also carry custom request headers, for a server that wants a static token or a tenant identifier instead of OAuth. A header value is either a literal string or the name of a Secret. A Secret name keeps the value in the Secret file with mode `0600` and out of Settings responses; a literal value is stored in Settings and is readable by any client holding the token. A Secret-backed header value is always redacted from transcripts and Workflow Executions; a literal one is redacted only when its header name reads as a credential, because redaction is substring replacement and an innocuous value would corrupt unrelated output. A connection whose header names a missing Secret fails rather than connecting without it. Headers are sent before the OAuth token, so on a connection using both, OAuth owns `Authorization`.

## Amendment: readable connection IDs

A new connection gets an ID made from its name, for example `github` or `github-2`. The ID has a maximum of 20 characters. The ID does not change when the name changes. Existing IDs stay as they are, because Standing Authorisations and Agent Session selections use them. The web UI shows an MCP tool as `<connection name> › <tool>` and shows the full tool name in a tooltip.

## Amendment: a turn waits two seconds at most

A turn waits until every connection settles or two seconds have passed since the first turn began to wait. The connection keeps its own timeout. Connections that are ready are registered before the turn starts. The composer names the servers that Flow waits for, and a notice in the transcript names, once, the servers that the turn starts without.

A server that connects later is registered when the turn ends, before the next queued message, or at once when the Agent Session is Idle. Registration is not safe during a turn in any isolation mode, because each worker calls the same adapter. The Claude adapter removes all SDK servers and adds them again, which would fail calls in progress. The Pi adapter replaces the Pi session, which would abort the run.

Workflow Steps still wait for every connection. When a parent turn delays registration, Steps start with the late tools and do not wait for that turn. Direct MCP steps and Workflow authoring use their own clients and do not change.

## Consequences

Agent Session creation remains nonblocking. The first model prompt waits for discovery for a short time, and Workflow Steps wait until it ends. Failed connections remain visible with Retry rather than preventing unrelated work. Registration cannot overlap parent turns, Subagents or Background Calls, and Retry cannot overlap Workflow Steps either.

This keeps credential storage and tool lifetimes under Flow's control, at the cost of two small adapter bridges. OAuth servers must support dynamic public-client registration. Legacy HTTP+SSE transport, resources, and prompts are not included.
