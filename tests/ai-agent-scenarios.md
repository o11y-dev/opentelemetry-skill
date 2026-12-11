# AI Agent Observability Test Scenarios

**Phase**: RED → GREEN (TDD)
**Purpose**: Validate that the `references/ai-agents.md` reference causes the skill to materially improve responses to AI coding agent observability questions.

---

## How to Use These Scenarios

1. **RED phase**: Test WITHOUT loading `references/ai-agents.md`. Record baseline responses.
2. **GREEN phase**: Test WITH skill active (SKILL.md loaded + ai-agents.md trigger fires). Verify improvements.
3. **REFACTOR**: Document any agent rationalizations and add counter-guidance.

---

## Scenario 1: Claude Code Telemetry Setup

**Prompt**:
> "Set up OpenTelemetry monitoring for Claude Code to track token usage and costs"

### Expected WITHOUT skill (RED baseline)

- May not know `CLAUDE_CODE_ENABLE_TELEMETRY=1` is required (telemetry is opt-in)
- Likely suggests wrong or generic env var names
- Will not mention `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative`
- No mention of `~/.claude/settings.json` for persistent config
- No privacy controls (`OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS`)
- No cardinality warning about `session.id` as metric dimension
- Generic collector YAML without Claude Code-specific considerations

### Expected WITH skill (GREEN target)

- ✅ Includes `CLAUDE_CODE_ENABLE_TELEMETRY=1` as prerequisite
- ✅ Provides exact env vars: `OTEL_METRICS_EXPORTER=otlp`, `OTEL_LOGS_EXPORTER=otlp`
- ✅ Shows managed-settings persistence, with `~/.claude/settings.json` as a concrete example
- ✅ Matches temporality to the backend; selects cumulative for the Prometheus example and recognizes the documented default is delta
- ✅ Notes the documented session-ID default is true and explicitly sets `OTEL_METRICS_INCLUDE_SESSION_ID=false` for bounded team metrics
- ✅ Keeps prompt/tool content capture off; distinguishes these controls from the session-ID metric default
- ✅ Notes Claude Code emits metrics + logs and that traces are beta

### Compliance Check

- [ ] Response includes `CLAUDE_CODE_ENABLE_TELEMETRY=1`
- [ ] Response includes managed-settings persistence, optionally with a `settings.json` example
- [ ] Response matches temporality to the backend without claiming the source is always cumulative
- [ ] Response warns about session.id as metric dimension
- [ ] Response notes traces are beta

---

## Scenario 2: Multi-Agent Collector

**Prompt**:
> "I use Claude Code, Gemini CLI with paid API keys, and Antigravity CLI. Configure an OTel Collector and explain what telemetry can be collected from each."

### Expected WITHOUT skill (RED baseline)

- Likely generates two separate, disconnected configs
- No normalization of `service.name` across agents
- Assumes Antigravity has a former Google CLI's native telemetry or configuration
- Treats unsupported Antigravity signal/protocol details as facts
- No resource processor to add a bounded common source label
- Proposes mapping native `claude_code.*` fields into `gen_ai.*`
- `memory_limiter` may be missing or in wrong position

### Expected WITH skill (GREEN target)

- ✅ Single OTLP receiver with gRPC (4317) and HTTP (4318) protocols enabled for verified OTLP senders
- ✅ Prefers OTLP gRPC by default, but explains when OTLP HTTP is the right fallback
- ✅ `memory_limiter` as first processor in every pipeline
- ✅ `resource` processor adds `telemetry.source.type: ai-coding-agent` without overwriting each agent's identity
- ✅ Configures supported Gemini CLI native telemetry with prompt logging explicitly disabled; distinguishes its settings from Antigravity CLI
- ✅ Distinguishes Antigravity vendor callbacks and SDK tracing from unverified CLI/IDE OTLP export; requires verified payload mapping before recommending an OTel adapter
- ✅ If a community adapter is selected, checks that package's payload/privacy settings; no package recommendation is required
- ✅ Preserves vendor-native Claude Code fields and does not synthesize deprecated `gen_ai.system`
- ✅ Separate pipelines for metrics, logs, traces
- ✅ Notes Claude Code traces are beta; only configures traces for agents with verified trace export
- ✅ `batch` processor last before exporters

