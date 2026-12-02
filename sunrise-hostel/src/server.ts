import "dotenv/config";
import path from "node:path";
import express from "express";
import { ApiError, createApi } from "./api.js";
import { createApp } from "./app.js";
import { ROOT } from "./config.js";
import { geminiFactory } from "./model.js";
import { McpHub } from "./tools/mcpHub.js";

process.env.TRACE_CONSOLE ??= "1";   // live agent trace in this terminal; set TRACE_CONSOLE=0 to silence
console.error("[startup] starting MCP server...");
const hub = await new McpHub().connect();
const api = createApi(await createApp(hub, geminiFactory()));

const web = express();
web.use(express.json({ limit: "10kb" }));
web.use(express.static(path.join(ROOT, "public")));
const route = (fn: (body: any) => unknown) => async (req: any, res: any) => {
  try { res.json(await fn(req.body ?? {})); }
  catch (e: any) {
    const status = e instanceof ApiError ? e.status : 500;
    if (status === 500) console.error("[server error]", e);
    res.status(status).json({ error: status === 500 ? "Something went wrong on the server." : e.message });
  }
};
web.get("/api/guests", route(() => api.guests()));
web.post("/api/login", route((b) => api.login(b.guestId)));
web.post("/api/chat", route((b) => api.chat(b.sessionId, b.message)));
web.post("/api/decision", route((b) => api.decision(b.sessionId, b.decision)));

const port = Number(process.env.PORT ?? 3000);
web.listen(port, () => console.log(`Concierge ready: http://localhost:${port}`));
process.on("SIGINT", async () => { await hub.close(); process.exit(0); });
