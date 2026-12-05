import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { globPattern, inspectTrees, collectMappedChanges } from './mapped-changes.mjs';

const mappings = [{ skill: 'references/collector.md', topics: ['telemetry', 'prometheus'], paths: ['src/telemetry/**', '**/metadata.yaml'] }];
test('mapped glob matching handles root metadata and rejects traversal', () => {
  assert(globPattern('**/metadata.yaml').test('metadata.yaml'));
  assert(globPattern('**/metadata.yaml').test('exporter/prometheus/metadata.yaml'));
  assert(!globPattern('src/telemetry/**').test('other/src/telemetry/a.md'));
  assert.throws(() => globPattern('../secret'), /unsafe/);
});

test('real Git tree diffs detect additions/deletions without checking out or executing upstream files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'otel-path-test-'));
  const git = async (...args) => (await promisify(execFile)('git', ['-C', root, ...args], { encoding: 'utf8' })).stdout.trim();
  try {
    await git('init', '--quiet');
    await git('config', 'user.email', 'fixture@example.com'); await git('config', 'user.name', 'Fixture');
    await mkdir(path.join(root, 'src/telemetry'), { recursive: true });
    await writeFile(path.join(root, 'src/telemetry/config.md'), 'Prometheus exports metrics\n');
    await writeFile(path.join(root, '.gitattributes'), '*.md diff=evil\n');
    const sentinel = path.join(root, 'executed');
    await git('config', 'diff.evil.command', 'touch ' + sentinel);
    await git('add', '.'); await git('commit', '--quiet', '-m', 'baseline');
    const base = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'src/telemetry/config.md'), 'Prometheus removes resource conversion\n');
    await writeFile(path.join(root, 'src/telemetry/metadata.yaml'), 'stability: beta\n');
    await git('add', '.'); await git('commit', '--quiet', '-m', 'unreleased');
    const head = await git('rev-parse', 'HEAD');
    const baseline = await inspectTrees(path.join(root, '.git'), null, head, mappings);
    assert.equal(baseline.changes.length, 0);
    const diff = await inspectTrees(path.join(root, '.git'), base, head, mappings);
    assert.equal(diff.changes.length, 1);
    assert.equal(diff.changes[0].files.length, 2);
    assert.match(diff.changes[0].patch, /removes resource conversion/);
    await assert.rejects(access(sentinel));
    await rm(path.join(root, 'src/telemetry/config.md'));
    await git('add', '.'); await git('commit', '--quiet', '-m', 'delete');
    const deleted = await inspectTrees(path.join(root, '.git'), head, await git('rev-parse', 'HEAD'), mappings);
    assert(deleted.changes[0].files.includes('src/telemetry/config.md'));
    const missing = await inspectTrees(path.join(root, '.git'), null, head, [{ ...mappings[0], paths: ['missing/**'] }]);
    assert.match(missing.warnings[0], /no current upstream files match/);
    await assert.rejects(inspectTrees(path.join(root, '.git'), 'f'.repeat(40), head, mappings));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('unavailable head does not silently reset or advance a mapped-path checkpoint', async () => {
  const result = await collectMappedChanges('test/repo', mappings, {}, async () => { throw new Error('HTTP 403'); }, { sha: 'a'.repeat(40) }, new Date());
  assert.deepEqual(result.checkpoints, {});
  assert.match(result.coverage['paths:test/repo'].warnings[0], /baseline retained/);
});
