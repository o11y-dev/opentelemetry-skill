# Compatibility Reference

Use this document for version-sensitive guidance that changes more frequently than the core routing logic in `SKILL.md`.

## Baseline version floors

- **OpenTelemetry Collector**: v0.153.0+ (the first release that supports every canonical component ID used by this skill, including `load_balancing`)
- **Core Semantic Conventions**: v1.40.0+
- **FaaS semconv 1.46**: [versioned examples and normalization](platforms.md#lambda-specific-semantic-conventions) use the Development `faas.instance.id` and `faas.invocation.cold_start` names; verify instrumentor output before migrating older fields.
- **GenAI Semantic Conventions**: guidance targets standalone [v0.1.0](https://github.com/open-telemetry/semantic-conventions-genai/releases/tag/v0.1.0) (core conventions v1.45.0). Definitions remain **Development**, with no stable release floor. Verify instrumentor support; preserve vendor-native legacy schemas. See the [metric/content migration notes](instrumentation.md#genai-semantic-conventions).
- **Kubernetes**: native restartable sidecars are enabled by default from v1.29; ordinary multi-container Pods are a separate pattern
- **OpenTelemetry JS SDK 3.x**: released target SDK **3.1.1**, API **1.10.0**, experimental core packages **0.301.1**, Node **>=22.15.0** for SDK packages. SDK 2.x retains API 1.9.x. See the [migration checklist](javascript-otel3-readiness.md) for independent package requirements and version-specific initialization.
- **Go SDK**: v1.24.0+
- **Python SDK**: v1.41.0+ for unchanged examples; the new event/GenAI examples target v1.44.0 (instrumentation release train 0.65b0). See [Python guidance](python-instrumentation.md).
- **Python 1.46 upgrades**: see the [upgrade checks](python-instrumentation.md#python-146-upgrade-checks) for public log APIs, shutdown contracts, metric cardinality limits, and HTTP/configuration defaults. The example baselines remain unchanged.
- **Collector 0.160 examples**: selective Prometheus `resource_constant_labels` requires v0.160.0; custom builds require Go 1.26. The general canonical-ID floor remains v0.153.0. See the [0.162 upgrade checks](collector.md#collector-0162-upgrade-checks) when crossing that release.
- **Collector 0.166 upgrades**: legacy Prometheus resource conversion is rejected by default, suffix control moves to `translation_strategy`, and supervisor/Elasticsearch settings need review. See the [0.166 checks](collector.md#collector-0166-upgrade-checks); the documented configuration matrix retains 0.160.0 and 0.162.0 alongside 0.166.0.
- **Collector 0.167 upgrades**: review [removed configuration/gates, Prometheus identity labels, batching, TLS, and old queue formats](collector.md#collector-0167-upgrade-checks). The validation matrix includes 0.167.0 while retaining the earlier targets.
- **Python GenAI packages**: migrated to `open-telemetry/opentelemetry-python-genai`; released beta versions and supported libraries are listed in [the Python reference](python-instrumentation.md#python-ai-instrumentation-packages). Do not substitute unreleased skeletons.

## AI agent telemetry compatibility

Use the [agent compatibility matrix](ai-agents.md#1-overview--compatibility-matrix) for supported signals, protocols, and product boundaries, and the [per-agent configurations](ai-agents.md#2-per-agent-quick-start-configs) for version-specific settings and migration notes.

Validate the installed product, version, and execution mode. Native export, community hooks/plugins, and file ingestion have different coverage; “unknown” means unverified, not unsupported. See [known gaps and workarounds](ai-agents.md#7-known-gaps--workarounds) before relying on cross-agent schema or backend compatibility.

## Maintenance guidance

- Treat these version floors as fast-moving compatibility notes rather than hard-coded architectural rules.
- Pin GenAI dashboards and transforms to the fields actually emitted by the agent/instrumentation version; do not infer current GenAI behavior from the core Semantic Conventions version alone.
- Pin collector components to released versions and verify stability levels before using non-stable features in production.
- Re-check upstream release notes whenever updating examples that depend on AI agent telemetry support or evolving semantic conventions.
