import assert from 'node:assert/strict';
import test from 'node:test';
import { publishReport, loadQueue, BOT } from './queue-store.mjs';
import { candidate, QUEUE_MARKER } from './digest-model.mjs';

function fakeGitHub() {
  const store = { issue: null, comments: [], writes: [], next: 100, fail: null, beforeRead: null };
  const github = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    const pathname = url.split('?')[0];
    if (store.fail?.(pathname, method, options.body)) throw new Error('simulated failed publication');
    if (method === 'GET') {
      store.beforeRead?.(pathname);
      if (pathname === '/repos/test/skill/issues') return structuredClone(store.issue ? [store.issue] : []);
      if (pathname === '/repos/test/skill/issues/1') return structuredClone(store.issue);
      if (pathname === '/repos/test/skill/issues/1/comments') return structuredClone(store.comments);
      const comment = store.comments.find((x) => pathname === '/repos/test/skill/issues/comments/' + x.id);
      if (comment) return structuredClone(comment);
      throw new Error('unexpected GET ' + url);
    }
    store.writes.push({ pathname, method, body: structuredClone(options.body) });
    if (method === 'POST' && pathname === '/repos/test/skill/issues') {
      store.issue = { number: 1, ...options.body, state: 'open', user: { login: BOT }, html_url: 'https://github.com/test/skill/issues/1' };
      return structuredClone(store.issue);
    }
    if (method === 'PATCH' && pathname === '/repos/test/skill/issues/1') {
      Object.assign(store.issue, options.body);
      return structuredClone(store.issue);
    }
    if (method === 'POST' && pathname === '/repos/test/skill/issues/1/comments') {
      const comment = { id: store.next++, ...options.body, user: { login: BOT }, html_url: 'https://github.com/test/skill/issues/1#issuecomment-' + store.next };
      store.comments.push(comment);
      return structuredClone(comment);
    }
    const index = store.comments.findIndex((x) => pathname === '/repos/test/skill/issues/comments/' + x.id);
    if (index >= 0 && method === 'PATCH') { Object.assign(store.comments[index], options.body); return structuredClone(store.comments[index]); }
    if (index >= 0 && method === 'DELETE') { store.comments.splice(index, 1); return null; }
    throw new Error('unexpected write ' + method + ' ' + url);
  };
  return { github, store };
}
const entry = (key = 'release:test/repo:v1', text = 'Prometheus breaking change') => candidate({ key, source: 'test/repo', kind: 'release', title: key, url: 'https://github.com/test/repo/releases/tag/v1', text,
  targets: [{ file: 'references/collector.md', matched: ['prometheus'] }], evidence: { status: 'released', ownership: 'official' } });
const report = (base = null, entries = [entry()]) => ({ version: 1, repository: 'test/skill', base_generation: base, generated_at: '2026-12-04T00:00:00Z', source_commit: 'a'.repeat(40), candidates: entries, checkpoints: { 'releases:test/repo': { checked_at: '2026-12-04T00:00:00Z' } }, coverage: {}, legacy: [] });

test('one stable queue, committed state, and exact reruns are idempotent', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  assert(store.issue.body.includes(QUEUE_MARKER));
  assert(!store.issue.body.includes('Preparing'));
  const snapshot = await loadQueue(github, 'test/skill');
  assert.equal(Object.keys(snapshot.state.items).length, 1);
  assert(snapshot.state.checkpoints['releases:test/repo']);
  const writes = store.writes.length;
  await publishReport(github, 'test/skill', report(snapshot.state.generation));
  assert.equal(store.writes.length, writes);
  assert.equal(store.writes.filter((x) => x.method === 'POST' && x.pathname.endsWith('/issues')).length, 1);
});

test('checked entries and maintainer prose survive refresh; changed evidence returns pending', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  store.issue.body = 'Maintainer notes\n\n' + store.issue.body.replace('- [ ] <!-- digest-item:', '- [x] <!-- digest-item:') + '\nTrailing notes';
  let snapshot = await loadQueue(github, 'test/skill');
  assert.equal(snapshot.state.items[entry().id].reviewed_fingerprint, entry().fingerprint);
  await publishReport(github, 'test/skill', report(snapshot.state.generation));
  assert(store.issue.body.startsWith('Maintainer notes'));
  assert(store.issue.body.endsWith('Trailing notes'));
  assert.match(store.issue.body, /0 pending · 1 reviewed/);
  snapshot = await loadQueue(github, 'test/skill');
  await publishReport(github, 'test/skill', report(snapshot.state.generation, [entry(undefined, 'A new security change')]));
  assert.match(store.issue.body, /1 pending · 0 reviewed/);
  assert.match(store.issue.body, /Evidence changed since review/);
});

test('body failure recovers staged candidates while keeping committed checkpoints', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  const previous = await loadQueue(github, 'test/skill');
  const added = entry('release:test/repo:v2');
  const update = { ...report(previous.state.generation, [added]), checkpoints: { 'releases:test/repo': { checked_at: '2026-12-05T00:00:00Z' } } };
  store.fail = (url, method) => url.endsWith('/issues/1') && method === 'PATCH';
  await assert.rejects(publishReport(github, 'test/skill', update), /simulated/);
  store.fail = null;
  const recovered = await loadQueue(github, 'test/skill');
  assert.equal(recovered.state.generation, previous.state.generation);
  assert.equal(recovered.state.checkpoints['releases:test/repo'].checked_at, '2026-12-04T00:00:00Z');
  assert(recovered.state.items[added.id]);
  await publishReport(github, 'test/skill', { ...report(recovered.state.generation, []), checkpoints: {} });
  assert.equal(Object.keys((await loadQueue(github, 'test/skill')).state.items).length, 2);
  assert(store.issue.body.includes(added.id));
});

