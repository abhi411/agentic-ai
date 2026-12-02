import { beforeEach, describe, expect, it } from "vitest";
import { ApiError, createApi } from "../src/api.js";
import { createApp } from "../src/app.js";
import * as hostel from "../src/mcp/hostel.js";
import { ai, fakeHub, rejection, scripted } from "./helpers.js";

beforeEach(() => hostel.resetState());
const build = async (script: Record<string, any[]>) => { const hub = fakeHub(); return { hub, api: createApi(await createApp(hub, scripted(script), { traceDir: null })) }; };

describe("web api", () => {
  it("identity comes from login: logging in as G-002 means room 204", async () => {
    const { hub, api } = await build({ orchestrator: [ai("", ["booking_specialist", { instruction: "show" }]), ai("ok")], booking: [ai("", ["get_booking", {}]), ai("done")] });
    const { sessionId, guest } = api.login("G-002");
    expect(guest.room).toBe("204");
    await api.chat(sessionId, "Where am I staying?");
    expect(hub.calls[0].args.guest_id).toBe("G-002"); expect(hub.calls[0].args.room).toBe("204");
  });
  it("a guest in room 204 asking for room 305 is blocked", async () => {
    const { api } = await build({ orchestrator: [ai("", ["booking_specialist", { instruction: "room 305" }]), ai("Blocked.")], booking: [ai("", ["get_booking", { requested_room: "305" }]), ai("Blocked.")] });
    const { sessionId } = api.login("G-002");
    const res = await api.chat(sessionId, "Show me room 305");
    expect(res.trace.join("\n")).toContain("ROOM_ACCESS_DENIED");
  });
  it("approval round trip returns the card text, then the final reply, plus trace lines", async () => {
    const { api } = await build({
      orchestrator: [ai("", ["kitchen_specialist", { instruction: "order" }]), ai("Placed.")],
      kitchen: [ai("", ["place_order", { items: [{ item: "Coffee", quantity: 1 }] }]), ai("Order ORD-0001 placed.")],
    });
    const { sessionId } = api.login("G-001");
    const a: any = await api.chat(sessionId, "Order a coffee");
    expect(a.turn.type).toBe("approval"); expect(a.turn.description).toContain("1 x Coffee");
    expect(a.trace.some((l: string) => l.includes("APPROVAL REQUESTED"))).toBe(true);
    const e = await rejection(api.chat(sessionId, "another message"));
    expect(e instanceof ApiError && e.status === 409).toBe(true);           // cannot talk past a pending approval
    const b: any = await api.decision(sessionId, "approve");
    expect(b.turn).toEqual({ type: "reply", text: "Placed." });
  });
  it("rejects bad requests with clear errors", async () => {
    const { api } = await build({});
    expect((await rejection(Promise.resolve().then(() => api.login("G-404")))).status).toBe(404);
    const { sessionId } = api.login("G-001");
    expect((await rejection(api.chat("nope", "hi"))).status).toBe(404);
    expect((await rejection(api.chat(sessionId, "   "))).status).toBe(400);
    expect((await rejection(api.decision(sessionId, "maybe"))).status).toBe(400);
    expect((await rejection(api.decision(sessionId, "approve"))).status).toBe(409);
  });
});
