// The web API as plain functions (the Express layer in server.ts only wires them to routes).
// Identity comes from login, which the app controls. Chat requests carry only { sessionId, message },
// so a guest cannot choose or change their room or id by typing or by editing a request.
import fs from "node:fs";
import path from "node:path";
import { loginContext } from "./app.js";
import type { Session } from "./app.js";
import type { AppContext } from "./engine.js";
import { ROOT } from "./config.js";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function createApi(app: { newSession(ctx: AppContext): Session }) {
  const sessions = new Map<string, Session>();
  const guests = () => JSON.parse(fs.readFileSync(path.join(ROOT, "data/guests.json"), "utf8")) as { id: string; name: string; room: string; status: string }[];
  const get = (id: unknown) => {
    const s = typeof id === "string" ? sessions.get(id) : undefined;
    if (!s) throw new ApiError(404, "Unknown session. Please sign in again.");
    return s;
  };
  return {
    /** Demo login picker. In a real app the identity would come from your auth system. */
    guests: () => guests().map(({ id, name, room, status }) => ({ id, name, room, status })),
    login(guestId: unknown) {
      const g = guests().find((x) => x.id === guestId);
      if (!g) throw new ApiError(404, "Unknown guest.");
      const s = app.newSession(loginContext(g.id));
      sessions.set(s.id, s);
      return { sessionId: s.id, guest: { name: g.name, room: g.room } };
    },
    async chat(sessionId: unknown, message: unknown) {
      const s = get(sessionId);
      const text = typeof message === "string" ? message.trim() : "";
      if (!text) throw new ApiError(400, "Type a message first.");
      if (text.length > 500) throw new ApiError(400, "That message is too long (500 characters maximum).");
      if (s.awaitingApproval) throw new ApiError(409, "Approve or reject the pending request first.");
      const from = s.trace.events.length;
      const turn = await s.send(text);
      return { turn, trace: s.trace.lines(from) };
    },
    async decision(sessionId: unknown, decision: unknown) {
      const s = get(sessionId);
      if (decision !== "approve" && decision !== "reject") throw new ApiError(400, 'Decision must be "approve" or "reject".');
      if (!s.awaitingApproval) throw new ApiError(409, "Nothing is waiting for approval.");
      const from = s.trace.events.length;
      const turn = await s.decide(decision);
      return { turn, trace: s.trace.lines(from) };
    },
  };
}
