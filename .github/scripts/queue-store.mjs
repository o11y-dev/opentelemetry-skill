// GitHub-backed state: staged immutable chunks, then a committed manifest.
// Only comments created by the configured bot are eligible for machine state.
import { gzipSync, gunzipSync } from 'node:zlib';
import { listPages } from './github-client.mjs';
import { applyCheckboxes, emptyState, hash, mergeReport, renderQueue, replaceGenerated, QUEUE_MARKER, PAGE_MARKER, MAX_BODY_BYTES, START, END } from './digest-model.mjs';

const STATE = '<!-- upstream-digest-state:v1 -->';
const CHUNK = '<!-- upstream-digest-chunk:v1 -->';
export const BOT = 'github-actions[bot]';
const owned = (comment, login) => comment.user?.login === login;
function parseMarked(comment, marker) {
  if (!comment.body?.startsWith(marker + '\n')) return null;
  try { return JSON.parse(comment.body.slice(marker.length + 1)); }
  catch { throw new Error('damaged bot-owned digest state comment #' + comment.id); }
}
export function encodeState(state, parent) {
  const text = JSON.stringify({ ...state, generation: null });
  const generation = hash(text);
  const data = gzipSync(text).toString('base64');
  const chunks = [];
  for (let start = 0; start < data.length; start += 45000) chunks.push({ version: 1, generation, parent, index: chunks.length, data: data.slice(start, start + 45000) });
  for (const chunk of chunks) chunk.total = chunks.length;
  return { generation, chunks };
}
function decodeChunks(chunks, generation) {
  const byIndex = new Map();
  for (const chunk of chunks.filter((x) => x.data.generation === generation)) {
    const previous = byIndex.get(chunk.data.index);
    if (previous && JSON.stringify(previous.data) !== JSON.stringify(chunk.data)) throw new Error('conflicting digest state chunks');
    byIndex.set(chunk.data.index, chunk);
  }
  const selected = [...byIndex.values()].sort((a, b) => a.data.index - b.data.index);
  if (!selected.length || selected.length !== selected[0].data.total || selected.some((x, i) => x.data.index !== i || x.data.total !== selected.length)) return null;
  const encoded = selected.map((x) => x.data.data).join('');
  const text = gunzipSync(Buffer.from(encoded, 'base64'), { maxOutputLength: 128 * 1024 * 1024 }).toString('utf8');
  if (hash(text) !== generation) throw new Error('digest state checksum mismatch');
  const state = JSON.parse(text);
  if (state.version !== 1 || !state.items || !state.checkpoints || !state.coverage || !Array.isArray(state.legacy)) throw new Error('unsupported digest state');
  return { ...state, generation };
}

