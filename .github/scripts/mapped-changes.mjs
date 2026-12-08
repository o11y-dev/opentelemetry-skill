// Fetch trees into a temporary bare repository. Never check out upstream code,
// run its hooks, load attributes, invoke textconv, or execute external diffs.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { candidate, hash, targetsFor } from './digest-model.mjs';
import { sourceType } from './repo-digest.mjs';

const run = promisify(execFile);
export function globPattern(glob) {
  if (typeof glob !== 'string' || glob.startsWith('/') || glob.split('/').includes('..') || /[\0\r\n]/.test(glob)) throw new Error('unsafe mapped path');
  let pattern = '^';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { pattern += '(?:.*/)?'; i += 2; }
      else { pattern += '.*'; i++; }
    } else if (c === '*') pattern += '[^/]*';
    else if (c === '?') pattern += '[^/]';
    else pattern += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(pattern + '$');
}

async function git(directory, args) {
  const { stdout } = await run('git', ['--git-dir=' + directory, '-c', 'core.hooksPath=/dev/null', '-c', 'core.attributesFile=/dev/null', ...args], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    timeout: 120000, maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

export async function inspectTrees(directory, previous, head, mappings, references = {}) {
  if (!/^[a-f0-9]{40,64}$/.test(head) || (previous && !/^[a-f0-9]{40,64}$/.test(previous))) throw new Error('invalid upstream commit');
  const paths = (await git(directory, ['ls-tree', '-r', '-z', '--name-only', head])).split('\0').filter(Boolean);
  const warnings = [];
  const changes = [];
  const changed = previous && previous !== head
    ? (await git(directory, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', previous, head])).split('\0').filter(Boolean) : [];
  for (const mapping of mappings) {
    const patterns = mapping.paths.map((glob) => ({ glob, re: globPattern(glob) }));
    for (const pattern of patterns) {
      if (!paths.some((p) => pattern.re.test(p))) warnings.push(mapping.skill + ': no current upstream files match ' + pattern.glob);
    }
    const files = changed.filter((p) => patterns.some((pattern) => pattern.re.test(p)));
    if (!files.length) continue;
    const patch = await git(directory, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=2', previous, head, '--', ...mapping.paths.map((p) => ':(glob)' + p)]);
    const targets = targetsFor(patch, [mapping], references);
    // Broad README/docs/src watches need a topic or taught-identifier match.
    // Narrow component and specification paths carry their own routing evidence.
    const narrow = mapping.paths.some((p) => /(?:telemetry|gen-ai|genai|ottl|sampling|metadata\.yaml|configtls|configauth|configgrpc|confighttp|specification\/)/i.test(p) && files.some((f) => globPattern(p).test(f)));
    if (!targets.length && !narrow) continue;
    changes.push({ mapping, files, patch, targets: targets.length ? targets : [{ file: mapping.skill, matched: ['mapped component path'] }] });
  }
  return { changes, warnings, changed_files: changed.length };
}

export async function collectMappedChanges(repo, mappings, references, github, previous, now, { reset = false, config = {} } = {}) {
  const key = 'paths:' + repo;
  const coverage = { checked_at: new Date(now).toISOString(), complete: false, warnings: [] };
  let directory;
  try {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('invalid repository');
    const metadata = await github('/repos/' + repo);
    if (!metadata.default_branch) throw new Error('repository has no default branch');
    const commit = await github('/repos/' + repo + '/commits/' + encodeURIComponent(metadata.default_branch));
    const head = commit.sha;
    if (!/^[a-f0-9]{40,64}$/.test(head)) throw new Error('invalid upstream head');
    directory = await mkdtemp(path.join(tmpdir(), 'otel-upstream-'));
    await run('git', ['init', '--bare', directory], { timeout: 30000 });
    // A named promisor remote is required for diff's lazy blob fetches; fetching
    // a filtered pack by URL alone is insufficient once a later poll needs blobs.
    await git(directory, ['remote', 'add', 'origin', 'https://github.com/' + repo + '.git']);
    await git(directory, ['config', 'core.repositoryformatversion', '1']);
    await git(directory, ['config', 'extensions.partialClone', 'origin']);
    await git(directory, ['config', 'remote.origin.promisor', 'true']);
    await git(directory, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
    const base = reset ? null : previous?.sha;
    // Explicit SHAs and depth=1 are enough for tree diffs, including force pushes.
    await git(directory, ['fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', head, ...(base && base !== head ? [base] : [])]);
    const result = await inspectTrees(directory, base, head, mappings, references);
    coverage.complete = true;
    coverage.warnings = result.warnings;
    coverage.changed_files = result.changed_files;
    coverage.baseline = !base;
    coverage.sha = head;
    if (!base) coverage.warnings.push((reset ? 'Explicit baseline reset' : 'Initial path baseline established') + ' at ' + head + '; prior path history was not reviewed');
    const candidates = result.changes.map(({ mapping, files, patch, targets }) => candidate({
      // A later polling interval must not overwrite an earlier unreviewed diff.
      key: 'paths:' + repo + ':' + mapping.skill + ':' + head, kind: 'path', source: repo,
      title: 'Mapped upstream changes for ' + mapping.skill,
      url: 'https://github.com/' + repo + '/compare/' + base + '...' + head, text: patch, targets,
      evidence: { status: 'default-branch source change; release status unverified', ownership: sourceType(repo, config), sha: head, base_sha: base, files_hash: hash(files) },
    }));
    return { candidates, coverage: { [key]: coverage }, checkpoints: { [key]: { checked_at: coverage.checked_at, sha: head, mapping_hash: hash(mappings) } },
      evidence: result.changes.map(({ mapping, files, patch }) => ({ reference: mapping.skill, base_sha: base, sha: head, files, patch })) };
  } catch (error) {
    coverage.warnings.push('Mapped-path collection failed; baseline retained: ' + error.message.slice(0, 1000));
    return { candidates: [], checkpoints: {}, coverage: { [key]: coverage }, evidence: [] };
  } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
}
