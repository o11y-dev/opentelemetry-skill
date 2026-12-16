# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Persistent upstream maintenance queue with evidence-based relevance, all-release discovery, mapped Git changes, retained checkbox reviews, coverage reporting, read-only previews, and recoverable publication state

- Update existing Collector, Kubernetes, instrumentation, and security references for current releases; add focused native-agent evaluation scenarios.
- Restore weekly RSS monitoring for OpenTelemetry posts and OTel-related CNCF posts, with bounded parsing, visible feed failures, and regression tests
- Add Collector Contrib 0.162/Operator Kubernetes upgrade evaluation and OpenTelemetry JS 3.0 readiness guidance
- Add Collector 0.166 migration guidance and evaluation for Prometheus gates/labels, supervisor settings, retry semantics, and secret redaction; validate examples and migration rejection cases against pinned Collector images.
- Add developer-local observability routing for OTel Desktop Viewer, `otel-tui`, and OTel Front
- Add scaled `signal_to_metrics` correctness guidance and regression coverage for producer identity, backend resource mapping, temporality, and dashboard aggregation

### Changed

- Refreshed all coding-agent support surfaces, including Codex signal/privacy controls, Cursor delta-window handling, Copilot protocol differences, and OpenCode native/plugin boundaries.
- Updated Python 1.45/0.66b0 migration guidance and released GenAI package inventory; corrected Pi repository and Codex/OpenCode watcher paths.
- Align GenAI guidance with standalone v0.1.0: separate inference histograms and usage counters, operation-specific durations, cache-write/skill metadata, and opt-in structured content; preserve vendor-native schemas and validate the metric example in both Python baselines.
- Document Cursor Enterprise native export and optional hook tracing from official sources; add a focused evaluation and align the Claude router with backend-specific temporality.
- Audit AI vendor/project telemetry guidance from current source: distinguish native OTel from community hooks/plugins/backends, correct Codex and Qwen signals/privacy, document OpenCode V1/V2 plugin changes, and add upstream monitoring for the reviewed integrations
- Add the three developer-viewer repositories to monthly upstream monitoring and map them to the playbook reference
- Replace tentative JavaScript 3.x readiness notes with verified SDK 3.1.1/API 1.10.0 compatibility, concise migration checks, and tagged upstream initialization examples.
- Replace upstream digest issue updates to overwrite issue body snapshots (instead of appending) while preserving idempotent no-op reruns on exact body matches
- Update GenAI guidance for the separate conventions repository, provider-versus-agent identity, histogram token usage, current content attributes, and execute-tool span naming
- Refresh AI-agent telemetry guidance from current upstream documentation: Claude Code beta traces, Google-agent telemetry verification, Copilot namespace migration, and Codex mode-specific verification
- Retain supported Gemini CLI telemetry and monitoring; distinguish Antigravity vendor hooks, unverified CLI/IDE OTLP export, and documented SDK tracing using first-party sources
- Correct Claude native tool attributes and metric units, make source-side privacy/cardinality settings explicit, and keep optional community tooling out of mandatory evaluation criteria
- Add current OpenTelemetry blog playbooks for Go compile-time instrumentation v1, GenAI observability, and OTel blueprints
- Update instrumentation guidance from deprecated `gen_ai.system` to `gen_ai.provider.name` and document stable Go compile-time instrumentation as an alternative to eBPF and manual SDK work
- Migrate Collector examples and evaluations to canonical component IDs and raise the compatibility floor to v0.153.0
- Document sparse exporter-helper failure metrics and expand upstream watcher coverage for GenAI conventions and exporter helpers
- Align Tessl skill and tile metadata at `0.5.3` for the next published release

### Fixed

- The upstream watcher now reads labels beyond the first 50 and resumes capped issue scans across runs without skipping older candidates.

## [1.3.0] - 2026-05-08

### Added
- `references/anti-patterns.md`: full annotated catalog of 17 anti-patterns organized by category (pipeline, Kubernetes, metrics, AI agents, OTTL)
- Progressive Disclosure trigger for `anti-patterns.md` in `SKILL.md`

### Changed
- Teach the skill to audit existing collector/Helm configs for cross-field contradictions such as memory limiter sizing, sticky routing for scaled tail sampling, hostPort misuse, durability gaps, rollout inconsistency, OTTL type drift, unsafe RWX/NFS-backed queues, and risky temporality conversions
- Trim `SKILL.md` inline anti-patterns from 17 to 6 most critical; remaining 11 moved to `references/anti-patterns.md`
- Clarify hook support and governance in AI agent observability reference
- Document limitations, roadmap, and contribution guidelines in README, CONTRIBUTING, and this changelog
- Make bundled references and evaluation docs review-visible via a Tessl docs entrypoint
- Move fast-changing compatibility details out of `SKILL.md` and into `references/compatibility.md`
- Add practical upstream watch guidance for bbolt security advisory tracking and event-to-logs proposal maturity

## [1.2.0] - 2026-03-20

### Added
- AI coding agent observability reference (`references/ai-agents.md`) with support matrix for Claude Code, Gemini CLI, GitHub Copilot, Codex CLI, and others
- Recommend opentelemetry-hooks for agents without native telemetry
- Production playbooks routing reference from OpenTelemetry.io blog series (`references/playbooks.md`)
- 5 new test scenarios for AI agent observability

### Fixed
- Homepage references and installation URLs

## [1.1.0] - 2026-03-11

### Added
- Connectors reference (`references/connectors.md`): `span_metrics`, `service_graph`, routing, and failover with stickiness requirements
- Kafka resiliency patterns, semconv v1.30+ guidance, config management, scaling guidance (Collector v0.147.0)
- Upstream maintenance digest workflow (weekly automated scan of OTel issues, releases, and blog posts)
- Cursor Marketplace plugin manifests
- Markdownlint configuration for documentation style
- Filesystem compatibility warnings for `file_storage` and bbolt
- Document semconv handling for intentional HTTP cancellations
- Load-balancing routing key requirements and Go SDK 1.40.0 breaking changes

### Changed
- README trimmed: removed Terraform comparison table, fixed installation URLs
- Applied upstream maintenance guidance from 2026-02-24 digest
- bbolt v1.4.3 on_rebound crash mitigation documented

## [1.0.0] - 2026-02-03

### Added
- Initial cognitive router (`SKILL.md`) with System 2 Thinking framework
- 11 progressive disclosure triggers mapping to reference documents
- Reference documents: architecture, collector, instrumentation, sampling, security, monitoring, OTTL, platforms
- Anti-pattern prevention with explicit language (MUST/NEVER/ALWAYS)
- TDD testing framework with rationalization table
- Claude marketplace plugin (`.claude-plugin/marketplace.json`)
- CI validation workflow (frontmatter, links, markdown linting)
- Auto-delete merged branches workflow
- Contrib component references and example configs
- Per-language SDK links and instrumentation packaging guidance

[Unreleased]: https://github.com/o11y-dev/opentelemetry-skill/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/o11y-dev/opentelemetry-skill/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/o11y-dev/opentelemetry-skill/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/o11y-dev/opentelemetry-skill/releases/tag/v1.0.0
