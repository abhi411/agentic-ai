// MCP server: four tools (2 per specialist). Runs over stdio; log to stderr only.
// Hidden params: the specialists' MCP client strips guest_id, room and confirmed from the schema the
// model sees and injects them in code. Business failures return ok:false JSON (not isError) so the
// agent can explain them calmly instead of crashing.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as hostel from "./hostel.js";

const server = new McpServer({ name: "sunrise-hostel", version: "1.0.0" });

const ctx = {
  guest_id: z.string().describe("Injected by the app. The model never sets this."),
  room: z.string().describe("Injected by the app. The model never sets this."),
  requested_room: z.string().optional().describe("Only if the guest names a room number in their request. Pass it through unchanged; the server blocks other rooms."),
};
const confirmed = z.boolean().optional().describe("Set only by the app after the guest approves. The model never sets this.");
const at = z.string().optional().describe('Local date-time "YYYY-MM-DDTHH:mm". Omit for "now".');
const reply = (r: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(r) }] });

server.registerTool("get_booking",
  { description: "BOOKING. Read-only. Returns the guest's own room, check-in/check-out dates and status.", inputSchema: { ...ctx } },
  async (a) => reply(hostel.getBooking(a)));

server.registerTool("request_checkin_or_checkout",
  { description: "BOOKING. Request check-in or checkout for the guest's own booking. Needs guest approval. Refuses actions that don't fit the booking status or dates.",
    inputSchema: { ...ctx, action: z.enum(["checkin", "checkout"]), at, confirmed } },
  async (a) => reply(hostel.requestBookingAction(a)));

server.registerTool("get_menu_and_status",
  { description: "KITCHEN. Read-only. Returns the menu with prices, allergens and stock, plus whether the kitchen is open now (or at the given time) and its hours.",
    inputSchema: { ...ctx, at } },
  async (a) => reply(hostel.getMenuAndStatus(a)));

server.registerTool("place_order",
  { description: "KITCHEN. Place a food/drink order for the guest's own room. Needs guest approval. Refuses if the kitchen is closed or an item is out of stock.",
    inputSchema: { ...ctx, items: z.array(z.object({ item: z.string().describe("Menu item id or name"), quantity: z.number().int().min(1) })).min(1), at, confirmed } },
  async (a) => reply(hostel.placeOrder(a)));

await server.connect(new StdioServerTransport());
console.error("sunrise-hostel MCP server ready (stdio)");
