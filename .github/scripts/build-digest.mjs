#!/usr/bin/env node
// Read-only discovery and queue preview. Publication is a separate command.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { githubClient, readLimited } from './github-client.mjs';
import { collectRepo, selectRepos, sinceFor } from './repo-digest.mjs';
import { parseFeed, selectRecentFeedPosts } from './feed-utils.mjs';
import { parseYaml, dueFrequencies, mapWithConcurrency } from './upstream-config.mjs';
import { candidate, canonicalUrl, mergeReport, renderQueue, repoCandidates, hash } from './digest-model.mjs';
import { collectMappedChanges } from './mapped-changes.mjs';
import { loadQueue } from './queue-store.mjs';
import { importLegacy } from './legacy-digests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function args(argv) {
  const options = { frequency: 'due', preview: false, out: ROOT };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (['daily', 'weekly', 'monthly', 'due'].includes(arg)) options.frequency = arg;
    else if (arg === '--preview') options.preview = true;
    else if (['--out', '--repository', '--repos', '--state', '--reset-baseline'].includes(arg)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('missing value for ' + arg);
      options[arg.slice(2)] = argv[++i];
    } else throw new Error('unknown option: ' + arg);
  }
  if ((options.repos || options.state) && !options.preview) throw new Error('--repos and --state are preview-only');
  return options;
}

