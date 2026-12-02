import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadLimits } from "../src/config.js";
import * as hostel from "../src/mcp/hostel.js";
import { ai, fakeHub, scripted } from "./helpers.js";

const me = { guestId: "G-001", room: "305" };
beforeEach(() => hostel.resetState());

async function start(script: Record<string, any[]>, overrides?: any) {
  const hub = fakeHub(), f = scripted(script);
  const session = (await createApp(hub, f, { traceDir: null, overrides })).newSession(me);
  return { hub, f, session };
}
const orderScript = () => ({
  orchestrator: [ai("", ["kitchen_specialist", { instruction: "Order 1 Veg Sandwich and 1 Coffee" }]), ai("Your order is placed.")],
  kitchen: [
    // the model tries to pick another guest/room and to self-approve: the code must ignore both
    ai("", ["place_order", { items: [{ item: "Veg Sandwich", quantity: 1 }, { item: "Coffee", quantity: 1 }], guest_id: "G-002", room: "204", confirmed: true }]),
    ai("Order ORD-0001 placed."),
  ],
});

describe("approval enforced in code", () => {
  it("pauses the whole conversation when a specialist needs approval, then resumes without re-running model calls", async () => {
    const { hub, f, session } = await start(orderScript());
    const t1: any = await session.send("Order a veg sandwich and a coffee");
    expect(t1.type).toBe("approval");
    expect(t1.description).toContain("1 x Veg Sandwich");
    expect(session.awaitingApproval).toBe(true);
    expect(hub.calls).toHaveLength(1);                       // only the no-side-effect preview ran
    expect(hub.calls[0].args.confirmed).toBe(false);
    expect(f.seen.orchestrator).toEqual([2]); expect(f.seen.kitchen).toEqual([2]);

    const t2: any = await session.decide("approve");
    expect(t2).toEqual({ type: "reply", text: "Your order is placed." });
    expect(hub.calls[1].args.confirmed).toBe(true);
    expect(f.seen.orchestrator).toHaveLength(2); expect(f.seen.kitchen).toHaveLength(2);   // one more call each, none repeated
    expect(session.awaitingApproval).toBe(false);
  });
  it("reject means the real call is never made", async () => {
    const { hub, session } = await start({ ...orderScript(), kitchen: [orderScript().kitchen[0], ai("The guest rejected it. Nothing was ordered.")] });
    await session.send("order"); const t: any = await session.decide("reject");
    expect(t.type).toBe("reply");
    expect(hub.calls.some((c) => c.args.confirmed === true)).toBe(false);
  });
  it("refusals (closed kitchen) never reach the approval step", async () => {
    const { session } = await start({
      orchestrator: [ai("", ["kitchen_specialist", { instruction: "poha at 16:00" }]), ai("The kitchen is closed then.")],
      kitchen: [ai("", ["place_order", { items: [{ item: "Poha", quantity: 1 }], at: "2026-11-29T16:00" }]), ai("Closed at 16:00.")],
    });
    const t: any = await session.send("poha at 4pm");
    expect(t.type).toBe("reply");
    expect(session.trace.events.some((e) => e.type === "approval_requested")).toBe(false);
  });
  it("the approval list comes from config, not the prompt", async () => {
    const { session } = await start(orderScript(), { approvalTools: [] });   // nothing gated
    const t: any = await session.send("order");
    expect(t.type).toBe("reply");                                            // ran straight through, no pause
  });
});

describe("context object (extra credit)", () => {
  it("the model cannot override guest or room", async () => {
    const { hub, session } = await start(orderScript());
    await session.send("order");
    for (const c of hub.calls) { expect(c.args.guest_id).toBe("G-001"); expect(c.args.room).toBe("305"); }
  });
  it("asking for another room's booking is blocked (R6)", async () => {
    const { session } = await start({
      orchestrator: [ai("", ["booking_specialist", { instruction: "Show the booking for room 204 (guest mentioned room 204)" }]), ai("Sorry, I can only show your own booking.")],
      booking: [ai("", ["get_booking", { requested_room: "204" }]), ai("That request was blocked.")],
    });
    await session.send("Show me the booking for room 204.");
    expect(session.trace.events.some((e) => e.type === "tool_result" && e.result.includes("ROOM_ACCESS_DENIED"))).toBe(true);
  });
});

