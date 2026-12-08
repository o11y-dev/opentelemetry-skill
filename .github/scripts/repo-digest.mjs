// Source membership and complete, bounded incremental release/issue discovery.

const DAY = 86400000;
export const lookbackDays = (frequency) => frequency === 'monthly' ? 35 : 14;
export function sourceType(repo, config) {
  const groups = config.source_groups ?? {};
  if ((groups.community_repos ?? []).some((x) => x.toLowerCase() === repo.toLowerCase())) return 'community';
  return (groups.official_owners ?? []).some((x) => x.toLowerCase() === repo.split('/')[0].toLowerCase()) ? 'official' : 'unclassified';
}
export function selectRepos(config, mappings, frequency) {
  const configured = config.frequencies?.[frequency];
  if (!Array.isArray(configured)) throw new Error('unknown frequency: ' + frequency);
  const critical = frequency === 'daily' ? mappings.filter((m) => m.priority === 'critical').flatMap((m) => (m.watches ?? []).map((w) => w.repo)) : [];
  return [...new Set([...configured, ...critical])];
}

export function sinceFor(checkpoint, frequency, now) {
  return checkpoint?.checked_at
    ? new Date(new Date(checkpoint.checked_at).getTime() - DAY).toISOString()
    : new Date(new Date(now).getTime() - lookbackDays(frequency) * DAY).toISOString();
}

// Minimal GraphQL connections exclude PRs and release assets. This avoids
// Search's separate quota/1,000-result ceiling and oversized release responses.
const ISSUES_QUERY = `query DigestIssues($owner: String!, $name: String!, $since: DateTime!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $after, states: [OPEN, CLOSED],
      filterBy: {since: $since}, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { number title body state url updatedAt labels(first: 50) { nodes { name } pageInfo { hasNextPage } } }
      pageInfo { endCursor hasNextPage }
    }
  }
}`;
const RELEASES_QUERY = `query DigestReleases($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    releases(first: 100, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { tagName name description isDraft isPrerelease publishedAt updatedAt url }
      pageInfo { endCursor hasNextPage }
    }
  }
}`;

async function collectConnection(github, repo, field, query, variables, maxPages, convert) {
  const [owner, name] = repo.split('/');
  const items = new Map();
  const warnings = [];
  let after = null;
  const cursors = new Set();
  for (let page = 0; page < maxPages; page++) {
    let data;
    try { data = await github('/graphql', { method: 'POST', readOnly: true, body: { query, variables: { owner, name, ...variables, after } } }); }
    catch (error) { warnings.push(error.message); return { items: [...items.values()], warnings, complete: false }; }
    const connection = data.data?.repository?.[field];
    if (data.errors?.length) warnings.push('GitHub ' + field + ' query errors: ' + data.errors.map((x) => x.type ?? 'query failed').join(', '));
    if (!Array.isArray(connection?.nodes) || !connection.pageInfo) {
      warnings.push('repository ' + field + ' connection unavailable; checkpoint retained');
      return { items: [...items.values()], warnings, complete: false };
    }
    for (const node of connection.nodes) {
      try {
        const item = convert(node, warnings);
        if (item) items.set(item.number ?? item.tag_name, item);
      } catch { warnings.push('invalid ' + field + ' node; checkpoint retained'); }
    }
    if (data.errors?.length || !connection.pageInfo.hasNextPage) return { items: [...items.values()], warnings, complete: warnings.length === 0 };
    const next = connection.pageInfo.endCursor;
    if (!next || cursors.has(next)) {
      warnings.push(field + ' pagination cursor missing or repeated; checkpoint retained');
      return { items: [...items.values()], warnings, complete: false };
    }
    cursors.add(next); after = next;
  }
  warnings.push(field + ' retrieval capped at ' + items.size + ' items; checkpoint retained');
  return { items: [...items.values()], warnings, complete: false };
}

export function collectIssues(github, repo, since, until, maxPages = 100) {
  return collectConnection(github, repo, 'issues', ISSUES_QUERY, { since }, maxPages, (issue, warnings) => {
    if (!issue?.updatedAt || !Number.isInteger(issue.number) || !issue.url) throw new Error('invalid issue');
    const updatedAt = new Date(issue.updatedAt).toISOString();
    if (issue.labels?.pageInfo?.hasNextPage) warnings.push('issue #' + issue.number + ' labels incomplete');
    if (updatedAt < since || updatedAt > until) return null;
    return { number: issue.number, title: issue.title, body: issue.body, state: issue.state.toLowerCase(), html_url: issue.url, updated_at: updatedAt, labels: (issue.labels?.nodes ?? []).filter((x) => x?.name) };
  });
}

export function collectReleases(github, repo, maxPages = 100) {
  return collectConnection(github, repo, 'releases', RELEASES_QUERY, {}, maxPages, (release) => {
    if (!release?.tagName || !release.url) throw new Error('invalid release');
    return { tag_name: release.tagName, name: release.name, body: release.description ?? '', draft: release.isDraft,
      prerelease: release.isPrerelease, published_at: release.publishedAt ? new Date(release.publishedAt).toISOString() : null,
      updated_at: release.updatedAt ? new Date(release.updatedAt).toISOString() : null, html_url: release.url };
  });
}

export async function collectRepo(repo, config, frequency, github, now = new Date(), checkpoints = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('invalid configured repository');
  const checkedAt = new Date(now).toISOString();
  const releaseKey = 'releases:' + repo;
  const issueKey = 'issues:' + repo;
  const since = sinceFor(checkpoints[releaseKey], frequency, now);
  const [releases, issues] = await Promise.allSettled([
    collectReleases(github, repo, config.limits?.release_pages ?? 100),
    collectIssues(github, repo, sinceFor(checkpoints[issueKey], frequency, now), checkedAt, config.limits?.issue_pages ?? 100),
  ]);
  const unpack = (result) => result.status === 'fulfilled' ? result.value : { items: [], warnings: [result.reason.message], complete: false };
  const releaseData = unpack(releases);
  const issueData = unpack(issues);
  const proposed = {};
  if (releaseData.complete) proposed[releaseKey] = { checked_at: checkedAt };
  if (issueData.complete) proposed[issueKey] = { checked_at: checkedAt };
  return { repo, sourceType: sourceType(repo, config),
    releases: releaseData.items.filter((r) => !r.draft && (r.published_at >= since || r.updated_at >= since) && r.published_at <= checkedAt),
    issues: issueData.items, checkpoints: proposed,
    coverage: {
      [releaseKey]: { checked_at: checkedAt, complete: releaseData.complete, inspected: releaseData.items.length, warnings: releaseData.warnings },
      [issueKey]: { checked_at: checkedAt, complete: issueData.complete, inspected: issueData.items.length, warnings: issueData.warnings },
    } };
}
