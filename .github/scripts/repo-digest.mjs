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
      nodes { number title body state url updatedAt labels(first: 50) { nodes { name } pageInfo { endCursor hasNextPage } } }
      pageInfo { endCursor hasNextPage }
    }
  }
}`;
const LABELS_QUERY = `query DigestLabels($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      labels(first: 100, after: $after) { nodes { name } pageInfo { endCursor hasNextPage } }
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

async function collectConnection(github, repo, field, query, variables, maxPages, convert, resume = {}) {
  const [owner, name] = repo.split('/');
  const items = new Map();
  const warnings = [];
  let after = resume.after ?? null;
  let labelProgress = { ...resume.labels };
  const result = () => {
    const value = { items: [...items.values()], warnings, complete: warnings.length === 0 };
    if (field === 'issues' && !value.complete) {
      value.resume = { after };
      if (Object.keys(labelProgress).length) value.resume.labels = labelProgress;
    }
    return value;
  };
  const cursors = new Set([after]);
  for (let page = 0; page < maxPages; page++) {
    let data;
    try { data = await github('/graphql', { method: 'POST', readOnly: true, body: { query, variables: { owner, name, ...variables, after } } }); }
    catch (error) { warnings.push(error.message); return result(); }
    const connection = data?.data?.repository?.[field];
    if (data?.errors?.length) warnings.push('GitHub ' + field + ' query errors: ' + data.errors.map((x) => x.type ?? 'query failed').join(', '));
    if (!Array.isArray(connection?.nodes) || typeof connection.pageInfo?.hasNextPage !== 'boolean') {
      warnings.push('repository ' + field + ' connection unavailable; checkpoint retained');
      return result();
    }
    // Partial GraphQL data is evidence, but cannot seed a later retry.
    const progress = data.errors?.length ? {} : labelProgress;
    for (const node of connection.nodes) {
      try {
        const item = await convert(node, warnings, progress);
        if (item) items.set(item.number ?? item.tag_name, item);
      } catch { warnings.push('invalid ' + field + ' node; checkpoint retained'); }
    }
    // Retry the entire page if any node or nested connection was incomplete.
    if (data.errors?.length || (field === 'issues' && warnings.length) || !connection.pageInfo.hasNextPage) return result();
    const next = connection.pageInfo.endCursor;
    if (!next || cursors.has(next)) {
      warnings.push(field + ' pagination cursor missing or repeated; checkpoint retained');
      return result();
    }
    cursors.add(next); after = next;
    labelProgress = {};
  }
  warnings.push(field + ' retrieval capped at ' + items.size + ' items; checkpoint retained');
  return result();
}

export function collectIssues(github, repo, since, until, maxPages = 100, resume = {}, labelPages = 100) {
  const [owner, name] = repo.split('/');
  // Share the follow-up request budget across all issues in this repository.
  async function collectLabels(issue, warnings, progress) {
    const labels = new Map();
    const cursors = new Set();
    // Only reuse successfully read label pages for the same issue revision.
    const saved = progress[issue.number];
    let page = saved?.updatedAt === issue.updatedAt ? saved : issue.labels;
    let errors;
    try {
      while (true) {
        for (const label of page?.nodes ?? []) if (label?.name) labels.set(label.name, label);
        if (errors?.length) throw new Error(errors.map((x) => x.type ?? 'query failed').join(', '));
        if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') throw new Error('connection unavailable');
        const { hasNextPage, endCursor: cursor } = page.pageInfo;
        if (hasNextPage && (!cursor || cursors.has(cursor))) throw new Error('pagination cursor missing or repeated');
        if (cursors.size) {
          progress[issue.number] = { updatedAt: issue.updatedAt, nodes: [...labels.values()], pageInfo: page.pageInfo };
        }
        if (!hasNextPage) break;
        cursors.add(cursor);
        if (labelPages <= 0) throw new Error('retrieval capped');
        labelPages--;
        const variables = { owner, name, number: issue.number, after: cursor };
        const data = await github('/graphql', { method: 'POST', readOnly: true, body: { query: LABELS_QUERY, variables } });
        errors = data?.errors;
        page = data?.data?.repository?.issue?.labels;
      }
    } catch (error) {
      warnings.push('issue #' + issue.number + ' labels incomplete: ' + error.message + '; checkpoint retained');
    }
    return [...labels.values()];
  }
  return collectConnection(github, repo, 'issues', ISSUES_QUERY, { since }, maxPages, async (issue, warnings, progress) => {
    if (!issue?.updatedAt || !Number.isInteger(issue.number) || !issue.url) throw new Error('invalid issue');
    const updatedAt = new Date(issue.updatedAt).toISOString();
    if (updatedAt < since || updatedAt > until) return null;
    return { number: issue.number, title: issue.title, body: issue.body, state: issue.state.toLowerCase(), html_url: issue.url, updated_at: updatedAt, labels: await collectLabels(issue, warnings, progress) };
  }, resume);
}

export function collectReleases(github, repo, maxPages = 100) {
  return collectConnection(github, repo, 'releases', RELEASES_QUERY, {}, maxPages, (release) => {
    if (!release?.tagName || !release.url) throw new Error('invalid release');
    return { tag_name: release.tagName, name: release.name, body: release.description ?? '', draft: release.isDraft,
      prerelease: release.isPrerelease, published_at: release.publishedAt ? new Date(release.publishedAt).toISOString() : null,
      updated_at: release.updatedAt ? new Date(release.updatedAt).toISOString() : null, html_url: release.url };
  });
}

export async function collectRepo(repo, config, frequency, github, now = new Date(), checkpoints = {}, coverage = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('invalid configured repository');
  const checkedAt = new Date(now).toISOString();
  const releaseKey = 'releases:' + repo;
  const issueKey = 'issues:' + repo;
  const since = sinceFor(checkpoints[releaseKey], frequency, now);
  const resume = coverage[issueKey]?.resume;
  const issueSince = resume?.since ?? sinceFor(checkpoints[issueKey], frequency, now);
  const until = resume?.until ?? checkedAt;
  const [releases, issues] = await Promise.allSettled([
    collectReleases(github, repo, config.limits?.release_pages ?? 100),
    collectIssues(github, repo, issueSince, until, config.limits?.issue_pages, resume, config.limits?.label_pages),
  ]);
  const unpack = (result) => result.status === 'fulfilled' ? result.value : { items: [], warnings: [result.reason.message], complete: false };
  const releaseData = unpack(releases);
  const issueData = unpack(issues);
  const proposed = {};
  if (releaseData.complete) proposed[releaseKey] = { checked_at: checkedAt };
  const issueCoverage = { checked_at: until, complete: issueData.complete, inspected: issueData.items.length, warnings: issueData.warnings };
  if (issueData.complete) proposed[issueKey] = { checked_at: until };
  else {
    issueCoverage.resume = { since: issueSince, until, ...(issueData.resume ?? resume ?? { after: null }) };
    if (resume) issueCoverage.warnings = [...new Set([...(coverage[issueKey].warnings ?? []), ...issueData.warnings])];
  }
  return { repo, sourceType: sourceType(repo, config),
    releases: releaseData.items.filter((r) => !r.draft && (r.published_at >= since || r.updated_at >= since) && r.published_at <= checkedAt),
    issues: issueData.items, checkpoints: proposed,
    coverage: {
      [releaseKey]: { checked_at: checkedAt, complete: releaseData.complete, inspected: releaseData.items.length, warnings: releaseData.warnings },
      [issueKey]: issueCoverage,
    } };
}
