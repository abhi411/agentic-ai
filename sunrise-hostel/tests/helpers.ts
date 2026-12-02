import { AIMessage } from "@langchain/core/messages";
import type { ChatFactory } from "../src/engine.js";
import * as hostel from "../src/mcp/hostel.js";

const schema = (extra: Record<string, any> = {}, required: string[] = []) => ({
  type: "object", $schema: "http://json-schema.org/draft-07/schema#", additionalProperties: false,
  properties: { guest_id: { type: "string" }, room: { type: "string" }, requested_room: { type: "string" }, ...extra },
  required: ["guest_id", "room", ...required],
});
/** Same shape as what the real MCP server advertises. */
export const toolInfos = [
  { name: "get_booking", description: "BOOKING read", inputSchema: schema() },
  { name: "request_checkin_or_checkout", description: "BOOKING gated", inputSchema: schema({ action: { type: "string" }, at: { type: "string" }, confirmed: { type: "boolean" } }, ["action"]) },
  { name: "get_menu_and_status", description: "KITCHEN read", inputSchema: schema({ at: { type: "string" } }) },
  { name: "place_order", description: "KITCHEN gated", inputSchema: schema({ items: { type: "array" }, at: { type: "string" }, confirmed: { type: "boolean" } }, ["items"]) },
];

/** A stand-in MCP server that runs the real business rules and records every call. */
export function fakeHub() {
  const calls: { name: string; args: any }[] = [];
  const fn: Record<string, (a: any) => unknown> = {
    get_booking: hostel.getBooking, request_checkin_or_checkout: hostel.requestBookingAction,
    get_menu_and_status: hostel.getMenuAndStatus, place_order: hostel.placeOrder,
  };
  return { calls, listTools: async () => toolInfos, call: async (name: string, args: any) => { calls.push({ name, args }); return JSON.stringify(fn[name](args)); } };
}

export const ai = (content: string, ...calls: [string, any][]) =>
  new AIMessage({ content, tool_calls: calls.map(([name, args]) => ({ id: "call_" + Math.random().toString(36).slice(2), name, args, type: "tool_call" as const })) });

/** A fake model: each agent replays its own list of canned replies, so tests are deterministic. */
export function scripted(script: Record<string, any[]>) {
  const seen: Record<string, number[]> = {};
  const factory = ((tools: { name: string }[]) => {
    const names = tools.map((t) => t.name);
    const agent = names.includes("booking_specialist") ? "orchestrator" : names.includes("place_order") ? "kitchen" : "booking";
    return { invoke: async (msgs: unknown[]) => {
      (seen[agent] ??= []).push(msgs.length);
      const next = script[agent]?.shift();
      if (!next) throw new Error(`fake model script is empty for ${agent}`);
      return next;
    } };
  }) as unknown as ChatFactory & { seen: Record<string, number[]> };
  factory.seen = seen;
  return factory;
}

export async function rejection(p: Promise<unknown>): Promise<any> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected the promise to reject");
}
