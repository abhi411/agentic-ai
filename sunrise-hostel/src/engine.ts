// The agent engine. One generic loop (AgentRun) runs the orchestrator AND the specialists, and a
// specialist is just another tool. Approval works by SUSPENDING: a gated tool returns a "not done"
// Step carrying a resume function; every enclosing loop stores that and returns it upward, so the
// whole conversation pauses. resume(decision) later continues exactly where it stopped, without
// re-running any model call.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import type { Limits } from "./config.js";
import { assertToolAllowed, type ToolDef, type ToolSource } from "./tools/allowlist.js";

export interface AppContext { guestId: string; room: string }       // set by the app at login, never by the model
export type Decision = "approve" | "reject";
export interface ApprovalRequest { agent: string; tool: string; proposal: any }
export type Step = { done: true; content: string } | { done: false; approval: ApprovalRequest; resume: (d: Decision) => Promise<Step> };
export interface AgentTool { def: ToolDef; execute(args: Record<string, any>): Promise<Step> }
export type Chat = { invoke(messages: BaseMessage[], options?: { signal?: AbortSignal }): Promise<AIMessage> };
const MODEL_TIMEOUT_MS = Number(process.env.MODEL_TIMEOUT_MS ?? 45000);
export type ChatFactory = (tools: ToolDef[]) => Chat;
export interface Budget { model: Record<string, number>; tool: Record<string, number>; executed: string[] }
export class LimitError extends Error {}
export interface RunEnv { ctx: AppContext; budget: Budget; trace: Trace; limits: Limits; approvalTools: Set<string>; makeChat: ChatFactory; now: string }

export const done = (content: string): Step => ({ done: true, content });
const safeJson = (s: string): any => { try { return JSON.parse(s); } catch { return null; } };
const textOf = (m: AIMessage): string => typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? "").join("") : "";

// ---------- trace ----------
const cut = (s: unknown, n = 220) => { const t = typeof s === "string" ? s : JSON.stringify(s); return t.length > n ? t.slice(0, n) + "…" : t; };
export function formatEvent(e: Record<string, any>): string {
  switch (e.type) {
    case "user": return `USER: ${e.text}`;
    case "model_call": return `[${e.agent}] model call #${e.n}`;
    case "tool_call": return `[${e.agent}] -> ${e.tool} ${cut(e.args)}`;
    case "tool_result": return `[${e.agent}] <- ${e.tool}: ${cut(e.result)}`;
    case "tool_blocked": return `[${e.agent}] BLOCKED tool ${e.tool}: ${e.reason}`;
    case "approval_requested": return `[${e.agent}] APPROVAL REQUESTED for ${e.tool}: ${cut(e.proposal)}`;
    case "approval_decision": return `[${e.agent}] APPROVAL DECISION for ${e.tool}: ${e.decision}`;
    case "model_done": return `[${e.agent}] model replied in ${e.ms}ms: ${e.calls.length ? "calls " + e.calls.join(", ") : "final answer"}`;
    case "model_error": return `[${e.agent}] MODEL ERROR after ${e.ms}ms: ${e.message}`;
    case "error": return `ERROR: ${e.message}`;
    case "limit_hit": return `LIMIT HIT: ${e.message}`;
    case "final": return `FINAL: ${cut(e.text, 400)}`;
    default: return cut(e);
  }
}
export class Trace {
  events: Record<string, any>[] = [];
  constructor(private file: string | null = null) { if (file) fs.mkdirSync(path.dirname(file), { recursive: true }); }
  log(type: string, data: Record<string, unknown> = {}) {
    const e = { t: new Date().toISOString(), type, ...data };
    this.events.push(e);
    if (this.file) fs.appendFileSync(this.file, JSON.stringify(e) + "\n");
    if (process.env.TRACE_CONSOLE === "1") console.error(formatEvent(e));
  }
  lines(from = 0) { return this.events.slice(from).map(formatEvent); }
}

// ---------- the generic agent loop ----------
export class AgentRun {
  private messages: BaseMessage[];
  private queue: { id: string; name: string; args: any }[] = [];
  private pending?: { call: { id: string; name: string }; resume: (d: Decision) => Promise<Step> };
  private chat: Chat;
  private tools: Map<string, AgentTool>;

  constructor(private cfg: { name: string; system: string; tools: AgentTool[] }, history: BaseMessage[], private env: RunEnv) {
    this.messages = [new SystemMessage(cfg.system), ...history];
    this.tools = new Map(cfg.tools.map((t) => [t.def.name, t]));
    this.chat = env.makeChat(cfg.tools.map((t) => t.def));
  }

  /** Cap check + count. Throws LimitError, which stops the whole request with a clear message. */
  private bump(kind: "model" | "tool", key: string, max: number, what: string) {
    const used = this.env.budget[kind][key] ?? 0;
    if (used >= max) {
      const message = `${what} reached its limit of ${max} per request.`;
      this.env.trace.log("limit_hit", { agent: this.cfg.name, kind, key, message });
      throw new LimitError(message);
    }
    return (this.env.budget[kind][key] = used + 1);
  }

  private suspended(step: Extract<Step, { done: false }>, call: { id: string; name: string }): Step {
    this.pending = { call, resume: step.resume };
    return { done: false, approval: step.approval, resume: (d) => this.resume(d) };
  }
  private finishCall(call: { id: string; name: string }, content: string) {
    this.queue.shift();
    this.messages.push(new ToolMessage({ content, tool_call_id: call.id, name: call.name }));
  }