test('failure before first manifest is recoverable without creating a second queue', async () => {
  const { github, store } = fakeGitHub();
  store.fail = (_url, method, body) => method === 'POST' && body?.body?.startsWith('<!-- upstream-digest-state:v1 -->');
  await assert.rejects(publishReport(github, 'test/skill', report()), /simulated/);
  store.fail = null;
  const snapshot = await loadQueue(github, 'test/skill');
  assert.equal(snapshot.state.generation, null);
  assert.equal(Object.keys(snapshot.state.checkpoints).length, 0);
  assert(snapshot.state.items[entry().id]);
  await publishReport(github, 'test/skill', report());
  assert.equal(store.writes.filter((x) => x.pathname.endsWith('/issues') && x.method === 'POST').length, 1);
});

test('concurrent edits abort publication and retain the user checkbox and notes', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  const snapshot = await loadQueue(github, 'test/skill');
  store.beforeRead = (url) => {
    if (url === '/repos/test/skill/issues/1') {
      store.beforeRead = null;
      store.issue.body = store.issue.body.replace('- [ ] <!-- digest-item:', '- [x] <!-- digest-item:') + '\nConcurrent maintainer note';
    }
  };
  await assert.rejects(publishReport(github, 'test/skill', report(snapshot.state.generation, [entry('new')])), /queue edited/);
  assert(store.issue.body.endsWith('Concurrent maintainer note'));
  const refreshed = await loadQueue(github, 'test/skill');
  assert.equal(refreshed.state.items[entry().id].reviewed_fingerprint, entry().fingerprint);
});

test('state spoofing, missing committed chunks, and stale reports cannot replace state', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  store.comments.push({ id: 1, user: { login: 'someone-else' }, body: '<!-- upstream-digest-state:v1 -->\nnot json' });
  assert((await loadQueue(github, 'test/skill')).state.items[entry().id]);
  await assert.rejects(publishReport(github, 'test/skill', report()), /stale report/);
  store.comments = store.comments.filter((x) => !x.body.startsWith('<!-- upstream-digest-chunk:v1 -->'));
  await assert.rejects(loadQueue(github, 'test/skill'), /chunks missing/);
});

test('overflow checkboxes are persisted and retired pages cannot reopen reviewed items', async () => {
  const { github, store } = fakeGitHub();
  const entries = Array.from({ length: 70 }, (_, n) => ({ ...entry('key-' + n), excerpt: '測試'.repeat(400) }));
  await publishReport(github, 'test/skill', report(null, entries));
  let snapshot = await loadQueue(github, 'test/skill');
  assert(snapshot.pages.length > 0);
  for (const page of store.comments.filter((x) => x.body.startsWith('<!-- upstream-digest-page:v1 -->'))) page.body = page.body.replace(/- \[ \] <!-- digest-item:/g, '- [x] <!-- digest-item:');
  store.issue.body = store.issue.body.replace(/- \[ \] <!-- digest-item:/g, '- [x] <!-- digest-item:');
  snapshot = await loadQueue(github, 'test/skill');
  assert(Object.values(snapshot.state.items).every((x) => x.reviewed_fingerprint === x.fingerprint));
  await publishReport(github, 'test/skill', report(snapshot.state.generation, []));
  assert.match(store.issue.body, /0 pending · 70 reviewed/);
});

test('closing the shared queue does not discard state or create another issue', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  store.issue.state = 'closed';
  const snapshot = await loadQueue(github, 'test/skill');
  await publishReport(github, 'test/skill', report(snapshot.state.generation));
  assert.equal(store.issue.state, 'open');
  assert.equal(store.writes.filter((x) => x.pathname.endsWith('/issues') && x.method === 'POST').length, 1);
});

test('only open historical digests are imported; closed review history stays archived', async () => {
  const make = (number, state) => ({ number, state, user: { login: BOT }, title: 'Monthly upstream digest - fixture', body: '', html_url: 'https://github.com/test/skill/issues/' + number });
  const result = await loadQueue(async () => [make(1, 'open'), make(2, 'closed')], 'test/skill');
  assert.deepEqual(result.legacy.map((x) => x.number), [1]);
});

test('damaged identity or deleted committed state cannot silently initialize an empty queue', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  const body = store.issue.body;
  store.issue.body = body.replace(QUEUE_MARKER, '');
  await assert.rejects(loadQueue(github, 'test/skill'), /identity marker missing/);
  store.issue.body = body;
  const comments = structuredClone(store.comments);
  store.comments = [];
  await assert.rejects(loadQueue(github, 'test/skill'), /state manifest missing/);
  store.comments = comments;
  const snapshot = await loadQueue(github, 'test/skill');
  await publishReport(github, 'test/skill', report(snapshot.state.generation, [entry('later')]));
  store.comments = store.comments.filter((x) => !x.body.startsWith('<!-- upstream-digest-state:v1 -->'));
  await assert.rejects(loadQueue(github, 'test/skill'), /state manifest missing/);
});

test('timestamp-only collection commits checkpoints without rewriting the visible queue', async () => {
  const { github, store } = fakeGitHub();
  await publishReport(github, 'test/skill', report());
  const snapshot = await loadQueue(github, 'test/skill');
  const start = store.writes.length;
  const update = { ...report(snapshot.state.generation, []), generated_at: '2026-12-05T00:00:00Z', checkpoints: { 'releases:test/repo': { checked_at: '2026-12-05T00:00:00Z' } } };
  await publishReport(github, 'test/skill', update);
  assert(!store.writes.slice(start).some((x) => x.method === 'PATCH' && x.pathname === '/repos/test/skill/issues/1'));
  assert.equal((await loadQueue(github, 'test/skill')).state.checkpoints['releases:test/repo'].checked_at, '2026-12-05T00:00:00Z');
});
