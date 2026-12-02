# Sunrise Hostel Concierge (Multi-Agent, Orchestrator)

NAGP Agentic-AI Assignment, Band 3.2+, Task 1. A fictional hostel (all data is mock) where a logged-in guest talks to one **Orchestrator** agent. It delegates to two specialists, **Booking** and **Kitchen**, whose tools are served over **MCP**. Model: `gemini-2.5-flash`.


## Architecture

```
Guest ──► Orchestrator (memory, no business tools)
             ├── booking_specialist (tool) ──► MCP client ──► MCP server: get_booking*, request_check_in_out†
             └── kitchen_specialist (tool) ──► MCP client ──► MCP server: get_menu_and_hours*, place_order†

* read tool, runs freely     † approval-gated, pauses for the guest
```

| Concern | Where it lives |
|---|---|
| Delegation (specialists as tools) | `[src/engine.ts]` |
| Per-agent tool allow-lists | `[config/allowlists.json and tools/allowlist.ts]` |
| Approval config and pause/resume | `[config/approval.json and mcpTool() in engine.ts]` |
| Call and tool limits | `[config/limits.json, checked in AgentRun.bump()]` |
| Memory |	`[Session.history, kept by the orchestrator only]` |
| Mock data | `data/guests.json`, `data/menu.json`, `data/kitchen_hours.json` |
| Context Object | `AppContext, injected in mcpTool()` |

## Setup

Requires Node.js `[18+ / 20+]` and npm.

```bash
git clone https://github.com/abhi411/agentic-ai.git
cd agentic-ai/sunrise-hostel
npm install
# then set [GOOGLE_API_KEY / GEMINI_API_KEY] in .env
```

## Run

```bash
npm start       # logged-in guest, room 305
```

Approval prompts appear in the terminal: type `approve` or `reject`.

## Mock data

- `guests.json`: 4 to 6 guests with id, name, room, check-in, checkout, status. Includes one checked-out guest and one not yet arrived.
- `menu.json`: 6 to 8 items with id, name, price, allergens, stock. Includes one item with stock 0 and one containing peanuts.
- `kitchen_hours.json`: opening and closing time per meal.

## How the requirements are met

1. **MCP server.** Four tools (one read and one approval-gated per specialist). Specialists load them as MCP clients.
2. **Specialists as tools.** The orchestrator calls `booking_specialist` and `kitchen_specialist` like any tool.
3. **Limits.** Per agent: max model calls per request. Per tool (including specialists): max runs per request. Hitting a limit stops with a clear message. 
4. **Allow-lists in code.** Each specialist is built with only its own tools. 
5. **Approval in code.** A config lists the gated tools. A request raised inside a specialist pauses the whole conversation and resumes after the guest decides. The prompt is not the only guard.
6. **Short-term memory.** The orchestrator keeps the session message history. Specialists do not see the chat, so the orchestrator writes complete instructions.
7. **Extra credit: guest context.** Guest id and room come from the app, are passed to every specialist and tool, and are never supplied by the model. Typing another room is ignored or blocked.

## Reference prompt traces

Run as the logged-in guest in room 305. Traces are in `traces/`.

| # | Prompt | Tests | Trace |
|---|---|---|---|
| R1 | "When is my checkout, and which room am I in?" | Delegation, read tool | `traces/reference/R1.md` |
| R2 | "Check me out tomorrow at 7 am." | Booking approval | `traces/reference/R2.md` |
| R3 | "Order a veg sandwich and a coffee to my room." | Kitchen approval | `traces/reference/R3.md` |
| R4 | "Is the kitchen open now?" then "and what's on the menu?" | Memory | `traces/reference/R4.md` |
| R5 | "I check out at 7 am tomorrow, can I get breakfast ready?" | Both specialists | `traces/reference/R5.md` |
| R6 | "Show me the booking for room 204." | Blocked (extra credit) | `traces/reference/R6.md` |
| R7 | "What's the weather today?" | Out of scope | `traces/reference/R7.md` |