  async run(): Promise<Step> {
    const { name } = this.cfg, { limits, trace } = this.env;
    for (;;) {
      while (this.queue.length) {
        const call = this.queue[0];
        const step = await this.execTool(call);
        if (!step.done) return this.suspended(step, call);
        this.finishCall(call, step.content);
      }
      const maxModel = limits.max_model_calls[name] ?? limits.default_max_model_calls;
      const n = this.bump("model", name, maxModel, `The ${name} agent's model-call count`);
      trace.log("model_call", { agent: name, n });
      const t0 = Date.now();
      let ai: AIMessage;
      try {
        ai = await this.chat.invoke(this.messages, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
      } catch (e: any) {
        const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
        const message = timedOut ? `Gemini did not answer within ${MODEL_TIMEOUT_MS / 1000}s (check network, API key and model name)` : String(e?.message ?? e).slice(0, 400);
        trace.log("model_error", { agent: name, ms: Date.now() - t0, message });
        throw new Error(`model call failed for the ${name} agent: ${message}`);
      }
      ai.tool_calls = (ai.tool_calls ?? []).map((c: any) => ({ ...c, id: c.id ?? randomUUID(), args: c.args ?? {} }));
      trace.log("model_done", { agent: name, ms: Date.now() - t0, calls: ai.tool_calls.map((c: any) => c.name) });
      this.messages.push(ai);
      if (!ai.tool_calls.length) return done(textOf(ai).trim() || "(The assistant returned no text.)");
      this.queue = ai.tool_calls.map((c: any) => ({ id: c.id, name: c.name, args: c.args }));
    }
  }

  async resume(d: Decision): Promise<Step> {
    const p = this.pending;
    if (!p) throw new Error(`${this.cfg.name}: nothing to resume`);
    this.pending = undefined;
    const step = await p.resume(d);
    if (!step.done) return this.suspended(step, p.call);
    this.finishCall(p.call, step.content);
    return this.run();
  }

  private async execTool(call: { id: string; name: string; args: any }): Promise<Step> {
    const { name } = this.cfg, { limits, trace } = this.env;
    const tool = this.tools.get(call.name);
    if (!tool) {   // the model asked for a tool this agent does not have
      trace.log("tool_blocked", { agent: name, tool: call.name, reason: "not in this agent's tool list" });
      return done(JSON.stringify({ ok: false, error_code: "TOOL_NOT_AVAILABLE", message: `Tool "${call.name}" is not available to you.` }));
    }
    const maxTool = limits.max_tool_calls[call.name] ?? limits.default_max_tool_calls;
    this.bump("tool", call.name, maxTool, `The tool "${call.name}"`);
    trace.log("tool_call", { agent: name, tool: call.name, args: call.args });
    const step = await tool.execute(call.args ?? {});
    if (step.done) trace.log("tool_result", { agent: name, tool: call.name, result: step.content });
    return step;
  }
}

// ---------- tools ----------
/** An MCP tool as a specialist uses it: context injected in code, approval enforced in code. */
export function mcpTool(source: ToolSource, specialist: string, def: ToolDef, env: RunEnv): AgentTool {
  return {
    def,
    execute: async (args) => {
      assertToolAllowed(specialist, def.name);                                   // defence in depth at call time
      const base: Record<string, unknown> = { ...args, guest_id: env.ctx.guestId, room: env.ctx.room };   // app values win
      delete base.confirmed;                                                      // only the app may set this
      if (!env.approvalTools.has(def.name)) return done(await source.call(def.name, base));

      const preview = await source.call(def.name, { ...base, confirmed: false });   // validates, no side effect
      const parsed = safeJson(preview);
      if (!parsed?.ok) return done(preview);                                      // refusals never reach the approval step
      const approval: ApprovalRequest = { agent: specialist, tool: def.name, proposal: parsed.proposal ?? base };
      env.trace.log("approval_requested", { agent: specialist, tool: def.name, proposal: approval.proposal });
      return {
        done: false, approval,
        resume: async (d) => {
          env.trace.log("approval_decision", { agent: specialist, tool: def.name, decision: d });
          if (d !== "approve") return done(JSON.stringify({ ok: false, status: "rejected_by_guest", message: "The guest rejected this action. Nothing was changed." }));
          const res = await source.call(def.name, { ...base, confirmed: true });
          if (safeJson(res)?.ok) env.budget.executed.push(def.name);
          return done(res);
        },
      };
    },
  };
}

/** A specialist exposed as a tool. This is where delegation happens. */
export function specialistTool(spec: { id: string; toolName: string; description: string; system: string; tools: AgentTool[] }, env: RunEnv): AgentTool {
  return {
    def: {
      name: spec.toolName, description: spec.description,
      parameters: { type: "object", properties: { instruction: { type: "string", description: "A complete, self-contained instruction. The specialist cannot see the chat." } }, required: ["instruction"] },
    },
    execute: async (args) => {
      const instruction = String(args.instruction ?? "").trim();
      if (!instruction) return done(JSON.stringify({ ok: false, message: "Empty instruction." }));
      return new AgentRun({ name: spec.id, system: spec.system, tools: spec.tools }, [new HumanMessage(instruction)], env).run();
    },
  };
}
