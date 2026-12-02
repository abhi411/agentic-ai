import { beforeEach, describe, expect, it } from "vitest";
import * as h from "../src/mcp/hostel.js";

const me = { guest_id: "G-001", room: "305" };
const r = (x: unknown) => x as any;
beforeEach(() => h.resetState());

describe("booking rules", () => {
  it("shows the guest's own booking (R1)", () => {
    const x = r(h.getBooking(me));
    expect(x.ok).toBe(true); expect(x.booking.room).toBe("305"); expect(x.booking.check_out).toBe("2026-12-01");
  });
  it("replies clearly when the booking is not found", () => {
    expect(r(h.getBooking({ guest_id: "G-999", room: "999" })).error_code).toBe("BOOKING_NOT_FOUND");
  });
  it("blocks another room's booking (R6)", () => {
    const x = r(h.getBooking({ ...me, requested_room: "204" }));
    expect(x.ok).toBe(false); expect(x.error_code).toBe("ROOM_ACCESS_DENIED");
  });
  it("blocks a session whose room does not match the booking", () => {
    expect(r(h.getBooking({ guest_id: "G-001", room: "204" })).error_code).toBe("CONTEXT_MISMATCH");
  });
  it("a checkout proposal changes nothing until confirmed", () => {
    const p = r(h.requestBookingAction({ ...me, action: "checkout", at: "2026-11-30T07:00" }));
    expect(p.status).toBe("awaiting_approval");
    expect(r(h.getBooking(me)).booking.scheduled_action).toBe(null);
    const c = r(h.requestBookingAction({ ...me, action: "checkout", at: "2026-11-30T07:00", confirmed: true }));
    expect(c.status).toBe("scheduled");
    expect(r(h.getBooking(me)).booking.status).toBe("checked-in");   // still checked in until 7 am tomorrow
  });
  it("refuses checkout for a guest who already checked out", () => {
    expect(r(h.requestBookingAction({ guest_id: "G-003", room: "112", action: "checkout" })).error_code).toBe("INVALID_ACTION");
  });
  it("refuses checkout for a guest who has not arrived", () => {
    expect(r(h.requestBookingAction({ guest_id: "G-004", room: "210", action: "checkout" })).message).toContain("not checked in");
  });
  it("refuses check-in outside the booked date", () => {
    expect(r(h.requestBookingAction({ guest_id: "G-004", room: "210", action: "checkin" })).message).toContain("2026-12-03");
  });
  it("accepts check-in on the booked date", () => {
    expect(r(h.requestBookingAction({ guest_id: "G-006", room: "307", action: "checkin" })).status).toBe("awaiting_approval");
  });
  it("refuses a checkout time in the past", () => {
    expect(r(h.requestBookingAction({ ...me, action: "checkout", at: "2026-11-29T07:00" })).error_code).toBe("INVALID_ACTION");
  });
  it("refuses a checkout after the booked checkout date", () => {
    expect(r(h.requestBookingAction({ ...me, action: "checkout", at: "2026-12-05T07:00" })).error_code).toBe("INVALID_ACTION");
  });
});

describe("kitchen rules", () => {
  it("reports open now (R4) and flags the out-of-stock item", () => {
    const x = r(h.getMenuAndStatus(me));
    expect(x.kitchen_open).toBe(true);
    expect(x.menu.find((m: any) => m.name === "Paneer Wrap").in_stock).toBe(false);
  });
  it("reports closed with the next opening time", () => {
    const x = r(h.getMenuAndStatus({ ...me, at: "2026-11-29T16:00" }));
    expect(x.kitchen_open).toBe(false); expect(x.next_opening).toContain("18:30");
  });
  it("refuses an order while the kitchen is closed", () => {
    expect(r(h.placeOrder({ ...me, items: [{ item: "Poha", quantity: 1 }], at: "2026-11-29T16:00" })).error_code).toBe("KITCHEN_CLOSED");
  });
  it("refuses an out-of-stock item", () => {
    expect(r(h.placeOrder({ ...me, items: [{ item: "Paneer Wrap", quantity: 1 }] })).error_code).toBe("OUT_OF_STOCK");
  });
  it("refuses more than the stock left", () => {
    expect(r(h.placeOrder({ ...me, items: [{ item: "Fresh Fruit Bowl", quantity: 99 }] })).error_code).toBe("OUT_OF_STOCK");
  });
  it("refuses an item that is not on the menu", () => {
    expect(r(h.placeOrder({ ...me, items: [{ item: "Pizza", quantity: 1 }] })).error_code).toBe("ITEM_NOT_FOUND");
  });
  it("shows allergens (peanuts) in the order proposal", () => {
    const x = r(h.placeOrder({ ...me, items: [{ item: "Peanut Butter Toast", quantity: 1 }] }));
    expect(x.proposal.allergens_in_order).toContain("peanuts");
  });
  it("an order changes stock only after confirmation (R3)", () => {
    const items = [{ item: "veg sandwich", quantity: 2 }, { item: "Coffee", quantity: 1 }];
    const stock = () => r(h.getMenuAndStatus(me)).menu.find((m: any) => m.id === "M01").stock;
    expect(r(h.placeOrder({ ...me, items })).status).toBe("awaiting_approval");
    expect(stock()).toBe(15);
    expect(r(h.placeOrder({ ...me, items, confirmed: true })).order_id).toBe("ORD-0001");
    expect(stock()).toBe(13);
  });
  it("only checked-in guests can order", () => {
    expect(r(h.placeOrder({ guest_id: "G-003", room: "112", items: [{ item: "Poha", quantity: 1 }] })).error_code).toBe("INVALID_ACTION");
  });
});