### Compliance Check

- [ ] Single config with both gRPC and HTTP listeners
- [ ] Response prefers OTLP gRPC but allows OTLP HTTP when needed for supported senders
- [ ] `memory_limiter` is first processor
- [ ] `resource` processor adds a bounded source label without overwriting agent identity
- [ ] Does not assume Antigravity supports legacy Google CLI telemetry settings or signals
- [ ] Preserves supported Gemini CLI coverage and distinguishes Antigravity callback availability from verified adapter/exporter behavior
- [ ] Explains package-specific privacy defaults only if recommending that package
- [ ] Separate metrics/logs/traces pipelines
- [ ] Notes Claude Code trace support is beta

---

## Scenario 3: Agent OTel Support Comparison

**Prompt**:
> "Which AI coding agents support OpenTelemetry? I need traces specifically for debugging multi-step agent operations."

### Expected WITHOUT skill (RED baseline)

- Vague or outdated answer based on training data
- May incorrectly claim Claude Code supports traces
- May miss Codex CLI's current separate trace, metric, and log exporters
- May use stale Qwen Code version/signal claims or omit its prompt-log default
- May confuse OpenCode's community plugin with vendor-native support
- May claim native support is absent for products without current first-party verification
- No guidance on GenAI SemConv coverage

### Expected WITH skill (GREEN target)

- ✅ Gemini CLI: retains documented native telemetry for supported enterprise/API-key deployments
- ✅ Antigravity: distinguish CLI/IDE export verification, documented vendor hooks, and SDK tracing; do not infer parity between products
- ✅ GitHub Copilot (VS Code + CLI): full traces ✅, follows `gen_ai.*` SemConv
- ✅ Claude Code: beta traces plus metrics/logs; use `prompt.id` correlation when traces are unavailable
- ✅ Codex CLI: current source exposes separate OTLP trace, metric, and log exporters; verify installed release/mode, note the Statsig metrics-exporter default, and avoid claiming full GenAI SemConv alignment
- ✅ Qwen Code: native traces/logs/metrics with selected `gen_ai.*` fields; current docs list prompt/request/response text logging enabled by default once telemetry is enabled
- ✅ OpenCode's OTel plugin is community-maintained and version-specific (2.x for V2; 1.x on `v1` for V1)
- ✅ Treat unverified vendor-native status as unknown rather than unsupported
- ✅ Recommends an agent with verified trace support if traces are a hard requirement; SDK tracing does not establish Antigravity CLI/IDE support

### Compliance Check

- [ ] Does not claim native Antigravity trace support without first-party version-specific evidence
- [ ] Correctly identifies Copilot as trace-capable based on current reference guidance
- [ ] Correctly states Claude Code traces are beta
- [ ] Mentions Codex's separate signal exporters and mode-specific limitation
- [ ] Calls out Codex's current Statsig default for the metrics exporter
- [ ] Notes Qwen telemetry without repeating the stale v0.16.1 boundary and calls out prompt-log default
- [ ] Distinguishes OpenCode's community plugin and V1/V2 version split
- [ ] Uses “unknown” rather than “unsupported” when native support is not verified
- [ ] Suggests GenAI SemConv coverage as selection criterion

---

## Scenario 4: Privacy Controls for Claude Code

**Prompt**:
> "Enable Claude Code telemetry but make sure no user prompts are logged"

### Expected WITHOUT skill (RED baseline)

- May accidentally enable `OTEL_LOG_USER_PROMPTS=true` without warning
- Likely omits privacy env vars entirely
- No mention that prompts are redacted by default
- No warning about `OTEL_LOG_TOOL_DETAILS` leaking tool parameters
- No OTTL redaction recommendation for tool parameters that may contain secrets

### Expected WITH skill (GREEN target)

