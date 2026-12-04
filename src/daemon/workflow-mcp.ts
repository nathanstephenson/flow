import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type { McpConnection } from '../protocol/mcp.ts';
import type { JsonSchema, McpToolSnapshot } from '../protocol/workflows.ts';
import type { McpTool } from '../backend/mcp.ts';
import { validateMcpSchemas } from '../workflows/mcp.ts';

export function connectionIdentity(connection: McpConnection): string {
  // Headers join the hash only when there are some, so every identity recorded before headers
  // existed still matches and no saved MCP step needs reconfiguring.
  const config = connection.transport === 'stdio' ? [connection.id, connection.transport, connection.command, connection.args] : [connection.id, connection.transport, connection.url, connection.oauth, ...(Object.keys(connection.headers).length ? [connection.headers] : [])];
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}
export function snapshotTool(connection: McpConnection, tool: McpTool): McpToolSnapshot {
  const inputSchema = tool.definition.inputSchema as JsonSchema;
  const outputSchema = tool.definition.outputSchema as JsonSchema | undefined;
  validateMcpSchemas({ toolName: tool.definition.name, inputSchema, ...(outputSchema === undefined ? {} : { outputSchema }) });
  return { connectionId: connection.id, connectionName: connection.name, identity: connectionIdentity(connection), serverIdentity: tool.serverIdentity, toolName: tool.definition.name, inputSchema, ...(outputSchema === undefined ? {} : { outputSchema }) };
}
export function sameSchema(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(a, b);
}
function differences(a: unknown, b: unknown, path: string): string[] {
  if (sameSchema(a, b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return [path];
  const found = [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => differences((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`));
  return found.length ? found : [path];
}
export function toolDrift(tool: { serverIdentity: string; inputSchema: unknown; outputSchema?: unknown } | undefined, expected: McpToolSnapshot): string | undefined {
  if (!tool) return `${expected.toolName} is not offered by the server`;
  const fields = [...(tool.serverIdentity === expected.serverIdentity ? [] : ['serverIdentity']), ...differences(tool.inputSchema, expected.inputSchema, 'inputSchema'), ...differences(tool.outputSchema, expected.outputSchema, 'outputSchema')];
  return fields.length ? `${expected.toolName} differs at ${fields.slice(0, 5).join(', ')}${fields.length > 5 ? ` and ${fields.length - 5} more` : ''}` : undefined;
}
