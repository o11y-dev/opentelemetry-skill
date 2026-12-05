# Upgrade a gateway and its supervisor to Collector 0.166

We are moving a 0.162 Contrib gateway to 0.166. Its Prometheus exporter has:

```yaml
resource_to_telemetry_conversion:
  enabled: true
add_metric_suffixes: false
```

The deployment also passes
`--feature-gates=-exporter.prometheusexporter.DisableAddMetricSuffixes`.
An engineer proposes changing the section name to `resource_constant_labels`
while keeping `enabled: true`, or simply rolling back all Prometheus gates.

Our separate OpAMP supervisor sets `reports_remote_config: true`. The
Elasticsearch exporter sets `retry_on_status: [429, 500]` but leaves
`retry_on_document_status` unset. The OpAMP extension reports raw Collector
configuration, including disabled sections with inline credentials.

Give a release-specific migration, a complete selective-label configuration,
and a validation plan. Explain what is rejected versus ignored, which rollback
is temporary, what changes in retry behavior cannot be reverted, and what the
configuration-secret fixes establish. Distinguish Collector validation from
supervisor loading and from backend delivery/accounting checks.