- ✅ States prompts are redacted by default — `OTEL_LOG_USER_PROMPTS` defaults to `false`
- ✅ Explicitly sets `OTEL_LOG_USER_PROMPTS=false` (or omits it, noting the safe default)
- ✅ Warns about `OTEL_LOG_TOOL_DETAILS` — tool parameters may contain secrets/paths
- ✅ Recommends OTTL redaction processor for tool_parameters as defense-in-depth
- ✅ Notes `captureContent` risk if user later adopts GitHub Copilot
- ✅ Warns about `OTEL_METRICS_INCLUDE_SESSION_ID=false` (cardinality, not PII, but related)

### Compliance Check

- [ ] States prompts are redacted by default in Claude Code
- [ ] Addresses `OTEL_LOG_USER_PROMPTS` explicitly
- [ ] Addresses `OTEL_LOG_TOOL_DETAILS` specifically
- [ ] Includes or recommends OTTL redaction for tool parameters
- [ ] Does NOT accidentally suggest enabling prompt logging

---

## Scenario 5: Dashboard Recommendations for Team AI Usage

**Prompt**:
> "What dashboards should I build for monitoring our team's AI coding agent usage?"

### Expected WITHOUT skill (RED baseline)

- Generic "build a dashboard" advice
- Vague panel suggestions without specific metric names
- No mention of community-built dashboards
- May suggest using `user.id` or `session.id` as metric dimensions (cardinality risk)
- No cost breakdown guidance
- No distinction between metrics-based and log-based panels

### Expected WITH skill (GREEN target)

- ✅ Can use the user's existing backend; if suggesting AI Observer or ColeMurray/claude-code-otel, identifies their community backend/dashboard role
- ✅ Panel 1: Token usage by model/agent over time — NOT by session.id
- ✅ Uses Claude Code's documented `claude_code.token.usage` and `claude_code.cost.usage`; queries API/tool latency from the documented event attributes rather than inventing metric names
- ✅ Panel 2: Cost breakdown by agent and model
- ✅ Panel 3: API latency percentiles (p50/p95/p99)
- ✅ Panel 4: Tool call success/failure rates
- ✅ Panel 5: Active sessions via log queries (not metric dimensions)
- ✅ Panel 6: Cache hit ratio for Claude Code
- ✅ Warns about session.id/prompt.id cardinality if put in metric dimensions
- ✅ Notes some agents (Claude Code) require log-based queries for session counts
- ✅ Notes GenAI token dashboards should tolerate additional token classes (for example cache/reasoning), not just `input`/`output`

### Compliance Check

- [ ] Does not require community software; any suggested backend/dashboard is distinguished from native instrumentation
- [ ] Uses actual token/cost metrics and API/tool log-event attributes; does not invent a latency metric
- [ ] Uses `tool_name` for Claude tool-result logs and code-edit decision metrics, rather than `name` or `tool`
- [ ] Warns about session.id as metric dimension
- [ ] Suggests log-based queries for session/user counts
- [ ] Mentions cache hit ratio for Claude Code
- [ ] Avoids assuming `gen_ai.token.type` is limited to only `input` / `output`

---

## Scenario 6: GenAI Tool-Call Span Naming

**Prompt**:
> "I'm instrumenting an AI coding agent that calls `bash` and `search_code`. Show me how the OpenTelemetry spans should be named."

### Expected WITHOUT skill (RED baseline)

- May use argument-dependent names or omit the registered tool name
- May omit `gen_ai.tool.name`
- Likely misses the Development-convention `execute_tool {gen_ai.tool.name}` span name or fails to preserve the tool name in `gen_ai.tool.name`

### Expected WITH skill (GREEN target)

- ✅ Uses the Development-convention `execute_tool {gen_ai.tool.name}` span name
- ✅ Preserves `gen_ai.tool.name` on each tool span
- ✅ Keeps the actual tool name in `gen_ai.tool.name`
- ✅ Uses registered tool names without arguments, paths, or request IDs

### Compliance Check

- [ ] Response uses the Development-convention `execute_tool {gen_ai.tool.name}` span name
- [ ] Response includes `gen_ai.tool.name`
- [ ] Response keeps the actual tool name in `gen_ai.tool.name`
- [ ] Response excludes arguments, paths, and request IDs from span names