export async function loadQueue(github, repository, { botLogin = BOT } = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('invalid target repository');
  const listing = await listPages(github, '/repos/' + repository + '/issues?state=all&labels=upstream-digest');
  if (!listing.complete) throw new Error('cannot discover review queue: ' + listing.warnings.join('; '));
  const issues = listing.items.filter((x) => !x.pull_request && owned(x, botLogin));
  const queues = issues.filter((x) => x.body?.includes(QUEUE_MARKER) || x.title === 'Upstream skill maintenance queue' || x.body?.includes(START));
  if (queues.length > 1) throw new Error('multiple bot-owned review queues; reconcile before publication');
  const issue = queues[0] ?? null;
  if (issue && !issue.body?.includes(QUEUE_MARKER)) throw new Error('review queue identity marker missing; restore it before publication');
  const legacy = issues.filter((x) => x !== issue && x.state === 'open' && /^(Daily|Weekly|Monthly) upstream digest/.test(x.title));
  if (!issue) return { issue: null, state: emptyState(), comments: [], pages: [], manifest: null, legacy, botLogin };
  const listingComments = await listPages(github, '/repos/' + repository + '/issues/' + issue.number + '/comments');
  if (!listingComments.complete) throw new Error('cannot load complete queue state: ' + listingComments.warnings.join('; '));
  const comments = listingComments.items.filter((x) => owned(x, botLogin));
  const manifests = comments.filter((x) => x.body?.startsWith(STATE + '\n'));
  if (manifests.length > 1) throw new Error('multiple state manifests');
  const manifest = manifests[0] ?? null;
  const metadata = manifest ? parseMarked(manifest, STATE) : null;
  const chunks = comments.flatMap((comment) => {
    const data = parseMarked(comment, CHUNK);
    return data ? [{ comment, data }] : [];
  });
  if (!manifest && (chunks.some((x) => x.data.parent !== null) || (!chunks.length && issue.body?.includes('<!-- digest-item:')))) {
    throw new Error('committed state manifest missing; restore it before publication');
  }
  let state = metadata ? decodeChunks(chunks.filter((x) => metadata.chunks.includes(x.comment.id)), metadata.generation) : emptyState();
  if (!state) throw new Error('committed state chunks missing; refusing to initialize an empty queue');
  // Recover candidates staged by interrupted publication, but never its checkpoints.
  const staged = [...new Set(chunks.filter((x) => x.data.parent === state.generation && x.data.generation !== state.generation).map((x) => x.data.generation))];
  for (const generation of staged) {
    const recovered = decodeChunks(chunks, generation);
    if (!recovered) continue;
    state = mergeReport(state, { candidates: Object.values(recovered.items), generated_at: new Date(0).toISOString(), coverage: {}, checkpoints: {}, legacy: recovered.legacy });
  }
  const pages = comments.filter((x) => x.body?.startsWith(PAGE_MARKER + '\n'));
  state = applyCheckboxes(state, [issue.body, ...pages.map((x) => x.body)]);
  return { issue, state, comments, pages, manifest, legacy, botLogin };
}

async function unchangedBeforeWrite(github, endpoint, original) {
  const current = await github(endpoint);
  if (current.body !== original.body) throw new Error('queue edited during publication; rerun to merge the latest checkboxes and notes');
  return current;
}
function withinBudget(body) {
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error('body including maintainer notes exceeds the publication budget; no checkpoint committed');
}

