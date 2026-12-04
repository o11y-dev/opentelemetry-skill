# OpenTelemetry Security & Compliance

## Overview

Security in observability systems is critical: telemetry data often contains sensitive information (PII, credentials, business logic), and the collector itself is a privileged component with broad network access. This reference provides comprehensive guidance on PII redaction, TLS configuration, authentication, and extension security.

## Table of Contents

1. [Data Redaction & Sanitization](#data-redaction--sanitization)
2. [TLS & Encryption](#tls--encryption)
3. [Platform-Specific TLS Configuration](#platform-specific-tls-configuration)
4. [Authentication & Authorization](#authentication--authorization)
5. [Extension Security](#extension-security)
6. [Least Privilege & RBAC](#least-privilege--rbac)
7. [Compliance Patterns](#compliance-patterns)

---

## Data Redaction & Sanitization

Agent prompt flags do not cover every payload: responses, raw API bodies, tool
arguments/results, guardian assessments, and identity have separate controls.
Inspect each signal before shared export; see [agent privacy controls](ai-agents.md).

### The PII Problem

Telemetry data frequently captures sensitive information:
- **HTTP headers**: `Authorization`, `Cookie`, `X-Api-Key`
- **URLs**: Query parameters with tokens, passwords
- **Database statements**: `INSERT INTO users (email, password) VALUES (...)`
- **Custom attributes**: Credit card numbers, SSNs, phone numbers

**Regulation**: GDPR, CCPA, PCI-DSS, HIPAA mandate PII protection.

> ⚠️ **Java auto-instrumentation logging capture (v2.30.0+)**: `opentelemetry-java-instrumentation` added `captureTemplate` and `captureArguments` options for additional logging libraries, which can export raw log message templates and parameters (`log.body.template`, `log.body.parameters`). Keep these disabled unless you have explicit redaction controls and data-governance approval.

### Redaction Strategies

| Strategy | Pros | Cons | Use Case |
|----------|------|------|----------|
| **Drop** | Complete removal | No context | Highly sensitive (passwords, SSNs) |
| **Hash** | Deterministic, correlation-friendly | Reversible with rainbow tables | User IDs, emails (for tracking) |
| **Mask** | Partial visibility | Fixed pattern | Credit cards (show last 4 digits) |
| **Truncate** | Preserves structure | Partial exposure | URLs (remove query params) |

### Configuration: Attributes Processor

```yaml
processors:
  attributes:
    actions:
      # Drop sensitive headers
      - key: http.request.header.authorization
        action: delete
      
      - key: http.request.header.cookie
        action: delete
      
      - key: http.request.header.x-api-key
        action: delete
      
      # Hash email addresses
      - key: user.email
        action: hash
      
      # Mask credit card numbers (keep last 4 digits)
      - key: payment.card_number
        action: update
        value: "****-****-****-1234"
      
      # Drop entire span if it contains PII
      - key: contains_pii
        action: delete
        value: "true"
```

### Configuration: Redaction Processor (Contrib)

The `redaction` processor uses regex patterns to automatically detect and redact PII:

```yaml
processors:
  redaction:
    allowed_keys:
      - http.request.method
      - http.response.status_code
      - http.route
    
    blocked_values:
      # Credit card patterns (Luhn algorithm compatible)
      - "\\b(?:\\d{4}[- ]?){3}\\d{4}\\b"
      
      # SSN pattern
      - "\\b\\d{3}-\\d{2}-\\d{4}\\b"
      
      # Email addresses
      - "\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Z|a-z]{2,}\\b"
      
      # AWS keys
      - "AKIA[0-9A-Z]{16}"
      
      # JWT tokens
      - "eyJ[A-Za-z0-9-_=]+\\.[A-Za-z0-9-_=]+\\.[A-Za-z0-9-_.+/=]+"
    
    summary: replace  # Options: replace, silent

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, redaction, batch]
      exporters: [otlp]
```

### SDK-Level Redaction (Best Practice)

Redact at the **source** (SDK) to prevent PII from ever leaving the application:

**Python**:
```python
from opentelemetry.sdk.trace import SpanProcessor
import re

class RedactionSpanProcessor(SpanProcessor):
    CREDIT_CARD_PATTERN = re.compile(r'\b(?:\d{4}[- ]?){3}\d{4}\b')
    
    def on_start(self, span, parent_context):
        pass
    
    def on_end(self, span):
        # Redact attributes
        for key, value in list(span.attributes.items()):
            if isinstance(value, str):
                if self.CREDIT_CARD_PATTERN.search(value):
                    span.set_attribute(key, "[REDACTED:CREDIT_CARD]")
        
        # Redact span name
        if self.CREDIT_CARD_PATTERN.search(span.name):
            span.update_name("[REDACTED:CREDIT_CARD]")

# Register processor
provider.add_span_processor(RedactionSpanProcessor())
```

**Go**:
```go
import (
    "regexp"
    sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

var creditCardPattern = regexp.MustCompile(`\b(?:\d{4}[- ]?){3}\d{4}\b`)

type RedactionSpanProcessor struct{}

func (p *RedactionSpanProcessor) OnStart(parent context.Context, s sdktrace.ReadWriteSpan) {}

func (p *RedactionSpanProcessor) OnEnd(s sdktrace.ReadOnlySpan) {
    for _, attr := range s.Attributes() {
        if str, ok := attr.Value.AsString(); ok {
            if creditCardPattern.MatchString(str) {
                s.SetAttribute(attr.Key, "[REDACTED:CREDIT_CARD]")
            }
        }
    }
}

provider.RegisterSpanProcessor(&RedactionSpanProcessor{})
```

### Common PII Patterns

| Data Type | Regex Pattern | Example |
|-----------|---------------|---------|
| **Credit Card** | `\b(?:\d{4}[- ]?){3}\d{4}\b` | 4111-1111-1111-1111 |
| **SSN** | `\b\d{3}-\d{2}-\d{4}\b` | 123-45-6789 |
| **Email** | `\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z\|a-z]{2,}\b` | user@example.com |
| **Phone (US)** | `\b\d{3}[-.]?\d{3}[-.]?\d{4}\b` | 555-123-4567 |
| **IP Address** | `\b(?:\d{1,3}\.){3}\d{1,3}\b` | 192.168.1.1 |
| **AWS Key** | `AKIA[0-9A-Z]{16}` | AKIAIOSFODNN7EXAMPLE |
| **JWT** | `eyJ[A-Za-z0-9-_=]+\.[A-Za-z0-9-_=]+\.` | eyJhbGciOiJIUzI1NiIsIn... |

---

## TLS & Encryption

### Why TLS?

**Without TLS**:
- Telemetry data (including credentials, PII) transmitted in plaintext
- Vulnerable to network sniffing and man-in-the-middle attacks

**With TLS**:
- ✅ Encrypted transport (AES-256-GCM)
- ✅ Authentication (verify collector identity)
- ✅ Integrity (prevent tampering)

### Receiver TLS Configuration

**Collector** (server-side TLS):

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
        tls:
          cert_file: /etc/otel/certs/server.crt
          key_file: /etc/otel/certs/server.key
          client_ca_file: /etc/otel/certs/ca.crt  # For mTLS
          min_version: "1.3"  # TLS 1.3 only
```

### Exporter TLS Configuration

**Collector** (client-side TLS):

```yaml
exporters:
  otlp:
    endpoint: backend.example.com:4317
    tls:
      insecure: false  # Enforce TLS
      ca_file: /etc/otel/certs/ca.crt
      cert_file: /etc/otel/certs/client.crt  # For mTLS
      key_file: /etc/otel/certs/client.key   # For mTLS
      insecure_skip_verify: false  # NEVER set to true in production
      server_name_override: "backend.example.com"  # For SNI
```

### Mutual TLS (mTLS)

**mTLS** ensures both client and server authenticate each other.

**Use case**: Multi-tenant environments, zero-trust networks

**Configuration**:

**Collector (server)**:
```yaml
receivers:
  otlp:
    protocols:
      grpc:
        tls:
          cert_file: /etc/otel/certs/server.crt
          key_file: /etc/otel/certs/server.key
          client_ca_file: /etc/otel/certs/ca.crt  # Verify client certificates
          client_auth_type: require_and_verify_client_cert
```

**SDK (client)**:
```python
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter

exporter = OTLPSpanExporter(
    endpoint="collector.example.com:4317",
    credentials=grpc.ssl_channel_credentials(
        root_certificates=open("/etc/otel/ca.crt", "rb").read(),
        private_key=open("/etc/otel/client.key", "rb").read(),
        certificate_chain=open("/etc/otel/client.crt", "rb").read(),
    ),
)
```

### Kubernetes TLS with cert-manager

**Automatically provision TLS certificates**:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: otel-collector-tls
spec:
  secretName: otel-collector-tls
  issuerRef:
    name: ca-issuer
    kind: ClusterIssuer
  dnsNames:
    - otel-collector.observability.svc.cluster.local
  privateKey:
    algorithm: RSA
    size: 2048
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: otel-collector
spec:
  template:
    spec:
      containers:
      - name: otel-collector
        volumeMounts:
        - name: tls
          mountPath: /etc/otel/certs
      volumes:
      - name: tls
        secret:
          secretName: otel-collector-tls
```

---

## Platform-Specific TLS Configuration

Different deployment environments require different approaches to certificate management, storage, and rotation. This section provides platform-specific guidance for configuring TLS/mTLS in your OpenTelemetry collector setup.

### Kubernetes: Secrets and Certificate Automation

For Kubernetes deployments, mount collector certificates from Kubernetes Secrets and automate certificate issuance with your platform's PKI tooling:

- **Storage**: Mount TLS certificates from Kubernetes Secrets
- **Renewal**: Use cert-manager, an external secrets operator, or your managed Kubernetes certificate workflow for rotation
- **Collector wiring**: See [setup-kubernetes.md](setup-kubernetes.md) for Kubernetes deployment patterns; use the Secret volume pattern shown above for TLS material

**Quick reference**: The Kubernetes example above shows the Deployment referencing a Secret-backed certificate volume. Add cert-manager `Certificate`/`Issuer` resources only if your cluster already uses cert-manager.

### AWS ECS: Secrets Manager & IAM

For ECS deployments, leverage AWS Secrets Manager for certificate management:

- **Certificate storage**: AWS Secrets Manager (encrypted with KMS)
- **Credential injection**: Environment variables or task role assumptions
- **Rotation**: Native AWS Secrets rotation policies
- **IAM policy**: Grant ECS task role `secretsmanager:GetSecretValue` on the secret ARN
- **Detailed setup**: See [setup-ecs.md](setup-ecs.md) for task definition configuration, IAM role binding, and cross-account certificate access patterns

**Quick reference**: ECS task definitions can pull certificates from Secrets Manager and inject them into container environment variables or volume mounts.

### Docker: Secrets & Volume Mounts

For Docker Compose or Docker Swarm deployments:

- **Certificate storage**: Docker secrets (Swarm) or volume-mounted files
- **Volume mounting**: `/etc/otel/certs` directory with read-only permissions
- **Ownership**: Run collector as non-root user (UID 10001) with restrictive file permissions
- **Detailed setup**: See [setup-docker.md](setup-docker.md) for Compose configurations, Swarm secret definitions, and secure volume mounting patterns

**Quick reference**: Docker secrets are mounted at `/run/secrets/` in Swarm mode, or use volume mounts with `./certs:/etc/otel/certs:ro`.

### Standalone VM: Filesystem-Based Management

For on-premises or VM-based deployments:

- **Certificate storage**: Filesystem at `/etc/otel/certs/` with restricted permissions (`0600` for keys, `0644` for certs)
- **Rotation**: Implement certificate rotation via cron jobs or configuration management tools (Ansible, Chef, Puppet)
- **Ownership**: Ensure files are owned by the collector service user (e.g., `otel:otel`)
- **Monitoring**: Track certificate expiration dates and send alerts
- **Detailed setup**: See [setup-vm.md](setup-vm.md) for self-hosted CA management, systemd service configuration, and automated renewal scripts

**Quick reference**: Use OpenSSL or Let's Encrypt client to generate and renew certificates; update collector config and reload service when certificates rotate.

---

## Authentication & Authorization

### Bearer Token Authentication

**Extension: bearertokenauth**

```yaml
extensions:
  bearertokenauth:
    scheme: "Bearer"
    token: "secret_token_here"  # Better: Use env var

receivers:
  otlp:
    protocols:
      grpc:
        auth:
          authenticator: bearertokenauth

service:
  extensions: [bearertokenauth]
```

**Environment variable (recommended)**:
```bash
export OTEL_BEARER_TOKEN="secret_token_here"
```

```yaml
extensions:
  bearertokenauth:
    token: ${OTEL_BEARER_TOKEN}
```

### Basic Authentication

```yaml
extensions:
  basicauth:
    username: "otel_user"
    password: "otel_password"  # Better: Use env var

receivers:
  otlp:
    protocols:
      http:
        auth:
          authenticator: basicauth
```

### OIDC Authentication

**Extension: oidcauth**

```yaml
extensions:
  oidc:
    issuer_url: https://auth.example.com
    client_id: otel-collector
    client_secret: ${OIDC_CLIENT_SECRET}
    audience: otel-api

receivers:
  otlp:
    protocols:
      grpc:
        auth:
          authenticator: oidc
```

### API Key Authentication

**Custom header authentication**:

```yaml
processors:
  filter:
    traces:
      span:
        - 'resource.attributes["http.request.header.x-api-key"] != "valid_key"'
```

---

## Extension Security

### Dangerous Extensions

| Extension | Port | Risk | Exposure Impact |
|-----------|------|------|-----------------|
| `pprof` | 1777 | **Critical** | Heap dumps, CPU profiling → DoS, memory disclosure |
| `zpages` | 55679 | **High** | Live trace data → PII exposure |
| `health_check` | 13133 | Low | Readiness status → minimal risk |

### Secure Configuration

❌ **NEVER do this**:
```yaml
extensions:
  pprof:
    endpoint: "0.0.0.0:1777"  # Exposed to entire network!
```

✅ **Always do this**:
```yaml
extensions:
  pprof:
    endpoint: "localhost:1777"  # Only accessible via kubectl port-forward
```

### Kubernetes NetworkPolicy

Block external access to debug extensions:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: otel-collector-netpol
spec:
  podSelector:
    matchLabels:
      app: otel-collector
  policyTypes:
  - Ingress
  ingress:
  # Allow OTLP traffic
  - from: []
    ports:
    - protocol: TCP
      port: 4317
    - protocol: TCP
      port: 4318
  
  # Block pprof and zpages
  - from:
    - podSelector:
        matchLabels:
          role: debug  # Only allow from specific debug pods
    ports:
    - protocol: TCP
      port: 1777
    - protocol: TCP
      port: 55679
```

### Accessing pprof Securely

**Using kubectl port-forward**:
```bash
kubectl port-forward -n observability svc/otel-collector 1777:1777

# In another terminal
go tool pprof http://localhost:1777/debug/pprof/heap
```

---

## Least Privilege & RBAC

### Kubernetes ServiceAccount

The collector requires specific RBAC permissions for k8s_attributes processor:

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: otel-collector
  namespace: observability
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: otel-collector
rules:
- apiGroups: [""]
  resources: ["pods", "namespaces", "nodes"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["apps"]
  resources: ["replicasets"]
  verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: otel-collector
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: otel-collector
subjects:
- kind: ServiceAccount
  name: otel-collector
  namespace: observability
```

**Principle**: Grant **only** the permissions required. Do not use `cluster-admin`.

### Pod Security Standards

**Restrict collector pods**:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: otel-collector
spec:
  serviceAccountName: otel-collector
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    fsGroup: 10001
    seccompProfile:
      type: RuntimeDefault
  containers:
  - name: otel-collector
    image: otel/opentelemetry-collector-contrib:0.151.0
    securityContext:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities:
        drop: ["ALL"]
    volumeMounts:
    - name: tmpfs
      mountPath: /tmp
  volumes:
  - name: tmpfs
    emptyDir: {}
```

---

## Compliance Patterns

### Signed telemetry

Collector Contrib 0.162 changes the signing processor's typed-value
canonicalization and adds `audit.integrity.signer`. Existing signatures can become
invalid across versions. Test verification of old and new records with the exact
producer/verifier versions before changing an audit pipeline. See the
[tagged release](https://github.com/open-telemetry/opentelemetry-collector-contrib/releases/tag/v0.162.0).

### Collector 0.166 configuration secrets

[Core 0.166](https://github.com/open-telemetry/opentelemetry-collector/releases/tag/v0.166.0)
fixes several configuration disclosure paths:

- TPM `auth` and `owner_auth` values are opaque and redacted like `key_pem`.
- HTTP configuration-provider diagnostics redact URI passwords.
- With the OpAMP extension's `reports_raw_config` enabled, unexpanded snapshots
  now mask leaves without a counterpart in marshaled configuration, including
  secrets below `enabled: false` sections and omitted zero-value fields. Nulls,
  booleans, and plain `${...}` provider references remain visible.

[Contrib 0.166](https://github.com/open-telemetry/opentelemetry-collector-contrib/releases/tag/v0.166.0)
also makes specific component credentials opaque (including signing/verification
keys and header-setter values). These changes do not guarantee that every
arbitrary configuration field or telemetry payload is secret-safe. Prefer secret
providers over inline values, restrict diagnostic/config-report access, and
verify redacted output with synthetic secrets in the exact build before enabling
reporting. The release notes do not by themselves establish an advisory severity
or an affected-version range.

### GDPR Compliance

**Requirements**:
1. **Data Minimization**: Collect only necessary data
2. **Right to be Forgotten**: Delete user data on request
3. **Transparency**: Document what data is collected

**Implementation**:
```yaml
processors:
  # Redact PII
  attributes:
    actions:
      - key: user.email
        action: hash
      - key: user.phone
        action: delete
  
  # Filter out specific users (for deletion requests)
  filter:
    traces:
      span:
        - 'attributes["user.id"] == "deleted_user_123"'
```

### PCI-DSS Compliance

**Requirement**: Never store credit card numbers, CVV, or full magnetic stripe data.

**Implementation**:
```yaml
processors:
  redaction:
    blocked_values:
      # Credit card (any brand)
      - "\\b(?:\\d{4}[- ]?){3}\\d{4}\\b"
      
      # CVV
      - "\\bcvv:\\s*\\d{3,4}\\b"
```

### HIPAA Compliance

**Requirement**: Encrypt PHI (Protected Health Information) in transit and at rest.

**Implementation**:
- ✅ Enable TLS 1.3 for all receivers/exporters
- ✅ Use persistent queues with encrypted storage (AWS EBS encryption, GCP disk encryption)
- ✅ Implement access controls (RBAC, NetworkPolicy)
- ✅ Enable audit logging

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        tls:
          min_version: "1.3"

exporters:
  otlp:
    endpoint: backend.example.com:4317
    tls:
      insecure: false
      ca_file: /etc/otel/ca.crt

extensions:
  file_storage:
    directory: /mnt/encrypted-volume/otel  # Encrypted EBS/disk
```

---

## Reference Links

- **Security Documentation**: https://opentelemetry.io/docs/specs/otel/protocol/exporter/#security
- **Authentication Guide**: https://opentelemetry.io/docs/collector/configuration/#authentication
- **TLS Configuration**: https://opentelemetry.io/docs/specs/otel/protocol/exporter/#tls-configuration
- **Attributes Processor**: https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/attributesprocessor
- **Redaction Processor**: https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/redactionprocessor

---

## Summary

✅ **Redact PII** at the SDK or collector using attributes/redaction processors
✅ **Enable TLS** for all receivers and exporters (min version: 1.3)
✅ **Use mTLS** in zero-trust or multi-tenant environments
✅ **Never expose pprof/zpages** on `0.0.0.0`—bind to `localhost` only
✅ **Use RBAC** with least privilege for Kubernetes collectors
✅ **Implement NetworkPolicy** to restrict access to debug endpoints
✅ **Monitor for PII exposure** with automated scanning (regex patterns)
✅ **Document compliance** requirements (GDPR, PCI-DSS, HIPAA)

**Security is not a feature—it's a foundational requirement for observability systems handling production data.**
