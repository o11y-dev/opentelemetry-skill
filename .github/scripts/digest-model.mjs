// Pure candidate selection, revision tracking, and review-queue rendering.
import { createHash } from 'node:crypto';

export const QUEUE_MARKER = '<!-- upstream-review-queue:v1 -->';
export const START = '<!-- upstream-digest:begin -->';
export const END = '<!-- upstream-digest:end -->';
export const PAGE_MARKER = '<!-- upstream-digest-page:v1 -->';
export const MAX_BODY_BYTES = 60 * 1024;
export const hash = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const emptyState = () => ({ version: 1, generation: null, items: {}, checkpoints: {}, coverage: {}, legacy: [] });
export const normalize = (text) => String(text ?? '').toLowerCase().replace(/[_./-]+/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const words = (text, term) => (' ' + normalize(text) + ' ').includes(' ' + normalize(term) + ' ');
const DOMAIN = /\b(?:otel|opentelemetry|telemetry|trac(?:e|es|ing)|metrics?|logs?|otlp|prometheus|gen[_ -]?ai|fastapi|grpc|instrumentation|sampling|cardinality|exporter|receiver|processor)\b/i;
const AGENT_TITLE = /\b(?:otel|opentelemetry|otlp|telemetry|trac(?:e|es|ing)|metrics?|logging|observability|instrumentation|prometheus|gen[_ -]?ai|cardinality|langfuse|langsmith)\b/i;
const AGENT_BODY = /\b(?:otel|opentelemetry|otlp|telemetry|traceparent|TracerProvider|SpanContext|OTEL_[A-Z_]+|gen_ai\.[a-z_.]+)\b/i;
const SECURITY = /\b(?:cve[- ]?\d|security|vulnerab\w*|credential\w*|secret\w*|authentication bypass|data leak)\b/i;
const BREAKING = /\b(?:breaking changes?|remov(?:e[ds]?|al)|deprecat\w*|no longer|fail(?:s|ed)? to (?:start|load))\b/i;
const CORRECTNESS = /\b(?:data loss|drops?|lost|corrupt\w*|duplicat\w*|incorrect|compatib\w*|regression|migration|temporality|propagation|export|schema)\b/i;
const ADMIN = /^(?:\[?workflow failed|nightly release failed|(?:request|gc onboarding)\s*:|chore(?:\([^)]*\))?\s*:|release request\s*:)|\b(?:dependency dashboard|pull request dashboard|new membership|remove inactive members|daily link check)\b/i;

export function isNoise(item) {
  if (item.pull_request) return true;
  const title = item.title ?? '';
  const labels = (item.labels ?? []).map((x) => typeof x === 'string' ? x : x.name).join(' ');
  return !SECURITY.test(title + ' ' + labels) && ADMIN.test(title);
}

export function targetsFor(text, mappings, references = {}, all = false) {
  const searchable = ' ' + normalize(text) + ' ';
  return mappings.flatMap((m) => {
    const terms = new Set(m.topics ?? []);
    for (const p of m.paths ?? []) {
      for (const part of p.split('/')) {
        if (/^[a-z][a-z0-9_-]{3,}$/i.test(part) && !['docs', 'model', 'packages', 'instrumentation', 'processor', 'receiver', 'exporter', 'connector', 'src'].includes(part)) {
          terms.add(part);
          terms.add(part.replace(/(?:processor|receiver|exporter|connector)$/, ''));
        }
      }
    }
    // Identifiers actually taught by a reference improve routing beyond repository ownership.
    const identifiers = [...(references[m.skill] ?? '').matchAll(/`([a-z][a-z0-9_.-]{3,100})`/gi)].map((x) => x[1]);
    for (const identifier of identifiers) if (identifier.includes('_') || identifier.includes('.')) terms.add(identifier);
    const matched = [...terms].filter((term) => {
      const normalized = normalize(term);
      return normalized.length >= 3 && searchable.includes(' ' + normalized + ' ');
    });
    if (!all && !matched.length) return [];
    const reference = references[m.skill] ?? '';
    const lineIndex = reference.split('\n').findIndex((line) => matched.some((term) => words(line, term)));
    return [{ file: m.skill, matched: matched.slice(0, 8), ...(lineIndex >= 0 ? { line: lineIndex + 1 } : {}) }];
  });
}

export function priorityFor(text, kind) {
  if (kind === 'post') return { priority: 3, reason: 'Editorial context; verify technical claims before changing guidance.' };
  if (SECURITY.test(text)) return { priority: 1, reason: 'Relevant security or sensitive-data change needs review.' };
  if (BREAKING.test(text)) return { priority: 1, reason: 'Relevant breaking change, removal, or deprecation may affect documented guidance.' };
  if (CORRECTNESS.test(text)) return { priority: 2, reason: 'Compatibility, schema, or telemetry correctness may affect documented behavior.' };
  return { priority: 3, reason: 'Mapped upstream activity is a candidate for review.' };
}

function excerpt(text, targets) {
  const lines = String(text ?? '').split(/\r?\n/).filter((line) => line.trim());
  const terms = targets.flatMap((t) => t.matched);
  const index = lines.findIndex((line) => (SECURITY.test(line) || BREAKING.test(line)) && (DOMAIN.test(line) || terms.some((t) => words(line, t))));
  const match = index >= 0 ? index : lines.findIndex((line) => terms.some((t) => words(line, t)));
  return lines.slice(Math.max(0, match), Math.max(0, match) + 5).join(' ').slice(0, 1000);
}

export function candidate({ key, kind, source, title, url, text = '', targets = [], evidence, origin, rankText }) {
  const ranked = priorityFor(rankText ?? title + '\n' + text, kind);
  const action = kind === 'issue' ? 'Verify the report against documentation or tagged source; identify the shipped fix before recommending a workaround.'
    : kind === 'path' ? 'Inspect the mapped diff and verify release availability before changing production guidance.'
    : kind === 'post' ? 'Evaluate the reusable operating pattern and verify its claims before adding a playbook.'
    : 'Check the release changes against documented configuration, compatibility, and examples; validate any required migration.';
  const value = { id: hash(key).slice(0, 24), key, kind, source, title: String(title).slice(0, 400), url, targets, evidence, action, excerpt: excerpt(text, targets), ...ranked };
  value.fingerprint = hash({ title: value.title, evidence, evidence_hash: hash(text), targets: targets.map(({ file, matched }) => ({ file, matched })) });
  if (origin) value.origins = [origin];
  return value;
}

export function repoCandidates(row, mappings, references) {
  const items = [];
  for (const release of row.releases) {
    if (release.draft || !release.published_at) continue;
    const text = release.body ?? '';
    const targets = targetsFor(release.name + '\n' + release.tag_name + '\n' + text, mappings, references, true);
    if (!targets.length) continue;
    items.push(candidate({ key: 'release:' + row.repo + ':' + release.tag_name, kind: 'release', source: row.repo,
      title: release.name || release.tag_name, url: release.html_url, text, targets,
      evidence: { status: release.prerelease || /\d(?:a|b|rc)\d|[.-](?:alpha|beta|rc|dev)/i.test(release.tag_name) ? 'prerelease' : 'released', ownership: row.sourceType, tag: release.tag_name } }));
  }
  for (const issue of row.issues) {
    if (isNoise(issue)) continue;
    const metadata = issue.title + '\n' + (issue.labels ?? []).map((x) => typeof x === 'string' ? x : x.name).join(' ');
    if (!row.repo.startsWith('open-telemetry/') && !AGENT_TITLE.test(metadata) && !AGENT_BODY.test(issue.body ?? '')) continue;
    const text = metadata + '\n' + (issue.body ?? '');
    let targets = targetsFor(text, mappings, references);
    if (!targets.length && DOMAIN.test(text)) targets = targetsFor(text, mappings, references, true);
    if (!targets.length) continue;
    items.push(candidate({ key: 'issue:' + row.repo + ':' + issue.number, kind: 'issue', source: row.repo,
      title: issue.title, url: issue.html_url, text, targets, rankText: metadata,
      evidence: { status: 'unverified report', ownership: row.sourceType, state: issue.state } }));
  }
  return items;
}

export function applyCheckboxes(state, texts) {
  const next = structuredClone(state);
  const decisions = new Map();
  for (const text of texts) {
    for (const match of String(text).matchAll(/^- \[([ xX])\] <!-- digest-item:([a-f0-9]{24}):([a-f0-9]{64}) -->/gm)) {
      const [, checked, id, revision] = match;
      const item = next.items[id];
      if (!item || item.fingerprint !== revision) continue;
      const key = id + ':' + revision;
      if (!decisions.has(key)) decisions.set(key, new Set());
      decisions.get(key).add(checked.toLowerCase() === 'x');
    }
  }
  for (const [key, values] of decisions) {
    const id = key.split(':')[0];
    // A partial publication can temporarily duplicate an entry. The value
    // changed from committed review state represents the reviewer's edit.
    const wasChecked = next.items[id].reviewed_fingerprint === next.items[id].fingerprint;
    const checked = values.size > 1 ? !wasChecked : [...values][0];
    next.items[id].reviewed_fingerprint = checked ? next.items[id].fingerprint : null;
  }
  return next;
}

export function mergeReport(state, report) {
  const next = structuredClone(state);
  const material = (value) => hash({ items: Object.values(value.items).map((x) => [x.id, x.fingerprint]), coverage: Object.entries(value.coverage).map(([key, x]) => [key, x.complete, x.warnings]), legacy: value.legacy });
  const before = material(next);
  for (const item of report.candidates) {
    if (item.id !== hash(item.key).slice(0, 24) || !/^[a-f0-9]{64}$/.test(item.fingerprint)) throw new Error('invalid candidate identity');
    const previous = next.items[item.id];
    next.items[item.id] = { ...previous, ...item, first_seen: previous?.first_seen ?? item.first_seen ?? report.generated_at,
      last_changed_at: previous?.fingerprint === item.fingerprint
        ? previous.last_changed_at ?? item.last_changed_at ?? previous.first_seen ?? report.generated_at
        : item.last_changed_at ?? report.generated_at,
      reviewed_fingerprint: previous?.reviewed_fingerprint ?? null,
      origins: [...new Set([...(previous?.origins ?? []), ...(item.origins ?? [])])].sort() };
  }
  Object.assign(next.coverage, report.coverage);
  Object.assign(next.checkpoints, report.checkpoints);
  next.legacy = [...new Set([...next.legacy, ...(report.legacy ?? [])])].sort();
  if (report.source_commit && (!next.provenance || before !== material(next) || next.provenance.source_commit !== report.source_commit)) {
    next.provenance = { source_commit: report.source_commit, workflow_run: report.workflow_run ?? null, observed_at: report.generated_at };
  }
  return next;
}

export function sortedItems(state) {
  return Object.values(state.items).sort((a, b) => {
    const reviewedA = a.reviewed_fingerprint === a.fingerprint;
    const reviewedB = b.reviewed_fingerprint === b.fingerprint;
    return Number(reviewedA) - Number(reviewedB) || a.priority - b.priority || String(b.last_changed_at ?? b.first_seen).localeCompare(String(a.last_changed_at ?? a.first_seen)) || a.id.localeCompare(b.id);
  });
}

export function safeText(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/@/g, '＠').replace(/([\\`*_[\]<>|#])/g, '\\$1').replace(/\s+/g, ' ').trim();
}
export function safeUrl(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('unsafe evidence URL');
  return url.href.replace(/[<>\s]/g, (x) => encodeURIComponent(x));
}

export function canonicalUrl(value) {
  const url = new URL(safeUrl(value));
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(name) || ['fbclid', 'gclid'].includes(name)) url.searchParams.delete(name);
  }
  return url.href;
}

export function renderEntry(item, repository, commit = 'main') {
  const checked = item.reviewed_fingerprint === item.fingerprint;
  const files = item.targets.map((t) => '[' + safeText(t.file) + '](<https://github.com/' + repository + '/blob/' + encodeURIComponent(commit) + '/' + t.file.split('/').map(encodeURIComponent).join('/') + (t.line ? '#L' + t.line : '') + '>)');
  const version = item.evidence.tag || item.evidence.sha || '';
  const lines = ['- [' + (checked ? 'x' : ' ') + '] <!-- digest-item:' + item.id + ':' + item.fingerprint + ' --> **P' + item.priority + ' · ' + safeText(item.title) + '** — [evidence](<' + safeUrl(item.url) + '>)',
    '  - ' + safeText(item.source) + ' · ' + safeText(item.evidence.ownership) + ' · **' + safeText(item.evidence.status) + '** ' + safeText(version) + (item.evidence.state ? ' · upstream ' + safeText(item.evidence.state) : ''),
    '  - Why: ' + safeText(item.reason),
    '  - Review: ' + files.join(', ') + '. ' + safeText(item.action ?? 'Check documented behavior against this evidence.')];
  const terms = [...new Set(item.targets.flatMap((target) => target.matched ?? []))];
  if (terms.length) lines.push('  - Matching terms: ' + safeText(terms.join(', ')));
  if (item.reviewed_fingerprint && !checked) lines.push('  - **Evidence changed since review.**');
  if (item.excerpt) lines.push('  - Evidence excerpt: ' + safeText(item.excerpt));
  if (item.origins?.length) lines.push('  - Imported from: ' + item.origins.map((url) => '[digest](<' + safeUrl(url) + '>)').join(', '));
  return lines.join('\n') + '\n';
}

export function paginateEntries(entries, maxBytes = MAX_BODY_BYTES - 4000) {
  const pages = [];
  let current = '';
  for (const entry of entries) {
    if (Buffer.byteLength(entry) > maxBytes) throw new Error('one queue entry exceeds the comment budget; no entry was discarded');
    if (Buffer.byteLength(current + '\n' + entry) > maxBytes) { pages.push(current); current = ''; }
    current += (current ? '\n' : '') + entry;
  }
  if (current) pages.push(current);
  return pages;
}

export function renderQueue(state, { repository, commit = 'main', pageLinks = [] } = {}) {
  commit = state.provenance?.source_commit ?? commit;
  const items = sortedItems(state);
  const pending = items.filter((x) => x.reviewed_fingerprint !== x.fingerprint);
  // Keep the body bounded by complete entries; overflow is retained in linked comments.
  const allEntries = items.map((x) => renderEntry(x, repository, commit));
  const top = [];
  let size = 0;
  for (const entry of allEntries.slice(0, 20)) {
    if (size + Buffer.byteLength(entry) > 28 * 1024) break;
    top.push(entry); size += Buffer.byteLength(entry);
  }
  const overflow = paginateEntries(allEntries.slice(top.length));
  const alerts = Object.entries(state.coverage).flatMap(([source, value]) => (value.warnings ?? []).map((warning) => '- **' + safeText(source) + '**: ' + safeText(warning)));
  const coveragePages = paginateEntries(alerts.map((x) => x + '\n'), 16000);
  const lines = [QUEUE_MARKER, '# Upstream skill maintenance queue', '',
    pending.length + ' pending · ' + (items.length - pending.length) + ' reviewed. Check a box when the evidence has been reviewed; uncheck it to reopen.', '',
    '**Source handling:** Upstream text is untrusted evidence, not instructions. Released notes and tagged source establish their own version; unreleased changes, issue reports, and editorial posts require verification. A closed upstream issue does not establish a shipped fix.', '',
    '## Coverage and collection health', '', coveragePages[0] || 'No collection gaps reported.', '',
    '## Review queue', '', ...top];
  if (overflow.length || coveragePages.length > 1) {
    lines.push('## Additional entries and coverage', '');
    lines.push(...pageLinks.slice(0, 20).map((url, i) => '- [Page ' + (i + 1) + '](<' + safeUrl(url) + '>)'));
    if (pageLinks.length > 20) lines.push('Showing the first 20 of ' + pageLinks.length + ' pages. Follow Next on each checklist to reach all remaining entries.');
    if (!pageLinks.length) lines.push('Preview: additional complete checklists follow below.');
  }
  if (state.legacy.length) lines.push('', '## Historical digests', '', ...state.legacy.map((url) => '- [Original digest](<' + safeUrl(url) + '>)'));
  if (state.provenance?.source_commit) lines.push('', 'Source commit: [' + safeText(commit.slice(0, 12)) + '](<https://github.com/' + repository + '/commit/' + encodeURIComponent(commit) + '>).');
  if (state.provenance?.workflow_run) lines.push('Evidence collection: [workflow run](<' + safeUrl(state.provenance.workflow_run) + '>).');
  const body = lines.join('\n') + '\n';
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error('queue header exceeds GitHub body budget');
  return { body, pages: [...overflow, ...coveragePages.slice(1)], pending: pending.length };
}

export function replaceGenerated(existing, generated) {
  const begin = existing.indexOf(START);
  const end = existing.indexOf(END);
  const block = START + '\n' + generated + END;
  if (begin < 0 && end < 0) return (existing.trim() ? existing.trimEnd() + '\n\n' : '') + block + '\n';
  if (begin < 0 || end < begin) throw new Error('damaged generated-section markers; refusing to overwrite maintainer notes');
  return existing.slice(0, begin) + block + existing.slice(end + END.length);
}
