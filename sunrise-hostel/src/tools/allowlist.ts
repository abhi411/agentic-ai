// Tool allow-lists, enforced in code. A specialist is only ever handed its own tools.
import { loadAllowlists } from "../config.js";

export interface McpToolInfo { name: string; description?: string; inputSchema: any }
export interface ToolDef { name: string; description: string; parameters: any }
export interface ToolSource { listTools(): Promise<McpToolInfo[]>; call(name: string, args: Record<string, unknown>): Promise<string> }
export class ToolAccessError extends Error {}

/** Params the app fills in itself. They are removed from the schema the model sees. */
export const HIDDEN_PARAMS = ["guest_id", "room", "confirmed"];
const STRIP = new Set(["$schema", "additionalProperties", "exclusiveMinimum", "exclusiveMaximum"]);

const clean = (n: any): any =>
  Array.isArray(n) ? n.map(clean)
  : n && typeof n === "object" ? Object.fromEntries(Object.entries(n).filter(([k]) => !STRIP.has(k)).map(([k, v]) => [k, clean(v)]))
  : n;

export function modelSchema(schema: any) {
  const s = clean(structuredClone(schema));
  for (const h of HIDDEN_PARAMS) delete s.properties?.[h];
  if (s.required) s.required = s.required.filter((r: string) => !HIDDEN_PARAMS.includes(r));
  return s;
}

export function filterByAllowlist(all: McpToolInfo[], allowed: string[]): McpToolInfo[] {
  const mine = all.filter((t) => allowed.includes(t.name));
  for (const n of allowed) if (!mine.some((t) => t.name === n)) throw new ToolAccessError(`Allow-listed tool "${n}" is not served by the MCP server.`);
  return mine;
}

export function assertToolAllowed(specialist: string, tool: string, lists = loadAllowlists()) {
  if (!(lists[specialist] ?? []).includes(tool))
    throw new ToolAccessError(`The ${specialist} specialist is not allowed to use tool "${tool}".`);
}

/** Load ONLY this specialist's tools from the MCP server. */
export async function loadSpecialistTools(source: ToolSource, specialist: string, lists = loadAllowlists()): Promise<ToolDef[]> {
  const allowed = lists[specialist];
  if (!allowed) throw new ToolAccessError(`Unknown specialist "${specialist}".`);
  return filterByAllowlist(await source.listTools(), allowed).map((t) => ({
    name: t.name, description: t.description ?? "", parameters: modelSchema(t.inputSchema),
  }));
}
