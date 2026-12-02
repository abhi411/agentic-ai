// Talks to the REAL MCP server over stdio (spawns it with tsx), so it proves the tools are served over MCP.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSpecialistTools } from "../src/tools/allowlist.js";
import { McpHub } from "../src/tools/mcpHub.js";

const hub = new McpHub();
beforeAll(async () => { await hub.connect(20000); });
afterAll(async () => { await hub.close(); });

describe("real MCP server", () => {
  it("serves all four tools", async () => {
    expect((await hub.listTools()).map((t) => t.name).sort()).toEqual(["get_booking", "get_menu_and_status", "place_order", "request_checkin_or_checkout"]);
  });
  it("each specialist loads only its own tools from the real server", async () => {
    expect((await loadSpecialistTools(hub, "kitchen")).map((t) => t.name)).toEqual(["get_menu_and_status", "place_order"]);
    expect((await loadSpecialistTools(hub, "booking")).map((t) => t.name)).toEqual(["get_booking", "request_checkin_or_checkout"]);
  });
  it("a read tool works over MCP", async () => {
    const r = JSON.parse(await hub.call("get_booking", { guest_id: "G-001", room: "305" }));
    expect(r.booking.room).toBe("305");
  });
  it("a gated tool does nothing without confirmed=true", async () => {
    const args = { guest_id: "G-001", room: "305", items: [{ item: "Poha", quantity: 1 }] };
    expect(JSON.parse(await hub.call("place_order", args)).status).toBe("awaiting_approval");
  });
  it("the server itself blocks another room", async () => {
    expect(JSON.parse(await hub.call("get_booking", { guest_id: "G-001", room: "305", requested_room: "204" })).error_code).toBe("ROOM_ACCESS_DENIED");
  });
});
