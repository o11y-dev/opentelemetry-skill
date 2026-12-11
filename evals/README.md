# OpenTelemetry Skill Evaluations

This directory contains evaluation scenarios for the OpenTelemetry skill, designed to validate that the skill actually improves AI agent responses to OpenTelemetry configuration and observability questions.

## Eval Categories

- **`core-scenarios.md`**: Basic safety and architecture patterns
- **`ai-agent-scenarios.md`**: AI coding agent observability
- **`production-scenarios.md`**: Production deployment and security

## Maintenance scenarios

- `codex-native-telemetry/`: independent signals, analytics, privacy, and temporality in released Codex.
- `copilot-native-telemetry/`: CLI/VS Code protocol, policy, parentage, and attribution differences.
- `python-instrumentation/`: SDK 1.44/1.45 events, declarative initialization, HTTP export, and FastAPI ownership.
- `python-genai-streaming/`: async parentage, complete stream lifetimes, privacy, and unknown usage.
- `genai-v01-migration/`: operation versus usage metrics, vendor schema preservation, structured content controls, and Development skill metadata.
- `collector-0160-upgrade/`: removed settings, selective labels, and release-specific validation.
- `collector-0162-upgrade/`: renamed components, selector migration, Prometheus labels, profile compatibility, and Operator/Kubernetes CRD checks.
- `collector-0166-upgrade/`: Prometheus gates and selective labels, supervisor configuration, Elasticsearch retries, and configuration-secret reporting.
- `cursor-enterprise-telemetry/`: native export versus optional hook traces, accounting, correlation, privacy, and execution-surface coverage.
- `google-agent-telemetry/`: supported Gemini deployments, Antigravity product boundaries, callback contracts, and private export to an existing backend.
- `javascript-otel3-readiness/`: release verification, runtime/package migration, context propagation, and SDK-dependent instrumentation.

These task/criteria pairs assess generated answers. They are separate from the
executable Python and Collector checks run by CI; passing those checks does not
establish an agent evaluation score.

## Running Evals

From the repository root:

```bash
# Run all task/criteria scenarios with the local skill and a baseline
tessl eval run evals --context . --wait

# Run one scenario
tessl eval run evals/collector-0162-upgrade --context . --wait

# Discover supported agents and models
tessl eval run --list-agents
```

Authenticate with `tessl login` and link the repository with `tessl project link
--workspace o11y-dev` first. The Markdown category files are planning references;
the executable scenarios are the subdirectories containing `task.md` and
`criteria.json`.

Run behavioral evaluations manually when needed using the commands above.
CI runs executable validation checks and the existing `Tessl Skill Report`
quality review. Neither establishes a behavioral evaluation score.

## Expected Behavior

Each scenario tests whether the skill causes the AI to:
1. Include critical safety patterns (memory_limiter, cardinality guards)
2. Follow production best practices (TLS, persistent queues)
3. Apply OpenTelemetry-specific knowledge (processor ordering, stability levels)
4. Provide AI agent-specific guidance (telemetry enablement, privacy controls)

## Success Metrics

- **Without skill**: Generic configurations, missing safety patterns
- **With skill**: Production-ready configs with proper safeguards and OTel expertise
