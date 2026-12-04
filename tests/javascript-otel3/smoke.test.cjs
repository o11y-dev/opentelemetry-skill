'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { context, propagation, trace, SpanKind } = require('@opentelemetry/api');
const { InMemorySpanExporter } = require('@opentelemetry/sdk-trace');

test('documented 3.x bootstrap preserves async/HTTP parentage and flushes on shutdown',
  { timeout: 15000 }, async () => {
    const markdown = readFileSync(join(__dirname, '../../references/instrumentation.md'), 'utf8');
    const section = markdown.split('#### Node.js (SDK 3.x, HTTP instrumentation)')[1];
    const snippet = /```javascript\n([\s\S]*?)```/.exec(section)[1];
    const example = { exports: {} };
    // Execute the real documented bootstrap with the pinned public packages.
    new Function('require', 'module', snippet)(require, example);
    const exporter = new InMemorySpanExporter();
    let flushedSpans;
    const originalShutdown = exporter.shutdown.bind(exporter);
    exporter.shutdown = async () => {
      flushedSpans = [...exporter.getFinishedSpans()];
      await originalShutdown();
    };
    const telemetry = example.exports.createTracing({ exporter });
    // Load HTTP after instrumentation registration, as application code must.
    const http = require('node:http');
    const server = http.createServer((_request, response) => response.end('ok'));
    const tracer = trace.getTracer('js3-smoke');
    let rootContext;
    try {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      await tracer.startActiveSpan('parent', async parent => {
        rootContext = parent.spanContext();
        try {
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(trace.getSpan(context.active()).spanContext().spanId, rootContext.spanId);
          const child = tracer.startSpan('async-child');
          child.end();

          const carrier = {};
          const baggage = propagation.createBaggage({ 'smoke.key': { value: 'safe' } });
          propagation.inject(propagation.setBaggage(context.active(), baggage), carrier);
          assert.equal(carrier.traceparent, `00-${rootContext.traceId}-${rootContext.spanId}-01`);
          assert.equal(carrier.baggage, 'smoke.key=safe');

          await new Promise((resolve, reject) => {
            const request = http.get({
              hostname: '127.0.0.1', port: server.address().port, path: '/',
            }, response => {
              response.resume();
              response.once('end', resolve);
              response.once('error', reject);
            });
            request.once('error', reject);
            request.setTimeout(5000, () => request.destroy(new Error('local HTTP timeout')));
          });
        } finally {
          parent.end();
        }
      });
      assert.equal(trace.getSpan(context.active()), undefined);
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
      try {
        // No forceFlush: pending BatchSpanProcessor work must be sent by shutdown.
        await telemetry.shutdown();
      } finally {
        trace.disable();
        context.disable();
        propagation.disable();
      }
    }

    assert.ok(flushedSpans, 'exporter shutdown was called');
    const parent = flushedSpans.find(span => span.name === 'parent');
    const child = flushedSpans.find(span => span.name === 'async-child');
    const client = flushedSpans.find(span => span.kind === SpanKind.CLIENT);
    const remote = flushedSpans.find(span => span.kind === SpanKind.SERVER);
    assert.ok(parent && child && client && remote, 'manual and instrumented spans were exported');
    assert.equal(child.parentSpanContext.spanId, parent.spanContext().spanId);
    assert.equal(client.parentSpanContext.spanId, parent.spanContext().spanId);
    assert.equal(remote.parentSpanContext.spanId, client.spanContext().spanId);
    assert.ok(flushedSpans.every(span => span.spanContext().traceId === rootContext.traceId));
  });
