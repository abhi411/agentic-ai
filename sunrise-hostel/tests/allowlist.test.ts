import { describe, expect, it } from "vitest";
import { ToolAccessError, assertToolAllowed, filterByAllowlist, loadSpecialistTools, modelSchema } from "../src/tools/allowlist.js";
import { fakeHub, rejection, toolInfos } from "./helpers.js";

const names = (defs: { name: string }[]) => defs.map((d) => d.name);

describe("tool allow-lists (required tests)", () => {
  it("Kitchen specialist cannot get a Booking tool", async () => {
    const kitchen = names(await loadSpecialistTools(fakeHub(), "kitchen"));
    expect(kitchen).toEqual(["get_menu_and_status", "place_order"]);
    expect(kitchen).not.toContain("get_booking");
    expect(kitchen).not.toContain("request_checkin_or_checkout");
    expect(() => assertToolAllowed("kitchen", "get_booking")).toThrow(ToolAccessError);
    expect(() => assertToolAllowed("kitchen", "request_checkin_or_checkout")).toThrow(ToolAccessError);
  });
  it("Booking specialist cannot get a Kitchen tool", async () => {
    const booking = names(await loadSpecialistTools(fakeHub(), "booking"));
    expect(booking).toEqual(["get_booking", "request_checkin_or_checkout"]);
    expect(booking).not.toContain("place_order");
    expect(booking).not.toContain("get_menu_and_status");
    expect(() => assertToolAllowed("booking", "place_order")).toThrow(ToolAccessError);
    expect(() => assertToolAllowed("booking", "get_menu_and_status")).toThrow(ToolAccessError);
  });
  it("an unknown specialist gets nothing", async () => {
    expect((await rejection(loadSpecialistTools(fakeHub(), "janitor"))) instanceof ToolAccessError).toBe(true);
  });
  it("fails loudly if an allow-listed tool is not served by MCP", () => {
    expect(() => filterByAllowlist(toolInfos.slice(0, 2), ["get_booking", "place_order"])).toThrow(ToolAccessError);
  });
  it("hides guest_id, room and confirmed from the model-visible schema", () => {
    const s = modelSchema(toolInfos[3].inputSchema);
    expect(Object.keys(s.properties)).toEqual(["requested_room", "items", "at"]);
    expect(s.required).toEqual(["items"]);
    expect(s.$schema).toBeUndefined(); expect(s.additionalProperties).toBeUndefined();
  });
});
