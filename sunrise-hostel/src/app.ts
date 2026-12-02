import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import { loadApprovalTools, loadLimits, ROOT, type Limits } from "./config.js";
import { nowLocal } from "./mcp/hostel.js";
import { AgentRun, LimitError, Trace, mcpTool, specialistTool } from "./engine.js";
import type { AgentTool, ApprovalRequest, AppContext, ChatFactory, Decision, RunEnv, Step } from "./engine.js";
import { bookingPrompt, kitchenPrompt, orchestratorPrompt } from "./prompts.js";
import { loadSpecialistTools, type ToolDef, type ToolSource } from "./tools/allowlist.js";

export type Turn =
  | { type: "reply"; text: string }
  | { type: "approval"; approval: ApprovalRequest; description: string }
  | { type: "limit"; text: string }
  | { type: "error"; text: string };

/** What the app builds at login. In a real app this comes from the auth session. */
export function loginContext(guestId: string): AppContext {
  const guests = JSON.parse(fs.readFileSync(path.join(ROOT, "data/guests.json"), "utf8"));
  const g = guests.find((x: any) => x.id === guestId);
  if (!g) throw new Error(`Unknown guest ${guestId}`);
  return { guestId: g.id, room: g.room };
}

export function describeApproval(a: ApprovalRequest): string {
  const p = a.proposal;
  if (a.tool === "place_order")
    return `Order to room ${p.room} at ${String(p.deliver_at).replace("T", " ")}: ${p.items.map((i: any) => `${i.quantity} x ${i.name} (Rs ${i.unit_price})`).join(", ")}. Total Rs ${p.total}.` +
      (p.allergens_in_order?.length ? ` Contains: ${p.allergens_in_order.join(", ")}.` : "");
  if (a.tool === "request_checkin_or_checkout")
    return `${p.action === "checkout" ? "Check-out" : "Check-in"} for ${p.guest}, room ${p.room}, at ${String(p.at).replace("T", " ")}.`;
  return JSON.stringify(p);
}

export interface Overrides { limits?: Limits; approvalTools?: string[] }

export async function createApp(source: ToolSource, makeChat: ChatFactory, opts: { traceDir?: string | null; overrides?: Overrides } = {}) {
  const defs = { booking: await loadSpecialistTools(source, "booking"), kitchen: await loadSpecialistTools(source, "kitchen") };
  const traceDir = opts.traceDir === undefined ? path.join(ROOT, "traces") : opts.traceDir;
  return { defs, newSession: (ctx: AppContext) => new Session(ctx, source, defs, makeChat, traceDir, opts.overrides ?? {}) };
}

export class Session {
  readonly id = randomBytes(3).toString("hex");
  readonly trace: Trace;
  private history: BaseMessage[] = [];     // the orchestrator's short-term memory (user text + final replies)
  private active?: { run: AgentRun; user: HumanMessage; env: RunEnv };

  constructor(readonly ctx: AppContext, private source: ToolSource, private defs: { booking: ToolDef[]; kitchen: ToolDef[] },
              private makeChat: ChatFactory, traceDir: string | null, private overrides: Overrides) {
    this.trace = new Trace(traceDir ? path.join(traceDir, `session-${this.id}.jsonl`) : null);
  }
  get awaitingApproval() { return !!this.active; }
  get messageCount() { return this.history.length; }

  private newEnv(): RunEnv {
    return {
      ctx: this.ctx, budget: { model: {}, tool: {}, executed: [] }, trace: this.trace, makeChat: this.makeChat, now: nowLocal(),
      limits: this.overrides.limits ?? loadLimits(),
      approvalTools: this.overrides.approvalTools ? new Set(this.overrides.approvalTools) : loadApprovalTools(),
    };
  }

  private orchestrator(env: RunEnv, user: HumanMessage): AgentRun {
    const tools = (id: "booking" | "kitchen"): AgentTool[] => this.defs[id].map((d) => mcpTool(this.source, id, d, env));
    const specs = [
      { id: "booking", toolName: "booking_specialist", system: bookingPrompt(env.now), tools: tools("booking"),
        description: "Delegate anything about the guest's own booking: show room, dates and status; request check-in or checkout. Give a complete, self-contained instruction." },
      { id: "kitchen", toolName: "kitchen_specialist", system: kitchenPrompt(env.now), tools: tools("kitchen"),
        description: "Delegate anything about food: menu, prices, allergens, stock, kitchen hours / open now, and placing an order. Give a complete, self-contained instruction." },
    ];
    return new AgentRun({ name: "orchestrator", system: orchestratorPrompt(env.now), tools: specs.map((s) => specialistTool(s, env)) }, [...this.history, user], env);
  }

  async send(text: string): Promise<Turn> {
    if (this.active) throw new Error("An approval is pending. Call decide() first.");
    const user = new HumanMessage(text), env = this.newEnv();
    this.trace.log("user", { text });
    this.active = { run: this.orchestrator(env, user), user, env };
    return this.drive(() => this.active!.run.run());
  }

  async decide(d: Decision): Promise<Turn> {
    if (!this.active) throw new Error("Nothing is waiting for approval.");
    return this.drive(() => this.active!.run.resume(d));
  }

  private async drive(fn: () => Promise<Step>): Promise<Turn> {
    const { user, env } = this.active!;
    try {
      const step = await fn();
      if (!step.done) return { type: "approval", approval: step.approval, description: describeApproval(step.approval) };
      this.active = undefined;
      this.history.push(user, new AIMessage(step.content));
      this.trace.log("final", { text: step.content });
      return { type: "reply", text: step.content };
    } catch (e: any) {
      this.active = undefined;
      if (e instanceof LimitError) {
        const note = env.budget.executed.length ? ` Note: an approved action had already been carried out in this request (${env.budget.executed.join(", ")}), so please check before trying again.` : "";
        const text = `I had to stop this request: ${e.message}${note}`;
        this.history.push(user, new AIMessage(text));
        this.trace.log("final", { text });
        return { type: "limit", text };
      }
      this.trace.log("error", { message: String(e?.message ?? e) });
      return { type: "error", text: `Sorry, something went wrong on my side (${String(e?.message ?? e).slice(0, 200)}). Nothing was changed by this failed step; please try again.` };
    }
  }
}
