// Business rules live HERE (not in prompts), so they hold even if the model misbehaves.
// Pure logic, no MCP imports: easy to unit test.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.HOSTEL_DATA_DIR ?? path.resolve(here, "../../data");
const RUNTIME_DIR = path.resolve(DATA_DIR, "../runtime");

interface Guest { id: string; name: string; room: string; check_in: string; check_out: string; status: "booked" | "checked-in" | "checked-out"; scheduled?: { action: string; at: string } }
interface MenuItem { id: string; name: string; price: number; allergens: string[]; stock: number }
interface Meal { meal: string; opens: string; closes: string }

const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), "utf8"));
let guests: Guest[] = [];   // in-memory copies; the seed files are never modified
let menu: MenuItem[] = [];
let meals: Meal[] = [];
let orderSeq = 0;
/** Reload all state from the seed files (used by tests). */
export function resetState() {
  guests = readJson<Guest[]>("guests.json"); menu = readJson<MenuItem[]>("menu.json");
  meals = readJson<{ meals: Meal[] }>("kitchen_hours.json").meals; orderSeq = 0;
}
resetState();

export interface Ctx { guest_id: string; room: string; requested_room?: string }
type Fail = { ok: false; error_code: string; message: string };
const fail = (error_code: string, message: string): Fail => ({ ok: false, error_code, message });

// ---- time helpers: all times are hostel-local strings "YYYY-MM-DDTHH:mm" ----
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
export function nowLocal(): string {
  if (process.env.HOSTEL_NOW) return process.env.HOSTEL_NOW;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: process.env.HOSTEL_TZ ?? "Asia/Kolkata", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
function kitchenAt(at: string) {
  const t = at.slice(11, 16);
  const m = meals.find((x) => t >= x.opens && t < x.closes);
  return { open: !!m, meal: m?.meal ?? null };
}
function nextOpening(at: string): string {
  const t = at.slice(11, 16);
  const later = meals.find((x) => x.opens > t);
  return later ? `today at ${later.opens} (${later.meal})` : `tomorrow at ${meals[0].opens} (${meals[0].meal})`;
}
function audit(event: object) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.appendFileSync(path.join(RUNTIME_DIR, "audit.jsonl"), JSON.stringify({ t: nowLocal(), ...event }) + "\n");
}

// ---- identity: guest comes from the app context, never from the model ----
function identify(ctx: Ctx): { guest: Guest } | Fail {
  const guest = guests.find((g) => g.id === ctx.guest_id);
  if (!guest) return fail("BOOKING_NOT_FOUND", `No booking found for guest ${ctx.guest_id}.`);
  if (guest.room !== ctx.room) return fail("CONTEXT_MISMATCH", "Session room does not match the booking.");
  if (ctx.requested_room && ctx.requested_room.trim() !== ctx.room)
    return fail("ROOM_ACCESS_DENIED", `Blocked: you can only access your own room (${ctx.room}), not room ${ctx.requested_room}.`);
  return { guest };
}

// ---- Booking tools ----
export function getBooking(ctx: Ctx) {
  const who = identify(ctx);
  if ("ok" in who) return who;
  const g = who.guest;
  return { ok: true, booking: { guest_name: g.name, room: g.room, check_in: g.check_in, check_out: g.check_out, status: g.status, scheduled_action: g.scheduled ?? null } };
}

