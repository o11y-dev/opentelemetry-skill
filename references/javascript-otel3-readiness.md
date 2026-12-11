# OpenTelemetry JavaScript SDK 3.x Migration

This guidance targets the released [SDK v3.1.1](https://github.com/open-telemetry/opentelemetry-js/releases/tag/v3.1.1).
Use the installed packages' requirements when adapting an application.

## Compatibility

| Package family | Verified version | Requirement |
|---|---|---|
| Stable SDK packages, including `sdk-trace` | `3.1.1` | Node **>=22.15.0** |
| Experimental core packages, including `sdk-node`, OTLP exporters, and core instrumentation | `0.301.1` | Same SDK generation and Node floor |
| `@opentelemetry/api` | `1.10.0` | SDK 3.1.1 peers require `>=1.10.0 <1.11.0` |
| Semantic conventions, contrib, and browser-repository packages | Independently versioned | Check their own engines and dependency ranges |

Sources: tagged [trace SDK](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/packages/sdk-trace/package.json),
[Node SDK](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/experimental/packages/opentelemetry-sdk-node/package.json),
and [API](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/api/package.json) manifests.
The SDK runtime floor does not apply to the independently versioned API and
semantic-conventions packages or unrelated repository tooling.

**Staying on SDK 2.x:** retain API **1.9.x**. SDK 2.x requires API `<1.10.0`;
do not force an incompatible installation with overrides or `--legacy-peer-deps`.

## Breaking-change checklist

- Replace Basic/Node/Web tracing providers with `TracerProvider` from `@opentelemetry/sdk-trace`. Preserve explicit context-manager and propagator registration when replacing `.register()`.
- Construct processors with options, e.g. `new BatchSpanProcessor({ exporter })` and `new SimpleSpanProcessor({ exporter })`.
- Preserve sampler, span-limit, and batch settings: the consolidated trace SDK removed the `OTEL_TRACES_SAMPLER`, span-limit, and `OTEL_BSP_*` environment fallbacks. Use explicit options or supported `sdk-node` configuration.
- Import `logs` and `SeverityNumber` from `@opentelemetry/api`; `logs.setGlobalLoggerProvider()` returns a boolean. Use `logs.getLoggerProvider()` for the instance.
- Use plural `NodeSDK` options: `spanProcessors`, `logRecordProcessors`, and `metricReaders`. Remove HTTP instrumentation's `serverName` option.
- Replace Jaeger export with OTLP and coordinate W3C Trace Context across services. Consult the tagged guide for other removed packages.
- Remove deep and `package.json` imports; use `SDK_INFO` from `@opentelemetry/core` for the SDK version. Check CJS/ESM and bundler resolution.
- Review custom instrumentation's SDK imports and patching. API 1.10 can affect TypeScript attribute narrowing; complex span/link/log attributes do not permit complex metric/resource/scope attributes.

## Upstream initialization examples

Use the tagged migration guide's [tracing initialization example](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/doc/3.x/migration-guide.md#-opentelemetrysdk-trace-node-package-removed)
and [Node SDK configuration examples](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/doc/3.x/migration-guide.md#-opentelemetrysdk-node-api-changes).
Initialize one SDK owner before application modules load. For the target
application/runtime, verify async and remote parentage, actual export, custom
instrumentation, and shutdown flushing before rollout. Keep the tested 2.x
setup until those checks pass.
