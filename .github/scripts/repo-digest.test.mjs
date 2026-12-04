import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { collectRepo, collectIssues, selectRepos, sourceType, sinceFor } from './repo-digest.mjs';
import { dueFrequencies, parseYaml } from './upstream-config.mjs';
import { githubClient, listPages, readLimited } from './github-client.mjs';

const now = new Date('2026-12-04T12:00:00Z');
const release = (tag, overrides = {}) => ({ tag_name: tag, html_url: 'https://github.com/test/repo/releases/tag/' + tag, published_at: now.toISOString(), draft: false, prerelease: false, ...overrides });
const issue = (number) => ({ number, title: 'Prometheus loses data', state: 'open', html_url: 'https://github.com/test/repo/issues/' + number });

test('daily includes critical watches once; critical does not alter candidate impact', () => {
  const config = { frequencies: { daily: ['a'], weekly: ['b'], monthly: ['c'] } };
  const mappings = [{ priority: 'critical', watches: [{ repo: 'a' }, { repo: 'd' }, { repo: 'd' }] }];
  assert.deepEqual(selectRepos(config, mappings, 'daily'), ['a', 'd']);
  assert.deepEqual(selectRepos(config, mappings, 'weekly'), ['b']);
  assert.throws(() => selectRepos(config, mappings, 'unknown'), /unknown frequency/);
});

test('real mapping source membership remains classified and mapped', async () => {
  const config = JSON.parse(await readFile(new URL('./repos.json', import.meta.url)));
  const yaml = parseYaml(await readFile(new URL('../upstream-map.yaml', import.meta.url), 'utf8'));
  const monitored = new Set(Object.values(config.frequencies).flat());
  const mapped = new Set(yaml.mappings.flatMap((m) => m.watches.map((w) => w.repo)));
  assert.deepEqual([...mapped].sort(), [...monitored].sort());
  for (const repo of monitored) assert.notEqual(sourceType(repo, config), 'unclassified', repo);
  assert.equal(sourceType('MICROSOFT/vscode', config), 'official');
  assert.equal(sourceType('unknown/opentelemetry-collector', config), 'unclassified');
  assert(config.frequencies.daily.includes('open-telemetry/opentelemetry-python-genai'));
});

test('coordinator catches missed UTC weekly/monthly periods and uses overlap after outages', () => {
  assert.deepEqual(dueFrequencies({ checkpoints: {} }, now), ['daily', 'weekly', 'monthly']);
  const checkpoints = { 'cadence:daily': { checked_at: now.toISOString() }, 'cadence:weekly': { checked_at: '2026-11-30T12:00:00Z' }, 'cadence:monthly': { checked_at: '2026-12-01T12:00:00Z' } };
  assert.deepEqual(dueFrequencies({ checkpoints }, now), []);
  assert.deepEqual(dueFrequencies({ checkpoints }, new Date('2027-01-01T00:00:00Z')), ['daily', 'weekly', 'monthly']);
  assert.equal(sinceFor({ checked_at: '2026-10-01T00:00:00Z' }, 'daily', now), '2026-09-30T00:00:00.000Z');
});

const gql = (field, items, { more = false, cursor = null, errors } = {}) => ({ data: { repository: { [field]: { nodes: items, pageInfo: { hasNextPage: more, endCursor: cursor } } } }, ...(errors ? { errors } : {}) });
const issueNode = (number) => ({ ...issue(number), updatedAt: now.toISOString(), url: issue(number).html_url, state: 'OPEN', labels: { nodes: [], pageInfo: { hasNextPage: false } } });
const releaseNode = (tag, overrides = {}) => ({ tagName: tag, name: tag, description: 'release', url: release(tag).html_url, publishedAt: now.toISOString(), isDraft: false, isPrerelease: false, ...overrides });

test('all releases and package tags survive minimal issue-only queries with no display cap', async () => {
  const queries = [];
  const row = await collectRepo('test/repo', {}, 'monthly', async (url, options) => {
    assert.equal(url, '/graphql');
    assert(options.readOnly);
    queries.push(options.body.query);
    if (options.body.query.includes('DigestIssues')) return gql('issues', Array.from({ length: 12 }, (_, n) => issueNode(n)));
    return gql('releases', [releaseNode('v3'), releaseNode('v2'), releaseNode('python-package-0.66b0', { isPrerelease: true }), releaseNode('draft', { isDraft: true }), releaseNode('old', { publishedAt: '2025-01-01' })]);
  }, now);
  assert.deepEqual(row.releases.map((x) => x.tag_name), ['v3', 'v2', 'python-package-0.66b0']);
  assert.equal(row.issues.length, 12);
  assert(queries.some((q) => q.includes('issues(') && !q.includes('pullRequests(')));
  assert(queries.every((q) => !q.includes('releaseAssets')));
  assert(row.checkpoints['issues:test/repo']);
  assert(row.checkpoints['releases:test/repo']);
});