export function requestBookingAction(a: Ctx & { action: "checkin" | "checkout"; at?: string; confirmed?: boolean }) {
  const who = identify(a);
  if ("ok" in who) return who;
  const g = who.guest;
  const now = nowLocal();
  const at = a.at ?? now;
  if (!LOCAL.test(at)) return fail("INVALID_INPUT", "Time must look like YYYY-MM-DDTHH:mm.");

  if (a.action === "checkout") {
    if (g.status === "checked-out") return fail("INVALID_ACTION", "This guest has already checked out.");
    if (g.status === "booked") return fail("INVALID_ACTION", "This guest has not checked in yet, so checkout is not possible.");
    if (at < now) return fail("INVALID_ACTION", `Checkout time ${at} is in the past (now is ${now}).`);
    if (at.slice(0, 10) > g.check_out) return fail("INVALID_ACTION", `Scheduled checkout is ${g.check_out}; checkout cannot be later than that.`);
  } else {
    if (g.status !== "booked") return fail("INVALID_ACTION", `Check-in is not possible: booking status is "${g.status}".`);
    if (at.slice(0, 10) !== g.check_in) return fail("INVALID_ACTION", `Check-in is only possible on the booked date (${g.check_in}).`);
  }

  const proposal = { action: a.action, guest: g.name, room: g.room, at, booked_check_in: g.check_in, booked_check_out: g.check_out };
  if (!a.confirmed) return { ok: true, status: "awaiting_approval", proposal };

  if (at <= now) { g.status = a.action === "checkout" ? "checked-out" : "checked-in"; delete g.scheduled; }
  else g.scheduled = { action: a.action, at };   // future-dated: stay checked-in until then
  audit({ type: "booking_action", ...proposal, new_status: g.status });
  return { ok: true, status: at <= now ? "completed" : "scheduled", proposal, current_status: g.status };
}

// ---- Kitchen tools ----
export function getMenuAndStatus(a: Ctx & { at?: string }) {
  const who = identify(a);
  if ("ok" in who) return who;
  const at = a.at ?? nowLocal();
  if (!LOCAL.test(at)) return fail("INVALID_INPUT", "Time must look like YYYY-MM-DDTHH:mm.");
  const k = kitchenAt(at);
  return {
    ok: true, checked_at: at, kitchen_open: k.open, current_meal: k.meal,
    next_opening: k.open ? null : nextOpening(at), hours: meals,
    menu: menu.map((m) => ({ ...m, in_stock: m.stock > 0 })),
  };
}

export function placeOrder(a: Ctx & { items: { item: string; quantity: number }[]; at?: string; confirmed?: boolean }) {
  const who = identify(a);
  if ("ok" in who) return who;
  const g = who.guest;
  if (g.status !== "checked-in") return fail("INVALID_ACTION", `Orders are only for checked-in guests (status: "${g.status}").`);
  const at = a.at ?? nowLocal();
  if (!LOCAL.test(at)) return fail("INVALID_INPUT", "Time must look like YYYY-MM-DDTHH:mm.");
  if (!a.items?.length) return fail("INVALID_INPUT", "No items to order.");
  if (!kitchenAt(at).open) return fail("KITCHEN_CLOSED", `The kitchen is closed at ${at.slice(11, 16)}. It next opens ${nextOpening(at)}.`);

  const lines = [];
  for (const it of a.items) {
    const m = menu.find((x) => x.id.toLowerCase() === it.item.toLowerCase() || x.name.toLowerCase() === it.item.toLowerCase());
    if (!m) return fail("ITEM_NOT_FOUND", `"${it.item}" is not on the menu.`);
    if (!Number.isInteger(it.quantity) || it.quantity < 1) return fail("INVALID_INPUT", `Invalid quantity for ${m.name}.`);
    if (m.stock === 0) return fail("OUT_OF_STOCK", `${m.name} is out of stock.`);
    if (m.stock < it.quantity) return fail("OUT_OF_STOCK", `Only ${m.stock} x ${m.name} left; you asked for ${it.quantity}.`);
    lines.push({ m, quantity: it.quantity });
  }
  const proposal = {
    room: g.room, deliver_at: at,
    items: lines.map(({ m, quantity }) => ({ id: m.id, name: m.name, quantity, unit_price: m.price, allergens: m.allergens })),
    total: lines.reduce((s, { m, quantity }) => s + m.price * quantity, 0),
    allergens_in_order: [...new Set(lines.flatMap(({ m }) => m.allergens))],
  };
  if (!a.confirmed) return { ok: true, status: "awaiting_approval", proposal };

  lines.forEach(({ m, quantity }) => (m.stock -= quantity));
  const order_id = `ORD-${String(++orderSeq).padStart(4, "0")}`;
  audit({ type: "order", order_id, ...proposal });
  return { ok: true, status: "completed", order_id, proposal };
}
