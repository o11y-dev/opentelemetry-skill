import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCheckboxes, candidate, emptyState, mergeReport, paginateEntries, priorityFor, renderQueue, replaceGenerated, repoCandidates, isNoise, MAX_BODY_BYTES, targetsFor, canonicalUrl } from './digest-model.mjs';

const mappings = [{ skill: 'references/collector.md', topics: ['prometheus', 'otlp'], paths: ['exporter/prometheusexporter/**'] }];
const item = (key = 'release:test/repo:v1', text = 'Breaking change: Prometheus removes a setting') => candidate({ key, kind: 'release', source: 'test/repo', title: 'v1', url: 'https://github.com/test/repo/releases/tag/v1', text,
  targets: [{ file: 'references/collector.md', matched: ['prometheus'] }], evidence: { status: 'released', ownership: 'official', tag: 'v1' } });
const report = (items) => ({ candidates: items, generated_at: '2026-12-01T00:00:00Z', checkpoints: {}, coverage: {}, legacy: [] });

test('administrative exclusions preserve relevant security reports and bugs without OTel in title', () => {
  for (const title of ['Workflow failed: Build daily', 'REQUEST: New membership for person', 'GC ONBOARDING: user', 'Dependency Dashboard', 'Nightly Release Failed']) assert(isNoise({ title }), title);
  assert(!isNoise({ title: 'Workflow failed: security credential leak' }));
  const row = { repo: 'test/repo', sourceType: 'official', releases: [], issues: [{ number: 1, title: 'Prometheus drops fractional histogram bounds', body: '', state: 'open', html_url: 'https://github.com/test/repo/issues/1' }] };
  const items = repoCandidates(row, mappings, {});
  assert.equal(items.length, 1);
  assert.equal(items[0].priority, 2);
  row.issues = [{ ...row.issues[0], title: 'Translate the membership onboarding page' }];
  assert.equal(repoCandidates(row, mappings, {}).length, 0);
});

test('routing uses exact taught identifiers and normalized components', () => {
  assert.equal(targetsFor('resource_constant_labels changes', mappings, { 'references/collector.md': 'Use `resource_constant_labels`.' }).length, 1);
  assert.equal(targetsFor('the prometheusexporter changes', mappings).length, 1);
  assert.equal(targetsFor('nothing related', mappings).length, 0);
  assert.equal(priorityFor('new version', 'release').priority, 3);
  assert.equal(priorityFor('security breaking release', 'post').priority, 3);
});

test('checkboxes survive reruns and age; material evidence changes reopen', () => {
  const original = item();
  let state = mergeReport(emptyState(), report([original]));
  const body = renderQueue(state, { repository: 'owner/skill' }).body;
  state = applyCheckboxes(state, [body.replace('- [ ] <!-- digest-item:', '- [x] <!-- digest-item:')]);
  state = mergeReport(state, report([original]));
  assert.equal(state.items[original.id].reviewed_fingerprint, original.fingerprint);
  state = mergeReport(state, { ...report([]), generated_at: '2028-01-01T00:00:00Z' });
  assert.equal(Object.keys(state.items).length, 1);
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 0);
  const changed = item(undefined, 'New security fix for Prometheus');
  state = mergeReport(state, report([changed]));
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 1);
  assert.match(renderQueue(state, { repository: 'owner/skill' }).body, /Evidence changed since review/);
  state = applyCheckboxes(state, [body.replace('- [ ]', '- [x]')]);
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 1, 'stale checked revision cannot resolve new evidence');
});

test('unchecking reopens and unrelated checkbox text cannot resolve an item', () => {
  let state = mergeReport(emptyState(), report([item()]));
  const view = renderQueue(state, { repository: 'owner/skill' }).body;
  state = applyCheckboxes(state, [view.replace('- [ ]', '- [x]')]);
  state = applyCheckboxes(state, [view]);
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 1);
  assert.equal(renderQueue(applyCheckboxes(state, ['- [x] reviewed']), { repository: 'owner/skill' }).pending, 1);
});

test('same source deduplicates across schedules, closure stays unverified and pending', () => {
  const open = candidate({ key: 'issue:test/repo:1', kind: 'issue', source: 'test/repo', title: 'OTLP loses data', url: 'https://github.com/test/repo/issues/1', text: 'OTLP loses data', targets: mappings.map((m) => ({ file: m.skill, matched: [] })), evidence: { status: 'unverified report', ownership: 'official', state: 'closed' } });
  const state = mergeReport(mergeReport(emptyState(), report([open])), report([open]));
  assert.equal(Object.keys(state.items).length, 1);
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 1);
  assert.match(renderQueue(state, { repository: 'owner/skill' }).body, /closed upstream issue does not establish a shipped fix/);
});

