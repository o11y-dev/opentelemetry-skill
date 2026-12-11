#!/usr/bin/env node
// Publish a structured report only after read-only discovery/preview succeeds.
import fs from 'node:fs/promises';
import { githubClient } from './github-client.mjs';
import { publishReport, loadQueue } from './queue-store.mjs';
import { mergeReport, renderQueue } from './digest-model.mjs';

async function main() {
  const [filename = './digest.json', option] = process.argv.slice(2);
  if (option && option !== '--preview') throw new Error('usage: node create-or-update-digest-issue.mjs [digest.json] [--preview]');
  const report = JSON.parse(await fs.readFile(filename, 'utf8'));
  const repository = process.env.GITHUB_REPOSITORY ?? report.repository;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const github = githubClient({ token });
  const options = { botLogin: process.env.DIGEST_BOT_LOGIN };
  if (option === '--preview') {
    const snapshot = await loadQueue(github, repository, options);
    const result = renderQueue(mergeReport(snapshot.state, report), { repository, commit: report.source_commit });
    process.stdout.write(result.body + result.pages.join('\n\n'));
    return;
  }
  if (!token) throw new Error('missing GH_TOKEN / GITHUB_TOKEN');
  if (report.preview) throw new Error('preview reports cannot be published; rebuild a complete report');
  const result = await publishReport(github, repository, report, options);
  console.error('[queue] ' + result.url + ': ' + result.pending + ' pending');
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
