# Design Note

## 1. Why use an orchestrator with two specialists instead of one agent?

The system is organised around one orchestrator and two domain specialists. The orchestrator owns the conversation history and decides whether a request belongs to booking, the kitchen, both, or neither. The specialists handle only their own responsibilities: `booking` manages room and stay information, while `kitchen` manages menu, opening times and orders. Delegation is implemented in `src/engine.ts` by `specialistTool()`, which exposes each specialist to the orchestrator as a tool. `src/app.ts` creates the two specialist tools and gives each only the MCP tools allowed for its domain.

This separation keeps specialist prompts and tool sets small, and it provides the least privilege of the available design. A kitchen specialist cannot be given booking tools, even if the model asks for them. The orchestrator can combine independent specialist results—for example, in R5—without storing domain-specific state. Each specialist receives one complete instruction rather than the full guest conversation.

One agent could functionally implement the current four tools, and that may be the simplest solution for this small prototype. The split is therefore a maintainability and safety choice: it enables per-agent limits, domain-specific prompts and approvals, cross-domain tool isolation, and a clear place to add more specialties. It is not a claim that two agents are inherently necessary at this size.

## 2. How are tool access and approval enforced in code?

Tool access is enforced before and during execution. `src/tools/allowlist.ts` loads the lists in `config/allowlists.json` and filters MCP tools with `loadSpecialistTools()`. It also checks permission again in `assertToolAllowed()` from `mcpTool()` in `src/engine.ts`. Thus, a specialist receives only its configured tools, and an attempted cross-domain tool call is rejected rather than relying on the model to behave.

Approval is also a code-level control. `config/approval.json` identifies gated tools. In `mcpTool()`, a gated tool is first called with `confirmed: false` to produce a preview and validate the request without changing state. If the preview succeeds, the agent run returns a suspended step containing an approval description and a resume function. `src/app.ts` exposes this pause to the web API, and `Session.decide()` resumes the same run with the guest's decision. Approval therefore neither re-runs model calls nor repeats work that has already been done. Rejecting a gated action returns a clear rejection result, while approving adds `confirmed: true` before execution.

Guest identity and room come from `loginContext()` in `src/app.ts`, not from model output. `mcpTool()` injects `guest_id` and `room` and removes any model-supplied `confirmed` value. This prevents the model from changing the app's authenticated context or authorising its own action.

Prompts are instructions, but code is the enforcement boundary. A model can misunderstand, hallucinate or be given conflicting text; it cannot bypass the tool map, the call-time allow-list check, approval gate or per-agent/per-tool limits. `AgentRun` in `src/engine.ts` applies limits before model and tool work and stops the whole request with a clear result when a budget is exceeded.

## 3. How were the hard cases demonstrated?

The reference traces and `src/engine.ts`'s trace events demonstrate the main cases:

- **Allow-lists:** specialist loading is restricted by `config/allowlists.json`; call-time checks record `TOOL_NOT_AVAILABLE` or `tool_blocked` for unavailable tools. Both directions of domain isolation can be checked against the booking and kitchen specialists.
- **Approval:** R2 shows a checkout approval pause and approve/resume; R3 shows the same flow for an order. Rejection is demonstrated by returning `rejected_by_guest` and confirming that no side effect occurred.
- **Limits:** `AgentRun` supports forced model/tool loops with low caps from `config/limits.json`; reaching a limit produces `LIMIT HIT` and a clear final response.
- **Kitchen and booking rules:** the MCP implementation and traces verify closed-kitchen refusal, out-of-stock refusal, invalid dates, stock limits and allowed booking actions.
- **Memory:** R4 uses two messages to show that the orchestrator retains history while the specialist receives a fresh, complete instruction.
- **Both specialists:** R5 demonstrates that the orchestrator can delegate a combined checkout-and-breakfast request to booking and kitchen.
- **Other room/out of scope:** R6 shows `ROOM_ACCESS_DENIED` for room 204, and R7 shows an unrelated weather request answered without tool calls.

The approval, tool and request decisions are additionally recorded in JSONL traces under `traces/`, including approval_requested, approval_decision, tool_blocked and limit_hit events, which makes the control flow auditable after a run.