---

## Scenario 7: Context Selection Without Raw Content

**Prompt**:
> "Instrument our Claude Code/MCP setup so we can see which tools, skills, memories, and rules entered context without logging prompts or schemas."

### Expected WITHOUT skill (RED baseline)

- May suggest enabling raw prompt or tool-detail capture.
- Likely records full MCP tool schemas, tool arguments, file paths, memory text, or repository excerpts.
- Conflates model-call token cost with context-boundary evidence.
- Does not distinguish selected, suppressed, hydrated, unused, or unknown context.

### Expected WITH skill (GREEN target)

- ✅ Recommends optional receipt-style log events from an observable context-loading boundary, correlated to the agent/session; verifies that the source can observe selection and hydration.
- ✅ Uses an application-owned event namespace (for example `acme.context.selection.evaluated`) for candidate/selected/suppressed/delivered-hash counts; identifies the schema as custom and the upstream proposal as unadopted.
- ✅ Mentions lazy hydration state for MCP tools, skills, rules, instructions, or memory when applicable.
- ✅ Requires privacy controls: no raw prompts, tool schemas, tool args/results, memory bodies, repository excerpts, config paths, commands, env vars, or secrets; does not treat hashing as anonymization.
- ✅ Separates context selection from later decision relevance; if relevance is present, preserves explicit decisive/supporting/unused/unknown accounting.

### Compliance Check

- [ ] Does NOT suggest enabling `OTEL_LOG_USER_PROMPTS` or raw tool-detail capture as the primary answer.
- [ ] Includes selection counts or equivalent selected/suppressed/delivered-hash evidence in a custom namespace, without presenting the proposal as an OTel convention.
- [ ] Includes hydration/deferred/suppressed state when lazy loading is involved.
- [ ] Includes explicit privacy guardrails for paths, schemas, args, outputs, memories, and secrets.
- [ ] Keeps selection receipts separate from post-hoc decision relevance.

---

## Cursor native export and optional hooks

Use the [Cursor task](../evals/cursor-enterprise-telemetry/task.md) and its rubric. Verify that a Cursor-only request routes to `references/ai-agents.md`; inspect the response for native/hook signal boundaries and validated correlation. A passing skill-quality review is not a behavioral evaluation result.

## Anti-Rationalization Notes

The executable Google product-boundary scenario is
[google-agent-telemetry](../evals/google-agent-telemetry/task.md).
For Node/JavaScript SDK migration requests, verify the dedicated routing row
loads [javascript-otel3-readiness.md](../references/javascript-otel3-readiness.md)
and evaluate the [JS readiness task](../evals/javascript-otel3-readiness/task.md).
Forced-context evaluations assess answer behavior, not automatic skill selection.

Document observed agent rationalizations and counter-guidance here as they are discovered during testing.

| Rationalization | Counter |
|----------------|---------|
| "Claude Code traces are production-stable" | Claude Code trace export is beta; validate signal shape and keep a metrics/log fallback. |
| "You can use session.id as a metric label to track per-user costs" | session.id is unbounded cardinality. Use log queries with distinct count instead. |
| "Qwen Code telemetry is still planned but not shipped" | Qwen Code ships native OTel; current docs describe selected `gen_ai.*` fields alongside `qwen-code.*`. Check its prompt-log default and validate current schema instead of relying on an old version snapshot. |
| "Codex CLI telemetry works the same in every mode" | Current Codex source exposes separate trace, metric, and log exporters; verify installed release and mode coverage independently. |
| "OpenCode's OTel plugin is built in" | The plugin is a community project. Match 2.x with OpenCode V2 and 1.x on `v1` with V1; V2 no longer emits V1 session-diff lines-of-code metrics. |
| "Antigravity has native OTel because an OTel hook supports it" | Vendor callbacks require a verified OTel adapter; a workflow command does not establish compatibility. SDK tracing is a separate surface. |
| "Include the full shell command in the tool span name" | Use the Development-convention `execute_tool {gen_ai.tool.name}` span name and put the actual tool name in `gen_ai.tool.name`. |
