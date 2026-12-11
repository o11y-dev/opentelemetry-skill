// Small bounded GitHub client shared by collection and publication.
export async function readLimited(response, limit = 12 * 1024 * 1024) {
  const advertised = Number(response.headers?.get('content-length'));
  if (advertised > limit) throw new Error('response exceeds ' + limit + ' bytes');
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > limit) throw new Error('response exceeds ' + limit + ' bytes');
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error('response exceeds ' + limit + ' bytes');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString('utf8');
}

export function githubClient({ token, fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let lastWrite = 0;
  return async function github(path, { method = 'GET', body, readOnly = false } = {}) {
    const url = new URL(path.startsWith('/') ? 'https://api.github.com' + path : path);
    if (url.origin !== 'https://api.github.com' || url.username || url.password) throw new Error('unexpected GitHub API host');
    const isRead = method === 'GET' || (method === 'POST' && url.pathname === '/graphql' && readOnly && /^\s*query\b/.test(body?.query ?? ''));
    if (readOnly && !isRead) throw new Error('readOnly requires a GraphQL query');
    if (!isRead) {
      const delay = Math.max(0, lastWrite + 1000 - Date.now());
      if (delay) await sleep(delay);
      lastWrite = Date.now();
    }
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(url.href, { method, headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
        'User-Agent': 'otel-upstream-watcher', 'X-GitHub-Api-Version': '2022-11-28',
      }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000), redirect: 'error' });
      if (res.ok) return res.status === 204 ? null : JSON.parse(await readLimited(res));
      const rateLimited = res.status === 429 || (res.status === 403 && (res.headers?.get('x-ratelimit-remaining') === '0' || res.headers?.get('retry-after')));
      const retryAfter = Number(res.headers?.get('retry-after') || 0) * 1000;
      const reset = Number(res.headers?.get('x-ratelimit-reset') || 0) * 1000 - Date.now();
      const delay = rateLimited ? Math.max(retryAfter, reset, 1000) : 1000 * (attempt + 1);
      // Never retry writes after an uncertain result; the publisher reconciles by markers.
      if (isRead && attempt < 2 && (rateLimited || res.status >= 500) && delay <= 30000) {
        await res.body?.cancel();
        await sleep(delay);
        continue;
      }
      await res.body?.cancel();
      const error = new Error('GitHub HTTP ' + res.status + (rateLimited ? ' (rate limited)' : '') + ': ' + url.pathname);
      error.status = res.status;
      throw error;
    }
  };
}

export async function listPages(github, endpoint, { maxPages = 100 } = {}) {
  const items = [];
  const warnings = [];
  for (let page = 1; page <= maxPages; page++) {
    let data;
    try { data = await github(endpoint + (endpoint.includes('?') ? '&' : '?') + 'per_page=100&page=' + page); }
    catch (error) { warnings.push(error.message); return { items, warnings, complete: false }; }
    const batch = data;
    if (!Array.isArray(batch)) return { items, warnings: [...warnings, 'invalid paginated GitHub response; checkpoint retained'], complete: false };
    items.push(...batch);
    if (batch.length < 100) return { items, warnings, complete: warnings.length === 0 };
  }
  warnings.push('retrieval capped at ' + items.length + ' items; checkpoint retained');
  return { items, warnings, complete: false };
}
