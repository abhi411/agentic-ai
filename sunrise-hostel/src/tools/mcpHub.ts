// MCP client: spawns the hostel MCP server (stdio) and talks to it. Both specialists load their
// (filtered) tools through this one connection, so they share one consistent hostel state.
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ROOT } from "../config.js";
import type { McpToolInfo, ToolSource } from "./allowlist.js";

export class McpHub implements ToolSource {
  private client = new Client({ name: "hostel-app", version: "1.0.0" });

  async connect(timeoutMs = 20000) {
    // Pass the full env so HOSTEL_NOW / HOSTEL_TZ reach the server (the SDK only forwards a few by default).
    const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
    const transport = new StdioClientTransport({
      command: process.execPath, args: ["--import", "tsx", path.join(ROOT, "src/mcp/server.ts")], env, cwd: ROOT, stderr: "inherit",
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`MCP server did not answer within ${timeoutMs / 1000}s. Run "npm run mcp" to see whether it starts, and check that tsx is installed.`)), timeoutMs);
    });
    try { await Promise.race([this.client.connect(transport), timeout]); }
    catch (e) { await transport.close().catch(() => {}); throw e; }
    finally { clearTimeout(timer); }
    return this;
  }
  async listTools(): Promise<McpToolInfo[]> { return (await this.client.listTools()).tools as McpToolInfo[]; }
  async call(name: string, args: Record<string, unknown>): Promise<string> {
    const r: any = await this.client.callTool({ name, arguments: args }, undefined, { timeout: 20000 });
    const text = (r.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
    return r.isError ? JSON.stringify({ ok: false, error_code: "TOOL_ERROR", message: text }) : text;
  }
  async close() { await this.client.close(); }
}
