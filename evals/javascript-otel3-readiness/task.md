Review our Node.js service's migration to released OpenTelemetry JS SDK 3.1.1.
Production and CI currently use Node 20. We import NodeTracerProvider from
@opentelemetry/sdk-trace-node, call provider.register(), construct
new BatchSpanProcessor(exporter), and configure sampler/span limits with
environment variables. A custom instrumentation package imports SDK classes,
while application spans use @opentelemetry/api. We also depend on
@opentelemetry/api-logs and a Jaeger exporter.

One team wants to install API 1.10.0 while retaining SDK 2.x; another wants to
assign version 3.1.1 to every exporter and contrib instrumentor. Check those
assumptions using tagged official sources. Give a coherent package/runtime plan,
working initialization with context propagation and OTLP export, and focused
validation before rollout. Explain the Logs API and package export changes and
how to preserve effective environment configuration. Preserve working 2.x
configuration until the migration is verified; do not substitute a canary build.