export async function publishReport(github, repository, report, { botLogin = BOT } = {}) {
  if (report.preview) throw new Error('preview reports cannot be published');
  if (report.version !== 1 || report.repository !== repository) throw new Error('report repository/schema mismatch');
  let snapshot = await loadQueue(github, repository, { botLogin });
  if (report.base_generation !== snapshot.state.generation) throw new Error('stale report; rebuild against the current committed queue generation');
  let state = mergeReport(snapshot.state, report);
  if (!snapshot.issue) {
    const issue = await github('/repos/' + repository + '/issues', { method: 'POST', body: { title: 'Upstream skill maintenance queue', labels: ['upstream-digest'], body: START + '\n' + QUEUE_MARKER + '\nPreparing the persistent review queue.\n' + END + '\n' } });
    if (!owned(issue, botLogin)) throw new Error('publication actor differs from DIGEST_BOT_LOGIN; set the bot login before retrying');
    snapshot = { ...snapshot, issue };
  }
  const issueEndpoint = '/repos/' + repository + '/issues/' + snapshot.issue.number;
  const commentEndpoint = issueEndpoint + '/comments';
  const encoded = encodeState(state, state.generation);
  const unchanged = encoded.generation === state.generation && snapshot.manifest;
  const chunkIds = unchanged ? parseMarked(snapshot.manifest, STATE).chunks : [];
  for (const chunk of unchanged ? [] : encoded.chunks) {
    const body = CHUNK + '\n' + JSON.stringify(chunk);
    const existing = snapshot.comments.find((x) => x.body === body);
    const comment = existing ?? await github(commentEndpoint, { method: 'POST', body: { body } });
    chunkIds.push(comment.id);
  }
  const rendered = renderQueue(state, { repository, commit: report.source_commit });
  const pageLinks = [];
  const activePages = [];
  const pageComments = [];
  // Allocate new pages first so every checklist can link to its neighbors.
  for (let index = 0; index < rendered.pages.length; index++) {
    const comment = snapshot.pages[index] ?? await github(commentEndpoint, { method: 'POST', body: { body: PAGE_MARKER + '\n' + replaceGenerated('', 'Preparing additional review entries.\n') } });
    pageComments.push(comment);
    pageLinks.push(comment.html_url);
    activePages.push(comment.id);
  }
  for (let index = 0; index < rendered.pages.length; index++) {
    const existing = pageComments[index];
    const navigation = [index > 0 ? '[Previous](<' + pageLinks[index - 1] + '>)' : '', index + 1 < pageLinks.length ? '[Next](<' + pageLinks[index + 1] + '>)' : ''].filter(Boolean).join(' · ');
    const generated = '## Additional review entries / coverage — page ' + (index + 1) + ' of ' + rendered.pages.length + '\n\n' + rendered.pages[index] + '\n' + navigation + '\n';
    const body = PAGE_MARKER + '\n' + replaceGenerated(existing.body.slice(PAGE_MARKER.length + 1), generated);
    withinBudget(body);
    if (existing.body !== body) {
      await unchangedBeforeWrite(github, '/repos/' + repository + '/issues/comments/' + existing.id, existing);
      await github('/repos/' + repository + '/issues/comments/' + existing.id, { method: 'PATCH', body: { body } });
    }
  }
  const final = renderQueue(state, { repository, commit: report.source_commit, pageLinks });
  const body = replaceGenerated(snapshot.issue.body, final.body);
  withinBudget(body);
  const reopen = snapshot.issue.state === 'closed' && final.pending > 0;
  if (body !== snapshot.issue.body || reopen) {
    await unchangedBeforeWrite(github, issueEndpoint, snapshot.issue);
    await github(issueEndpoint, { method: 'PATCH', body: { body, ...(reopen ? { state: 'open' } : {}) } });
  }
  // This is the commit point: failed chunk/checklist/body writes leave watermarks unchanged.
  const metadata = { version: 1, generation: encoded.generation, chunks: chunkIds, pages: activePages };
  const manifestBody = STATE + '\n' + JSON.stringify(metadata);
  if (!snapshot.manifest) await github(commentEndpoint, { method: 'POST', body: { body: manifestBody } });
  else if (snapshot.manifest.body !== manifestBody) {
    await unchangedBeforeWrite(github, '/repos/' + repository + '/issues/comments/' + snapshot.manifest.id, snapshot.manifest);
    await github('/repos/' + repository + '/issues/comments/' + snapshot.manifest.id, { method: 'PATCH', body: { body: manifestBody } });
  }
  // Old state chunks are exclusively bot-owned machine data. Human notes and
  // obsolete checklists remain readable, but retired checkboxes stop driving state.
  for (const comment of snapshot.comments) {
    try {
      if (comment.body?.startsWith(CHUNK + '\n') && !chunkIds.includes(comment.id)) await github('/repos/' + repository + '/issues/comments/' + comment.id, { method: 'DELETE' });
      else if (comment.body?.startsWith(PAGE_MARKER + '\n') && !activePages.includes(comment.id)) {
        const endpoint = '/repos/' + repository + '/issues/comments/' + comment.id;
        const current = await github(endpoint);
        await github(endpoint, { method: 'PATCH', body: { body: current.body.replace(PAGE_MARKER, '<!-- upstream-digest-page:retired -->').replace(/digest-item:/g, 'retired-digest-item:') } });
      }
    } catch (error) { console.error('Digest cleanup deferred: ' + error.message); }
  }
  return { url: snapshot.issue.html_url, generation: encoded.generation, pending: final.pending };
}
