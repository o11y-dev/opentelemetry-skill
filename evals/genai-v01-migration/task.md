# Migrate mixed GenAI telemetry to standalone v0.1.0

Our Python assistant has a manually instrumented inference client that can report
billable token usage, but sometimes returns no usage or fails before a response.
We also ingest native Copilot telemetry using `gen_ai.client.token.usage` and a
vendor-specific content-capture boolean. The backend sums tokens from both agent
and inference spans, adds cache counts to the input total, and treats missing
usage as a free request.

Update the manual instrumentation and dashboard design for the released GenAI
conventions v0.1.0. Explain operation histograms versus usage counters, missing
usage and failed requests, duration names, and migration of cache/agent fields.
We load Agent Skills through tools: which span and metadata should we use?
Keep content off by default and explain how structured content could later be
enabled safely without assuming our instrumentors already implement the release.
Do not replace vendor-native names merely to match a newer specification.
