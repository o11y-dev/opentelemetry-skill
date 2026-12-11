"""Validate the actual documented YAML using a pinned, network-isolated Collector.

Run from the repository root: python tests/validate_collector_examples.py
Docker must be available; validation does not test backend connectivity or delivery.
"""
import re
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
IMAGES = [f"otel/opentelemetry-collector-contrib:{version}" for version in ("0.160.0", "0.162.0", "0.166.0")]
PROMETHEUS_EXAMPLE = ("references/collector.md", "#### Prometheus selective resource labels (0.160+)")
EXAMPLES = [
    ("references/ai-agents.md", "## 3. Unified Collector Config"),
    ("references/collector.md", "### Agent Configuration (Kafka Exporter)"),
    ("references/collector.md", "### Gateway Configuration (Kafka Receiver)"),
    PROMETHEUS_EXAMPLE,
]


def main():
    for image in IMAGES:
        validate_image(image)
    validate_prometheus_migration(IMAGES[-1])


def documented_config(filename, heading):
    text = (ROOT / filename).read_text()
    section = text[text.index(heading):]
    return re.search(r"```yaml\n(.*?)```", section, re.S).group(1)


def validate_config(image, label, config, *, gate=None, expected_errors=()):
    command = [
        "docker", "run", "--rm", "-i", "--network", "none",
        "--env", "KAFKA_USERNAME=example", "--env", "KAFKA_PASSWORD=example", image,
    ]
    if gate is not None:
        command.append(f"--feature-gates={gate}")
    command.extend(["validate", "--config=file:/dev/stdin"])
    result = subprocess.run(command, input=config, text=True, capture_output=True, timeout=180)
    output = result.stdout + result.stderr
    passed = (
        result.returncode != 0 and all(error in output for error in expected_errors)
        if expected_errors else result.returncode == 0
    )
    print(f"{image}: {label}: {'PASS' if passed else 'FAIL'}", flush=True)
    if not passed:
        raise SystemExit(output or f"Unexpected validation result: {result.returncode}")


def validate_image(image):
    for filename, heading in EXAMPLES:
        validate_config(image, f"{filename}: {heading}", documented_config(filename, heading))


def validate_prometheus_migration(image):
    migrated = documented_config(*PROMETHEUS_EXAMPLE)
    legacy = yaml.safe_load(migrated)
    exporter = legacy["exporters"]["prometheus"]
    exporter.pop("resource_constant_labels")
    exporter["resource_to_telemetry_conversion"] = {"enabled": True}
    legacy_yaml = yaml.safe_dump(legacy)
    legacy_gate = "-exporter.prometheus.DisableResourceToTelemetryConversion"
    validate_config(image, "legacy conversion rejected by default", legacy_yaml,
                    expected_errors=("resource_to_telemetry_conversion is disabled",))
    validate_config(image, "temporary legacy rollback", legacy_yaml, gate=legacy_gate)

    for key in ("enabled", "exclude_service_attributes"):
        invalid = yaml.safe_load(migrated)
        invalid["exporters"]["prometheus"]["resource_constant_labels"][key] = True
        validate_config(image, f"legacy {key} rejected in new section", yaml.safe_dump(invalid),
                        expected_errors=("not supported under resource_constant_labels",))

    exporter["resource_constant_labels"] = {"included": ["service.instance.id"]}
    validate_config(image, "mixed sections rejected even with rollback", yaml.safe_dump(legacy),
                    gate=legacy_gate, expected_errors=("cannot configure both",))
    validate_config(image, "stable suffix gate cannot be disabled", migrated,
                    gate="-exporter.prometheusexporter.DisableAddMetricSuffixes",
                    expected_errors=("exporter.prometheusexporter.DisableAddMetricSuffixes", "stable"))


if __name__ == "__main__":
    main()