test('release failure preserves issues and retains only that source checkpoint', async () => {
  const row = await collectRepo('test/repo', {}, 'daily', async (_url, options) => {
    if (options.body.query.includes('DigestIssues')) return gql('issues', [issueNode(1)]);
    throw new Error('HTTP 403 rate limit');
  }, now);
  assert.equal(row.issues.length, 1);
  assert(!row.checkpoints['releases:test/repo']);
  assert(row.checkpoints['issues:test/repo']);
  assert.match(row.coverage['releases:test/repo'].warnings.join(' '), /403/);
});

test('pagination failure keeps already collected evidence; retrieval caps stay visible', async () => {
  const result = await listPages(async (url) => {
    if (url.endsWith('page=2')) throw new Error('network outage');
    return Array.from({ length: 100 }, (_, n) => ({ id: n }));
  }, '/repos/test/repo/issues');
  assert.equal(result.items.length, 100);
  assert(!result.complete);
  const capped = await collectIssues(async () => gql('issues', [issueNode(1)], { more: true, cursor: 'next' }), 'test/repo', '2026-01-01', now.toISOString(), 1);
  assert(!capped.complete);
  assert.match(capped.warnings.join(' '), /capped/);
});

test('cursor pagination exceeds 1,000 issues without a Search API ceiling', async () => {
  let page = 0;
  const result = await collectIssues(async () => {
    const start = page++ * 100;
    return gql('issues', Array.from({ length: 100 }, (_, n) => issueNode(start + n)), { more: page < 12, cursor: String(page) });
  }, 'test/repo', '2026-01-01', now.toISOString());
  assert.equal(result.items.length, 1200);
  assert(result.complete);
});

test('partial GraphQL errors and repeated cursors retain evidence without advancing checkpoints', async () => {
  const row = await collectRepo('test/repo', {}, 'daily', async (_url, options) => options.body.query.includes('DigestIssues')
    ? gql('issues', [issueNode(1)], { errors: [{ type: 'RATE_LIMITED' }] }) : gql('releases', []), now);
  assert.equal(row.issues.length, 1);
  assert(!row.checkpoints['issues:test/repo']);
  assert.match(row.coverage['issues:test/repo'].warnings.join(' '), /RATE_LIMITED/);
  const repeated = await collectIssues(async () => gql('issues', [issueNode(1)], { more: true, cursor: 'same' }), 'test/repo', '2026-01-01', now.toISOString());
  assert(!repeated.complete);
  assert.match(repeated.warnings.join(' '), /repeated/);
});

test('edited release notes are reobserved even when the release was published before the window', async () => {
  const row = await collectRepo('test/repo', {}, 'daily', async (_url, options) => options.body.query.includes('DigestIssues') ? gql('issues', [])
    : gql('releases', [releaseNode('old', { publishedAt: '2025-01-01', updatedAt: now.toISOString() })]), now);
  assert.equal(row.releases.length, 1);
});

test('GitHub retries only reads/explicit GraphQL queries and refuses credential redirects', async () => {
  let attempts = 0;
  const github = githubClient({ token: 'fixture', sleep: async () => {}, fetchImpl: async (_url, options) => {
    assert.equal(options.redirect, 'error');
    if (++attempts === 1) return new Response('', { status: 503 });
    return Response.json({ ok: true });
  } });
  assert.deepEqual(await github('/graphql', { method: 'POST', readOnly: true, body: { query: 'query Example { viewer { login } }' } }), { ok: true });
  assert.equal(attempts, 2);
  await assert.rejects(github('/graphql', { method: 'POST', readOnly: true, body: { query: 'mutation Unsafe { something }' } }), /requires a GraphQL query/);
  await assert.rejects(github('https://elsewhere.example/secrets'), /unexpected GitHub API host/);
  let writes = 0;
  const delays = [];
  const failing = githubClient({ sleep: async (ms) => delays.push(ms), fetchImpl: async () => { writes++; return new Response('', { status: 503 }); } });
  await assert.rejects(failing('/repos/test/repo/issues', { method: 'POST', body: {} }), /503/);
  assert.equal(writes, 1);
  await assert.rejects(failing('/repos/test/repo/issues', { method: 'POST', body: {} }), /503/);
  assert(delays.length === 1 && delays[0] > 0, 'content-generating requests are paced');
  await assert.rejects(readLimited(new Response('測試'.repeat(100)), 100), /exceeds/);
});

test('DateTime normalization handles fractional-second bounds and deleted label nodes', async () => {
  const result = await collectIssues(async () => gql('issues', [{ ...issueNode(1), updatedAt: '2026-12-04T12:00:00Z', labels: { nodes: [null, { name: 'telemetry' }] } }]), 'test/repo', '2026-12-04T11:00:00.000Z', '2026-12-04T12:00:00.500Z');
  assert(result.complete);
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.items[0].labels, [{ name: 'telemetry' }]);
});
