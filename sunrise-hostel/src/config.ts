// Config is re-read on every request, so you can edit config/*.json while the app runs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readCfg = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, "config", f), "utf8"));

export interface Limits {
  default_max_model_calls: number;
  default_max_tool_calls: number;
  max_model_calls: Record<string, number>;   // per agent, per request
  max_tool_calls: Record<string, number>;    // per tool (specialists included), per request
}
export const loadLimits = () => readCfg<Limits>("limits.json");
export const loadAllowlists = () => readCfg<Record<string, string[]>>("allowlists.json");
export const loadApprovalTools = () => new Set(readCfg<{ require_approval: string[] }>("approval.json").require_approval);
