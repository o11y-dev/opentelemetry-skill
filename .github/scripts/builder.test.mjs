import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { emptyState, mergeReport } from './digest-model.mjs';
import { importLegacy } from './legacy-digests.mjs';

const run = promisify(execFile);
test('full CLI preview collects all cadences, real mapped diffs, feeds and evidence without writes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'otel-builder-'));
  const checkout = path.join(root, 'skill');
  const source = path.join(root, 'upstream');
  const git = async (...args) => (await run('git', ['-C', source, ...args])).stdout.trim();
  try {
    await mkdir(path.join(checkout, '.github/scripts'), { recursive: true });
    await cp(new URL('./', import.meta.url), path.join(checkout, '.github/scripts'), { recursive: true });
    await mkdir(path.join(source, 'src/telemetry'), { recursive: true });
    await git('init', '--quiet');
    await git('config', 'user.name', 'Fixture'); await git('config', 'user.email', 'fixture@example.com');
    await writeFile(path.join(source, 'src/telemetry/config.md'), 'Prometheus exports metrics\n');
    await git('add', '.'); await git('commit', '--quiet', '-m', 'baseline');
    const base = await git('rev-parse', 'HEAD');
    await writeFile(path.join(source, 'src/telemetry/config.md'), 'Prometheus removes resource conversion\n');
    await git('add', '.'); await git('commit', '--quiet', '-m', 'change');
    const head = await git('rev-parse', 'HEAD');
    const config = { frequencies: { daily: ['test/source'], weekly: ['test/source'], monthly: ['test/source'] }, source_groups: { official_owners: ['test'] },
      feeds: { weekly: [{ name: 'Fixture OTel feed', url: 'https://example.test/feed', include_any: ['OTel'], max_posts: 1, skills: ['reference.md'] }] } };
    await writeFile(path.join(checkout, '.github/scripts/repos.json'), JSON.stringify(config));
    await writeFile(path.join(checkout, '.github/upstream-map.yaml'), 'version: 1\nmappings:\n  - skill: reference.md\n    topics: [prometheus, telemetry]\n    watches:\n      - repo: test/source\n        paths: ["src/telemetry/**"]\n');
    await writeFile(path.join(checkout, 'reference.md'), 'Prometheus uses `resource_constant_labels`.\n');
    const state = emptyState(); state.checkpoints['paths:test/source'] = { sha: base };
    const stateFile = path.join(root, 'state.json'); await writeFile(stateFile, JSON.stringify(state));
    const preload = path.join(root, 'preload.mjs');
    await writeFile(preload, [
      "import child from 'node:child_process';",
      "import { promisify } from 'node:util';",
      "import { syncBuiltinESMExports } from 'node:module';",
      'const original = child.execFile;',
      'const source = ' + JSON.stringify(source) + ';',
      "const adapt = (args) => args.map((x) => x === 'https://github.com/test/source.git' ? source : x);",
      'const wrapped = (file, args, options, cb) => original(file, adapt(args), options, cb);',
      'wrapped[promisify.custom] = (file, args, options) => promisify(original)(file, adapt(args), options);',
      'child.execFile = wrapped; syncBuiltinESMExports();',
      'const head = ' + JSON.stringify(head) + ';',
      'globalThis.fetch = async (url, options = {}) => {',
      "  if (options.method && options.method !== 'GET' && !(url.endsWith('/graphql') && JSON.parse(options.body).query.startsWith('query'))) throw new Error('unexpected preview write');",
      '  const now = new Date(Date.now() - 1000).toISOString();',
      "  if (url === 'https://example.test/feed') return new Response('<rss><channel>' + [1,2].map((n) => '<item><title>OTel post ' + n + '</title><link>https://example.test/blog/' + n + '</link><pubDate>' + now + '</pubDate></item>').join('') + '</channel></rss>');",
      "  if (url.endsWith('/graphql')) { const {query} = JSON.parse(options.body); const field = query.includes('DigestIssues') ? 'issues' : 'releases'; const nodes = field === 'issues' ? [{number: 1, title: 'Prometheus loses values', body: 'Prometheus exporter drops data', state: 'OPEN', updatedAt: now, labels: {nodes: [], pageInfo: {hasNextPage: false}}, url: 'https://github.com/test/source/issues/1'}, {number: 2, title: 'REQUEST: New membership for user', updatedAt: now, state: 'OPEN', labels: {nodes: [], pageInfo: {hasNextPage: false}}, url: 'https://github.com/test/source/issues/2'}] : ['v2','package-1.1b0'].map((tag) => ({tagName: tag, description: 'Breaking change in Prometheus', publishedAt: now, url: 'https://github.com/test/source/releases/tag/' + tag})); return Response.json({data:{repository:{[field]:{nodes,pageInfo:{hasNextPage:false,endCursor:null}}}}}); }",
      "  if (url.endsWith('/commits/main')) return Response.json({sha: head});",
      "  if (url.endsWith('/repos/test/source')) return Response.json({default_branch:'main'});",
      "  throw new Error('unexpected fixture URL ' + url);",
      '};',
    ].join('\n'));
    const out = path.join(root, 'preview');
    await run(process.execPath, ['--import', preload, path.join(checkout, '.github/scripts/build-digest.mjs'), 'due', '--preview', '--state', stateFile, '--repository', 'test/skill', '--out', out], { env: { ...process.env, GH_TOKEN: 'fixture', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '42' }, timeout: 15000 });
    const report = JSON.parse(await readFile(path.join(out, 'digest.json'), 'utf8'));
    assert(report.preview);
    assert.deepEqual(report.frequencies, ['daily', 'weekly', 'monthly']);
    assert.equal(report.candidates.filter((x) => x.kind === 'release').length, 2);
    assert.equal(report.candidates.filter((x) => x.kind === 'issue').length, 1);
    assert.equal(report.candidates.filter((x) => x.kind === 'path').length, 1);
    assert.equal(report.candidates.filter((x) => x.kind === 'post').length, 2, 'feed display limits cannot discard evidence');
    assert.equal(report.checkpoints['paths:test/source'].sha, head);
    assert(report.checkpoints['cadence:monthly']);
    assert(report.evidence.some((x) => x.mapped?.[0]?.patch.includes('removes resource conversion')));
    const markdown = await readFile(path.join(out, 'digest.md'), 'utf8');
    assert.match(markdown, /default-branch source change/);
    assert.match(markdown, /unverified report/);
    assert.match(markdown, /editorial/);
    assert.match(markdown, /commit\/aaaaaaaaaaaa/);
    assert.match(markdown, /actions\/runs\/42/);
    assert(!markdown.includes('New membership'));
    // A second interval retains the first unreviewed change set rather than
    // replacing its evidence with only the newest diff for that reference.
    const saved = mergeReport(state, report);
    // Simulate a committed partial scan from the previous UTC day.
    const until = new Date(Date.parse(report.generated_at) - 86400000).toISOString();
    const since = new Date(Date.parse(until) - 14 * 86400000).toISOString();
    const resume = { since, until, after: 'older' };
    delete saved.checkpoints['issues:test/source'];
    delete saved.checkpoints['cadence:daily'];
    saved.coverage['issues:test/source'] = { complete: false, warnings: ['capped'], resume };
    await writeFile(stateFile, JSON.stringify(saved));
    await writeFile(path.join(source, 'src/telemetry/config.md'), 'Prometheus removes another setting in a later interval\n');
    await git('add', '.'); await git('commit', '--quiet', '-m', 'later change');
    const laterHead = await git('rev-parse', 'HEAD');
    await writeFile(preload, (await readFile(preload, 'utf8')).replace(JSON.stringify(head), JSON.stringify(laterHead)));
    await run(process.execPath, ['--import', preload, path.join(checkout, '.github/scripts/build-digest.mjs'), 'daily', '--preview', '--state', stateFile, '--repository', 'test/skill', '--out', out], { env: { ...process.env, GH_TOKEN: 'fixture', GITHUB_SHA: 'a'.repeat(40) }, timeout: 15000 });
    const laterReport = JSON.parse(await readFile(path.join(out, 'digest.json'), 'utf8'));
    assert.equal(laterReport.checkpoints['issues:test/source'].checked_at, until);
    assert.equal(laterReport.checkpoints['cadence:daily'].checked_at, until);
    const oldPath = report.candidates.find((x) => x.kind === 'path');
    const newPath = laterReport.candidates.find((x) => x.kind === 'path');
    assert.notEqual(oldPath.id, newPath.id);
    const laterMarkdown = await readFile(path.join(out, 'digest.md'), 'utf8');
    assert(laterMarkdown.includes(oldPath.id) && laterMarkdown.includes(newPath.id));
    await assert.rejects(run(process.execPath, [path.join(checkout, '.github/scripts/create-or-update-digest-issue.mjs'), path.join(out, 'digest.json')], { env: { ...process.env, GH_TOKEN: 'fixture', GITHUB_REPOSITORY: 'test/skill' } }), /Command failed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('legacy imports deduplicate links, preserve provenance, and retry unavailable items', async () => {
  const legacy = [{ html_url: 'https://github.com/test/skill/issues/105', body: 'https://github.com/test/source/issues/1 https://github.com/test/source/issues/2 https://github.com/unconfigured/source/issues/1' },
    { html_url: 'https://github.com/test/skill/issues/109', body: 'https://github.com/test/source/issues/1' }];
  const mapping = new Map([['test/source', [{ skill: 'reference.md', topics: ['prometheus'], paths: [] }]]]);
  const config = { source_groups: { official_owners: ['test'] } };
  const result = await importLegacy(legacy, config, mapping, {}, async (url) => {
    if (url.endsWith('/2')) throw new Error('HTTP 404');
    return { number: 1, title: 'Prometheus loses data', body: '', state: 'closed', html_url: 'https://github.com/test/source/issues/1' };
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].origins.length, 2);
  assert.equal(result.candidates[0].evidence.status, 'unverified report');
  assert(!result.coverage['legacy:import'].complete);
  assert.equal(result.checkpoints['legacy:import'].seen.length, 1);
  const retried = [];
  await importLegacy(legacy, config, mapping, {}, async (url) => { retried.push(url); throw new Error('404'); }, result.checkpoints['legacy:import']);
  assert.deepEqual(retried, ['/repos/test/source/issues/2']);
});
