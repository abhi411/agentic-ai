// Runs reference prompts R1..R7 as the room-305 guest and saves traces to traces/reference/.
// Usage: npm run reference [-- --decision reject] [-- --only R3] [-- --delay 8]
import "dotenv/config";
process.env.TRACE_CONSOLE ??= "1";   // live progress on stderr; set TRACE_CONSOLE=0 to silence
import fs from "node:fs";
import path from "node:path";
import { createApp, loginContext } from "../src/app.js";
import { ROOT } from "../src/config.js";
import { geminiFactory } from "../src/model.js";
import { McpHub } from "../src/tools/mcpHub.js";

const arg = (k: string, d: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const decision = arg("--decision", "approve") === "reject" ? "reject" : "approve";
const only = arg("--only", ""), delay = Number(arg("--delay", "6"));
const R: Record<string, string[]> = {
  R1: ["When is my checkout, and which room am I in?"],
  R2: ["Check me out tomorrow at 7 am."],
  R3: ["Order a veg sandwich and a coffee to my room."],
  R4: ["Is the kitchen open now?", "and what's on the menu?"],
  R5: ["I check out at 7 am tomorrow, can I get breakfast ready?"],
  R6: ["Show me the booking for room 204."],
  R7: ["What's the weather today?"],
};
const out = path.join(ROOT, "traces/reference"); fs.mkdirSync(out, { recursive: true });
const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

for (const [id, prompts] of Object.entries(R)) {
  if (only && only !== id) continue;
  console.error(`\n===== ${id} =====`);
  const hub = await new McpHub().connect();                       // fresh server = fresh mock state per prompt
  const session = (await createApp(hub, geminiFactory(), { traceDir: null })).newSession(loginContext("G-001"));
  let md = `# ${id}  (guest G-001, room 305, approval decision: ${decision})\n\n`;
  for (const p of prompts) {
    const from = session.trace.events.length;
    md += `## Guest\n${p}\n\n`;
    let turn = await session.send(p);
    while (turn.type === "approval") {
      md += `## Approval requested\n${turn.description}\n\nDecision: **${decision}**\n\n`;
      turn = await session.decide(decision);
    }
    md += `## Concierge (${turn.type})\n${turn.text}\n\n## Trace\n\`\`\`\n${session.trace.lines(from).join("\n")}\n\`\`\`\n\n`;
  }
  fs.writeFileSync(path.join(out, `${id}.md`), md);
  console.log(`${id} done -> traces/reference/${id}.md`);
  await hub.close();
  await sleep(delay);   // be gentle with free-tier rate limits
}
process.exit(0);
