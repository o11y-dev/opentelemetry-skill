# OpenTelemetry JavaScript SDK 3.x Migration

SDK 3.x is released. This guidance targets the stable
[v3.1.1 release](https://github.com/open-telemetry/opentelemetry-js/releases/tag/v3.1.1)
and its [tagged migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/doc/3.x/migration-guide.md).
Use exact target package versions; a moving npm `latest` tag or a main-branch
guide is not a reproducible migration contract.

## Runtime and package contract

| Package family | Verified target | Requirement |
|---|---|---|
| Stable SDK packages (`sdk-trace`, `core`, `resources`, `context-async-hooks`, `sdk-logs`, `sdk-metrics`) | `3.1.1` | Node **>=22.15.0**; check each package's engines |
| Experimental core packages (`sdk-node`, OTLP exporters, `instrumentation`, `instrumentation-http`) | `0.301.1` | Same SDK generation; not version `3.1.1` |
| `@opentelemetry/api` | `1.10.0` | Independently versioned; SDK 3.1.1 peers require `>=1.10.0 <1.11.0` |
| `@opentelemetry/semantic-conventions` | Independently versioned | Check its own engines and the convention version your instrumentation implements |
| Contrib and browser-repository packages | Independently versioned | Verify their own peer/dependency ranges and SDK compatibility; do not assign them the core release version |

Sources: tagged [trace SDK manifest](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/packages/sdk-trace/package.json),
[Node SDK manifest](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/experimental/packages/opentelemetry-sdk-node/package.json),
and [API manifest](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/api/package.json).
The SDK's Node floor excludes the independently versioned API and semantic
conventions packages. It does not require changing unrelated tooling runtimes.

**Staying on SDK 2.x:** retain API **1.9.x**. SDK 2.x requires API `<1.10.0`;
API 1.10.0 requires migrating to SDK 3.x. Do not force resolution with
`--legacy-peer-deps` or package overrides. Retain a tested 2.x deployment until
the 3.x runtime, packages, and observable behavior have been validated.

## Readiness checklist

- [ ] Pin a coherent package generation from the table; inspect the lockfile and installed peer dependencies.
- [ ] Upgrade application and SDK-test CI runtimes to at least Node 22.15.0 before installing the SDK.
- [ ] Remove the packages removed in 3.x: `@opentelemetry/propagator-jaeger`, `@opentelemetry/exporter-jaeger`, `@opentelemetry/shim-opentracing`, `@opentelemetry/shim-opencensus`, `@opentelemetry/api-logs`, `@opentelemetry/instrumentation-restify`, `@opentelemetry/sdk-trace-base`, `@opentelemetry/sdk-trace-node`, and `@opentelemetry/sdk-trace-web`.
- [ ] Replace the Jaeger exporter with OTLP. Coordinate a W3C Trace Context rollout across communicating services rather than silently dropping propagation. Verify the tagged guide's restrictions before retaining any legacy package temporarily.
- [ ] Use `TracerProvider` from `@opentelemetry/sdk-trace` in place of Basic/Node/Web providers. Explicitly register the provider, context manager, and propagators when replacing `.register()`; see the [initialization example](#commonjs-initialization).
- [ ] Construct processors with options: `new BatchSpanProcessor({ exporter })` and `new SimpleSpanProcessor({ exporter })`.
- [ ] Preserve effective configuration. The consolidated trace SDK no longer reads `OTEL_TRACES_SAMPLER`, span-limit `OTEL_*` variables, or `OTEL_BSP_*` fallback values. Supply explicit provider/processor options or use `@opentelemetry/sdk-node@0.301.1` for supported environment/file configuration. Check effective output; changing imports alone can silently change sampling or limits.
- [ ] Import `logs` and `SeverityNumber` from `@opentelemetry/api`. `logs.setGlobalLoggerProvider()` now returns a **boolean**; use `logs.getLoggerProvider()` for the provider instance. Use the tagged guide for removed log types too.
- [ ] Remove `HttpInstrumentationConfig.serverName`. Replace singular `NodeSDK` options `spanProcessor`, `logRecordProcessor`, and `metricReader` with their plural array forms.
- [ ] Remove deep imports and imports of a package's `package.json`; package exports now restrict them. Use `SDK_INFO` from `@opentelemetry/core` for the SDK version. Test CJS/ESM and your bundler's export conditions independently.
- [ ] Audit custom instrumentation's SDK imports, patching, and enable/disable behavior. API-only code has a smaller migration surface, but API 1.10's widened attribute types can still affect TypeScript narrowing; do not promise universal source compatibility.
- [ ] Keep metric, resource, and instrumentation-scope attributes simple. Complex span/link and log attributes do not establish support elsewhere, especially in metrics.
- [ ] Test on the minimum runtime and run application integrations before rollout. Check async/remote parentage, actual exporter delivery, custom patching, and shutdown flushing separately; an in-memory exporter test does not prove OTLP/backend connectivity.

## CommonJS initialization

Use one SDK owner and initialize it before loading application modules. The
low-level provider below uses explicit context/propagator registration; choose
`sdk-node` when you need the environment/file configuration described above.

```bash
npm install --save-exact @opentelemetry/api@1.10.0 @opentelemetry/sdk-trace@3.1.1 @opentelemetry/core@3.1.1 @opentelemetry/context-async-hooks@3.1.1 @opentelemetry/resources@3.1.1 @opentelemetry/instrumentation@0.301.1 @opentelemetry/instrumentation-http@0.301.1 @opentelemetry/exporter-trace-otlp-grpc@0.301.1
```

```javascript
// tracing.cjs - One SDK owner; initialize BEFORE loading application modules.
const { context, propagation, trace } = require('@opentelemetry/api');
const { TracerProvider, BatchSpanProcessor } = require('@opentelemetry/sdk-trace');
const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks');
const { CompositePropagator, W3CTraceContextPropagator, W3CBaggagePropagator } = require('@opentelemetry/core');
const { defaultResource, resourceFromAttributes } = require('@opentelemetry/resources');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-grpc');
const { registerInstrumentations } = require('@opentelemetry/instrumentation');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');

function createTracing({ exporter = new OTLPTraceExporter() } = {}) {
  const contextManager = new AsyncLocalStorageContextManager().enable();
  const provider = new TracerProvider({
    resource: defaultResource().merge(resourceFromAttributes({
      'service.name': process.env.OTEL_SERVICE_NAME || 'myapp',
    })),
    spanProcessors: [new BatchSpanProcessor({ exporter })],
  });
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(contextManager);
  propagation.setGlobalPropagator(new CompositePropagator({
    propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
  }));
  const unregister = registerInstrumentations({
    tracerProvider: provider,
    instrumentations: [new HttpInstrumentation()],
  });
  return {
    provider,
    async shutdown() {
      unregister();
      try { await provider.shutdown(); }
      finally { contextManager.disable(); }
    },
  };
}
module.exports = { createTracing };
```

Save this bootstrap as `register.cjs` and preload it before the application:

```javascript
const { createTracing } = require('./tracing.cjs');
module.exports = createTracing();
```

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317 node -r ./register.cjs app.js
```

During graceful shutdown, drain application work and await
`require('./register.cjs').shutdown()` before exiting. Verify backend delivery
and ESM loader/patching support independently; this example uses CommonJS.

## Upstream references

- [OpenTelemetry JS 3.x migration guide at v3.1.1](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/doc/3.x/migration-guide.md)
- [Stable SDK changelog at v3.1.1](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/CHANGELOG.md)
- [Experimental SDK changelog at v3.1.1](https://github.com/open-telemetry/opentelemetry-js/blob/v3.1.1/experimental/CHANGELOG.md)
