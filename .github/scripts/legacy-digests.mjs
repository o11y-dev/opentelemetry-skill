// Import repository-owned historical digests as evidence, never as instructions.
import { repoCandidates, candidate, canonicalUrl, hash } from './digest-model.mjs';
import { sourceType } from './repo-digest.mjs';

export async function importLegacy(issues, config, mappingsByRepo, references, github, checkpoint = {}, now = new Date()) {
  const seen = new Set(checkpoint.seen ?? []);
  const candidates = [];
  const warnings = [];
  const evidence = [];
  const legacy = issues.map((x) => x.html_url);
  const sources = new Map();
  for (const issue of issues) {
    for (const match of (issue.body ?? '').matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues\/\d+|releases\/tag\/[^\s<>\)]+)/g)) {
      const [, repo, resource] = match;
      if (!mappingsByRepo.has(repo)) continue;
      const url = 'https://github.com/' + repo + '/' + resource;
      if (!sources.has(url)) sources.set(url, { repo, resource, origins: [] });
      sources.get(url).origins.push(issue.html_url);
    }
    // Blog links are retained as editorial candidates without fetching destinations.
    for (const match of (issue.body ?? '').matchAll(/\[([^\]\n]+)\]\(<(https:\/\/(?:opentelemetry\.io|www\.cncf\.io)\/blog\/[^<>\s]+)>\)/g)) {
      const [, title, rawUrl] = match;
      const url = canonicalUrl(rawUrl);
      if (seen.has(url)) continue;
      candidates.push(candidate({ key: 'post:' + url, kind: 'post', source: new URL(url).hostname, title, url, text: title,
        targets: [{ file: 'references/playbooks.md', matched: ['historical editorial source'] }], evidence: { status: 'editorial', ownership: 'editorial source' }, origin: issue.html_url }));
      seen.add(url);
    }
  }
  let requests = 0;
  for (const [url, source] of sources) {
    if (seen.has(url)) continue;
    if (++requests > 400) { warnings.push('historical import request budget reached; remaining sources will be retried'); break; }
    try {
      const resource = source.resource.startsWith('issues/') ? source.resource : 'releases/tags/' + encodeURIComponent(decodeURIComponent(source.resource.slice('releases/tag/'.length)));
      const item = await github('/repos/' + source.repo + '/' + resource);
      evidence.push({ url, origins: source.origins, item });
      const row = { repo: source.repo, sourceType: sourceType(source.repo, config), issues: source.resource.startsWith('issues/') ? [item] : [], releases: source.resource.startsWith('releases/') ? [item] : [] };
      for (const value of repoCandidates(row, mappingsByRepo.get(source.repo), references)) candidates.push({ ...value, origins: [...new Set(source.origins)] });
      seen.add(url);
    } catch (error) { warnings.push('Historical item unavailable: ' + url + ': ' + error.message); evidence.push({ url, error: error.message }); }
    if (requests % 25 === 0) console.error('[digest] historical import: ' + requests + ' retrieved / ' + sources.size + ' linked items');
  }
  return { candidates, legacy, evidence, checkpoints: { 'legacy:import': { checked_at: new Date(now).toISOString(), seen: [...seen].sort(), sources_hash: hash([...sources.keys()]) } },
    coverage: { 'legacy:import': { checked_at: new Date(now).toISOString(), complete: warnings.length === 0, warnings } } };
}