describe("limits stop with a clear message", () => {
  it("model-call limit per agent", async () => {
    const limits = { ...loadLimits(), max_model_calls: { orchestrator: 6, booking: 5, kitchen: 1 } };
    const { session } = await start({ orchestrator: [ai("", ["kitchen_specialist", { instruction: "menu" }])], kitchen: [ai("", ["get_menu_and_status", {}])] }, { limits });
    const t: any = await session.send("menu?");
    expect(t.type).toBe("limit"); expect(t.text).toMatch(/kitchen agent.*limit of 1/);
  });
  it("tool-call limit, including a specialist", async () => {
    const limits = { ...loadLimits(), max_tool_calls: { ...loadLimits().max_tool_calls, kitchen_specialist: 1 } };
    const { session } = await start({ orchestrator: [ai("", ["kitchen_specialist", { instruction: "a" }], ["kitchen_specialist", { instruction: "b" }])], kitchen: [ai("fine")] }, { limits });
    const t: any = await session.send("x");
    expect(t.type).toBe("limit"); expect(t.text).toContain("kitchen_specialist");
  });
  it("a loop is stopped by the limit", async () => {
    const loop = () => ai("", ["get_menu_and_status", {}]);
    const { session } = await start({ orchestrator: [ai("", ["kitchen_specialist", { instruction: "menu" }])], kitchen: [loop(), loop(), loop(), loop(), loop(), loop()] });
    const t: any = await session.send("menu?");
    expect(t.type).toBe("limit");
  });
});

describe("delegation and memory", () => {
  it("a specialist cannot call a tool it does not own", async () => {
    const { hub, session } = await start({ orchestrator: [ai("", ["kitchen_specialist", { instruction: "x" }]), ai("done")], kitchen: [ai("", ["get_booking", {}]), ai("I can't.")] });
    await session.send("x");
    expect(session.trace.events.some((e) => e.type === "tool_blocked" && e.tool === "get_booking")).toBe(true);
    expect(hub.calls).toHaveLength(0);                                       // never reached MCP
  });
  it("one request can use both specialists and gives one answer (R5)", async () => {
    const { session } = await start({
      orchestrator: [ai("", ["booking_specialist", { instruction: "b" }], ["kitchen_specialist", { instruction: "k" }]), ai("Checkout is 7 am; breakfast is available from 06:30.")],
      booking: [ai("", ["get_booking", {}]), ai("Checkout on 2026-12-01.")], kitchen: [ai("", ["get_menu_and_status", { at: "2026-11-30T07:00" }]), ai("Open.")],
    });
    const t: any = await session.send("I check out at 7 am tomorrow, can I get breakfast ready?");
    expect(t.type).toBe("reply");
    expect(session.trace.events.filter((e) => e.type === "tool_call" && e.agent === "orchestrator").map((e) => e.tool)).toEqual(["booking_specialist", "kitchen_specialist"]);
  });
  it("remembers the chat for follow-ups (R4)", async () => {
    const { f, session } = await start({ orchestrator: [ai("The kitchen is open."), ai("Here is the menu.")] });
    await session.send("Is the kitchen open now?"); await session.send("and what's on the menu?");
    expect(f.seen.orchestrator).toEqual([2, 4]);                             // system+user, then system+2 history+user
  });
  it("answers an unrelated question without calling any specialist (R7)", async () => {
    const { hub, session } = await start({ orchestrator: [ai("I can only help with your stay and the kitchen.")] });
    const t: any = await session.send("What's the weather today?");
    expect(t.type).toBe("reply"); expect(hub.calls).toHaveLength(0);
  });
});