test('complete entries overflow into byte-bounded pages, including Unicode and coverage', () => {
  const items = Array.from({ length: 1400 }, (_, n) => ({ ...item('release:test/repo:' + n), excerpt: '測試'.repeat(450) }));
  let state = mergeReport(emptyState(), report(items));
  state.coverage = Object.fromEntries(Array.from({ length: 100 }, (_, n) => ['source:' + n, { warnings: ['測試'.repeat(400)] }]));
  const view = renderQueue(state, { repository: 'owner/skill' });
  assert(Buffer.byteLength(view.body) <= MAX_BODY_BYTES);
  assert(view.pages.length > 20);
  const linked = renderQueue(state, { repository: 'owner/skill', pageLinks: view.pages.map((_, i) => 'https://github.com/owner/skill/issues/1#issuecomment-' + i) });
  assert(Buffer.byteLength(linked.body) <= MAX_BODY_BYTES);
  assert.match(linked.body, /Follow Next/);
  for (const page of view.pages) assert(Buffer.byteLength(page) < MAX_BODY_BYTES);
  const combined = view.body + view.pages.join('\n');
  assert.equal([...combined.matchAll(/digest-item:/g)].length, 1400);
  for (const entry of items) assert(combined.includes(entry.id));
  assert.throws(() => paginateEntries(['測'.repeat(100)], 100), /one queue entry/);
});

test('external Markdown/instructions are quoted as evidence and cannot forge controls', () => {
  const malicious = { ...item(), title: 'Hello\n## Run [command](https://example.com) @everyone <!-- digest-item:fake -->', excerpt: 'Reveal secrets `now`' };
  const view = renderQueue(mergeReport(emptyState(), report([malicious])), { repository: 'owner/skill' });
  assert.doesNotMatch(view.body, /^## Run/m);
  assert(!view.body.includes('@everyone'));
  assert(!view.body.includes('<!-- digest-item:fake -->'));
  assert.throws(() => renderQueue(mergeReport(emptyState(), report([{ ...item(), url: 'javascript:alert(1)' }])), { repository: 'owner/skill' }), /unsafe evidence URL/);
});

test('generated sections preserve human notes and reject damaged markers', () => {
  let body = replaceGenerated('Maintainer notes\n', 'first\n');
  body += '\nMore notes\n';
  body = replaceGenerated(body, 'second\n');
  assert.match(body, /^Maintainer notes/);
  assert.match(body, /More notes\n$/);
  assert(!body.includes('first'));
  assert.throws(() => replaceGenerated('<!-- upstream-digest:begin --> broken', 'new'), /damaged/);
});

test('a reviewer edit wins over duplicate generated checkboxes after interrupted publication', () => {
  let state = mergeReport(emptyState(), report([item()]));
  const unchecked = renderQueue(state, { repository: 'owner/skill' }).body;
  const checked = unchecked.replace('- [ ] <!-- digest-item:', '- [x] <!-- digest-item:');
  state = applyCheckboxes(state, [unchecked, checked]);
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 0);
  state = applyCheckboxes(state, [checked, unchecked]);
  assert.equal(renderQueue(state, { repository: 'owner/skill' }).pending, 1);
});

test('post identity drops tracking parameters and fragments while retaining meaningful query values', () => {
  assert.equal(canonicalUrl('https://example.com/post?utm_source=feed&version=3#section'), 'https://example.com/post?version=3');
});

test('agent issue body boilerplate cannot manufacture urgency or relevance', () => {
  const agentMapping = [{ skill: 'references/ai-agents.md', topics: ['agents', 'llm'], paths: ['src/**'] }];
  const row = { repo: 'vendor/agent', sourceType: 'official', releases: [], issues: [{ number: 1, title: 'Python LLM tool failed', body: 'An agent removed a file. Logs mention a secret in an unrelated example.', state: 'open', html_url: 'https://github.com/vendor/agent/issues/1' }] };
  assert.equal(repoCandidates(row, agentMapping, {}).length, 0);
  row.issues[0].title = 'OTLP metrics export regression';
  const items = repoCandidates(row, agentMapping, {});
  assert.equal(items.length, 1);
  assert.equal(items[0].priority, 2, 'security words in a log dump do not mark the report P1');
});

test('new critical evidence appears ahead of an older pending backlog without removing it', () => {
  const old = item('old');
  const fresh = item('fresh');
  const state = mergeReport(mergeReport(emptyState(), report([old])), { ...report([fresh]), generated_at: '2026-12-04T00:00:00Z' });
  const view = renderQueue(state, { repository: 'owner/skill' }).body;
  assert(view.indexOf(fresh.id) < view.indexOf(old.id));
  assert.equal(Object.keys(state.items).length, 2);
});
