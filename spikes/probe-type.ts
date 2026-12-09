/**
 * Print the real shape of any type from an installed SDK, using the TypeScript API.
 *
 * `tsc` only prints the first member of a large union, and node_modules is not always readable, so
 * this is how the SDK event unions and option bags in this repo were verified rather than guessed.
 *
 *   node --experimental-strip-types spikes/probe-type.ts '<type expression>' [propertyFilterRegex]
 *
 * Both SDKs are in scope as `pi` and `claude`, so a type expression can name either:
 *
 *   … 'pi.AgentSessionEvent' 'compact'
 *   … 'claude.Query'
 *   … 'Extract<claude.SDKMessage, {subtype:"compact_boundary"}>'
 */
import { API, ModuleKind, ModuleResolutionKind, ScriptTarget, SymbolFlags, type Type } from "typescript/sync";
import { isVariableStatement } from "typescript/ast";
import { writeFileSync } from "node:fs";

const entry = new URL("./.union-probe.ts", import.meta.url).pathname;
const target = process.argv[2] ?? "AgentSessionEvent";
const filter = process.argv[3];
writeFileSync(
  entry,
  [
    `import type * as pi from "@earendil-works/pi-coding-agent";`,
    `import type * as claude from "@anthropic-ai/claude-agent-sdk";`,
    `export declare const probe: ${target};`,
    ``,
  ].join("\n"),
);

const api = new API();
const snapshot = api.createSnapshot({
  createPrograms: [{
    rootFiles: [entry],
    compilerOptions: {
      strict: true,
      module: ModuleKind.NodeNext,
      moduleResolution: ModuleResolutionKind.NodeNext,
      target: ScriptTarget.ES2023,
      skipLibCheck: true,
      noEmit: true,
    },
  }],
});
const program = snapshot.operation.createdPrograms[0];
const checker = snapshot.getProject(program.id)!.checker;
const source = program.getSourceFile(entry);
if (!source) throw new Error("probe source missing");

let probeType: Type | undefined;
source.forEachChild((node) => {
  if (isVariableStatement(node)) {
    const declaration = node.declarationList.declarations[0];
    if (declaration) probeType = checker.getTypeAtLocation(declaration);
  }
});
if (!probeType) throw new Error("probe type missing");

const members = probeType.isUnionType() ? probeType.getTypes() : [probeType];
console.log(`${target} -> ${members.length} member(s)\n`);

for (const member of members) {
  const tag = checker.getPropertyOfType(member, "type");
  const tagType = tag ? checker.typeToString(checker.getTypeOfSymbol(tag)) : "?";
  const fields = checker
    .getPropertiesOfType(member)
    .filter((symbol) => symbol.name !== "type")
    .filter((symbol) => !filter || new RegExp(filter, "i").test(symbol.name))
    .map((symbol) => {
      const optional = (symbol.flags & SymbolFlags.Optional) !== 0 ? "?" : "";
      return `${symbol.name}${optional}: ${checker.typeToString(checker.getTypeOfSymbol(symbol))}`;
    });
  console.log(`${tagType}`);
  for (const field of fields) console.log(`    ${field}`);
}
api.close();