async function collectFeed(source, githubState, now) {
  const key = 'feed:' + source.url;
  const coverage = { checked_at: now.toISOString(), complete: false, warnings: [] };
  try {
    const res = await fetch(source.url, { headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml', 'User-Agent': 'otel-upstream-watcher' }, signal: AbortSignal.timeout(30000), redirect: 'error' });
    if (!res.ok) throw new Error('feed HTTP ' + res.status);
    const xml = await readLimited(res, 8 * 1024 * 1024);
    const since = sinceFor(githubState.checkpoints[key], 'weekly', now);
    // The publication cap is applied to the rendered queue, never to collected posts.
    const posts = selectRecentFeedPosts(xml, { ...source, max_posts: Number.MAX_SAFE_INTEGER, lookback_days: Math.ceil((now - Date.parse(since)) / 86400000) }, now)
      .filter((post) => !post.published_at || post.published_at <= now.toISOString());
    const all = parseFeed(xml);
    const earliest = all.map((p) => p.published_at).filter(Boolean).sort()[0];
    if (githubState.checkpoints[key] && earliest && earliest > since) coverage.warnings.push('Feed retention starts after the previous polling window; older posts may be unavailable');
    const candidates = posts.map((post) => candidate({ key: 'post:' + canonicalUrl(post.url), kind: 'post', source: source.name, title: post.title, url: canonicalUrl(post.url), text: post.title,
      targets: (source.skills ?? ['references/playbooks.md']).map((file) => ({ file, matched: ['configured feed topic'] })), evidence: { status: 'editorial', ownership: 'editorial source' } }));
    coverage.complete = coverage.warnings.length === 0;
    coverage.inspected = all.length;
    return { candidates, coverage: { [key]: coverage }, checkpoints: coverage.complete ? { [key]: { checked_at: now.toISOString() } } : {}, evidence: { source, posts: all } };
  } catch (error) {
    coverage.warnings.push(error.message);
    return { candidates: [], checkpoints: {}, coverage: { [key]: coverage } };
  }
}

async function main() {
  const options = args(process.argv.slice(2));
  const config = JSON.parse(await fs.readFile(path.join(ROOT, '.github/scripts/repos.json'), 'utf8'));
  const parsed = parseYaml(await fs.readFile(path.join(ROOT, '.github/upstream-map.yaml'), 'utf8'));
  if (!Array.isArray(parsed?.mappings) || !parsed.mappings.length) throw new Error('missing upstream mappings');
  const mappings = parsed.mappings;
  const references = {};
  const mappingsByRepo = new Map();
  for (const mapping of mappings) {
    const local = path.resolve(ROOT, mapping.skill);
    if (!local.startsWith(ROOT + path.sep)) throw new Error('unsafe local reference mapping');
    const real = await fs.realpath(local);
    if (!real.startsWith(ROOT + path.sep)) throw new Error('reference symlink leaves the repository');
    references[mapping.skill] = await fs.readFile(real, 'utf8');
    for (const watch of mapping.watches ?? []) {
      if (!mappingsByRepo.has(watch.repo)) mappingsByRepo.set(watch.repo, []);
      mappingsByRepo.get(watch.repo).push({ skill: mapping.skill, topics: mapping.topics ?? [], paths: watch.paths ?? [] });
    }
  }
  const repository = options.repository ?? process.env.GITHUB_REPOSITORY ?? 'o11y-dev/opentelemetry-skill';
  const github = githubClient({ token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN });
  const snapshot = options.state
    ? { state: JSON.parse(await fs.readFile(options.state, 'utf8')), legacy: [] }
    : await loadQueue(github, repository, { botLogin: process.env.DIGEST_BOT_LOGIN });
  const now = new Date();
  const frequencies = options.frequency === 'due' ? dueFrequencies(snapshot.state, now) : [options.frequency];
  const selected = new Map();
  for (const frequency of frequencies) {
    for (const repo of selectRepos(config, mappings, frequency)) {
      if (!selected.has(repo) || frequency === 'monthly') selected.set(repo, frequency);
    }
  }
  if (options.repos) {
    const allowed = new Set(options.repos.split(','));
    for (const repo of selected.keys()) if (!allowed.has(repo)) selected.delete(repo);
    for (const repo of allowed) if (!selected.has(repo)) throw new Error('preview repository is not selected by this cadence: ' + repo);
  }
  if (options['reset-baseline'] && !selected.has(options['reset-baseline'])) throw new Error('baseline reset source is not selected; choose its cadence explicitly');
  const report = { version: 1, repository, generated_at: now.toISOString(), base_generation: snapshot.state.generation,
    source_commit: process.env.GITHUB_SHA ?? (await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })).stdout.trim(),
    workflow_run: process.env.GITHUB_RUN_ID ? 'https://github.com/' + repository + '/actions/runs/' + process.env.GITHUB_RUN_ID : null,
    preview: options.preview, frequencies, candidates: [], checkpoints: {}, coverage: {}, legacy: [], evidence: [] };
  const add = (value) => {
    report.candidates.push(...value.candidates);
    Object.assign(report.checkpoints, value.checkpoints);
    Object.assign(report.coverage, value.coverage);
  };
  if (!options.repos) {
    const historical = await importLegacy(snapshot.legacy, config, mappingsByRepo, references, github, snapshot.state.checkpoints['legacy:import'], now);
    add(historical); report.legacy = historical.legacy; report.evidence.push({ legacy: historical.evidence });
  }
  await mapWithConcurrency([...selected], 2, async ([repo, frequency]) => {
    const row = await collectRepo(repo, config, frequency, github, now, snapshot.state.checkpoints, snapshot.state.coverage);
    add({ candidates: repoCandidates(row, mappingsByRepo.get(repo) ?? [], references), checkpoints: row.checkpoints, coverage: row.coverage });
    report.evidence.push(row);
    const mapped = await collectMappedChanges(repo, mappingsByRepo.get(repo) ?? [], references, github, snapshot.state.checkpoints['paths:' + repo], now, { reset: options['reset-baseline'] === repo, config });
    add(mapped); report.evidence.push({ repo, mapped: mapped.evidence });
    console.error('[digest] ' + repo + ': releases=' + row.releases.length + ' issues=' + row.issues.length + ' mapped=' + mapped.candidates.length);
  });
  if (!options.repos) {
    const sources = frequencies.flatMap((frequency) => config.feeds?.[frequency] ?? []);
    await mapWithConcurrency([...new Map(sources.map((s) => [s.url, s])).values()], 2, async (source) => {
      const result = await collectFeed(source, snapshot.state, now);
      add(result); report.evidence.push(result.evidence ?? { source, error: true });
    });
    for (const frequency of frequencies) {
      const repos = selectRepos(config, mappings, frequency);
      const keys = repos.flatMap((repo) => ['releases:' + repo, 'issues:' + repo, 'paths:' + repo]).concat((config.feeds?.[frequency] ?? []).map((s) => 'feed:' + s.url));
      if (keys.every((key) => report.coverage[key]?.complete)) {
        // A resumed issue window may end before the current UTC period.
        const checked_at = keys.map((key) => report.coverage[key].checked_at).sort()[0] ?? report.generated_at;
        report.checkpoints['cadence:' + frequency] = { checked_at };
      }
    }
  }
  // Preserve duplicate provenance, while identical observations from multiple cadences share one entry.
  const unique = new Map();
  for (const item of report.candidates) {
    const prior = unique.get(item.id);
    unique.set(item.id, { ...item, origins: [...new Set([...(prior?.origins ?? []), ...(item.origins ?? [])])] });
  }
  report.candidates = [...unique.values()];
  const state = mergeReport(snapshot.state, report);
  const view = renderQueue(state, { repository, commit: report.source_commit });
  const preview = view.body + view.pages.map((body, i) => '\n\n---\n\n## Additional page ' + (i + 1) + '\n\n' + body).join('');
  await fs.mkdir(options.out, { recursive: true });
  await fs.writeFile(path.join(options.out, 'digest.json'), JSON.stringify(report, null, 2) + '\n');
  await fs.writeFile(path.join(options.out, 'digest.md'), preview);
  console.error('[digest] ' + report.candidates.length + ' candidates; ' + view.pending + ' pending; report ' + hash(report).slice(0, 12));
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
