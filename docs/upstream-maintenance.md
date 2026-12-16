# Upstream maintenance queue

The watcher collects external evidence for human review. One persistent GitHub
issue holds the queue; maintainers apply skill edits separately after verifying
the evidence. It uses the existing GitHub token and deterministic rules, with no
model service or additional credentials.

## Sources and cadence

The coordinator in [upstream-tier1.yml](../.github/workflows/upstream-tier1.yml)
runs daily. It checks which daily, weekly, and monthly UTC periods remain due,
including missed periods, using committed collection checkpoints. A partial
failure leaves that cadence due for the next invocation. Manual runs default to
preview and can select one frequency.

Repository/feed membership is configured in
[repos.json](../.github/scripts/repos.json). Critical mappings add daily polling;
they do not make every source item high priority. All discovered releases are
considered, including intermediate versions, package-specific tags, edited
release notes, and prereleases. GitHub's repository issues connection excludes
pull requests and avoids the Search API's separate quota and 1,000-result limit.
Minimal release queries omit asset inventories to avoid oversized responses.
Each run reads up to `limits.issue_pages` issue pages and `limits.release_pages`
release pages per repository. Issues include the first 50 labels. Follow-up
requests for more labels share a separate `limits.label_pages` budget across
all issues in that repository.

When an issue scan reaches its limit, the queue saves the original time window
and the cursor after the last complete page in the source's coverage record.
The next run resumes there. A failed issue or label request leaves the affected
issue page due for retry. If the label budget runs out within a page, the
queue retains successful label lookups for unchanged issues on that page.
Candidates and warnings remain visible while the window is incomplete.
Finishing the window advances the issue checkpoint only
to its original end, so a newer UTC period can still be due.

The [upstream mapping](../.github/upstream-map.yaml) connects source paths and
topics to local references. Identifier matches from the reference text improve
routing. Administrative membership requests, dashboards, and ordinary CI failures
are excluded; relevant security reports remain eligible. Security, breaking
changes, removals, and deprecations rank first, followed by compatibility and
correctness changes, then other relevant reports and editorial material.
Within a priority, new or changed evidence appears first; older pending entries
remain available in the same queue.

Mapped paths are compared between pinned upstream commits in temporary bare Git
repositories. Upstream files are never checked out or executed; Git hooks,
external diffs, and text conversion are disabled. Broad README/docs/source
watches also require a topic or taught-identifier match. Missing path globs are
reported so stale mappings can be repaired.

Each source uses its last successful checkpoint with an overlapping day to
recover from delayed indexing. Only open historical digest issues are imported;
closed historical digests stay archived. Initial discovery uses 14 days for
daily/weekly sources and 35 for monthly sources. Default-branch changes have
unverified release status, even when their commits may already be included in a
release. The first path poll establishes a clearly
reported current-commit baseline; it does not claim a review of previous history.
RSS feeds have finite retention. If a feed no longer covers the polling gap,
the queue reports that gap rather than claiming complete coverage.

## Reviewing entries

Each entry supplies evidence, a source version or commit, ownership and maturity,
a relevance explanation, and links to potentially affected references. These are
review candidates, not an assertion that the skill is wrong. Unreleased code and
proposals do not establish released behavior; closing an upstream issue does not
prove a fix shipped. Official ownership does not endorse arbitrary issue text.

- Check an entry when its current evidence has been reviewed, whether it led to
  an edit or required no action. Uncheck it to reopen.
- Entries use stable IDs and evidence fingerprints. Duplicate observations across
  schedules share one entry; materially changed evidence returns it to pending.
  Separate Git polling intervals retain separate change sets, so a later diff
  cannot replace an earlier unreviewed change to the same reference.
- Closing the shared queue does not review its entries; polling reopens it when
  pending entries remain. Historical digest issues retain their original states.
- Pending entries survive lookback windows. Checked entries remain in the same
  queue history, with additional checklists in linked comments when necessary.
- Keep free-form notes outside the generated-section markers in the issue or
  checklist comments. Refreshes preserve those notes. If a reviewer edits a
  section during publication, the publisher aborts and the next run merges the
  latest checkboxes instead of knowingly overwriting them.
- Do not edit or delete bot-owned machine-state comments. Their compressed,
  checksummed chunks and manifest retain checkpoints and review revisions.

The initial run imports unique relevant links from existing bot-owned digest
issues and retains their provenance. Historical issue states are left unchanged.
Failed imports remain visible and retry without discarding successful imports.

## Preview and validation

Run from the repository root with Node 20+ and Git:

```sh
node --test .github/scripts/*.test.mjs
python .github/scripts/check_markdown_links.py
node .github/scripts/build-digest.mjs due --preview
```

The builder performs read-only GitHub discovery and writes `digest.json` and
`digest.md`. For a smaller live preview:

```sh
node .github/scripts/build-digest.mjs daily --preview \
  --repos open-telemetry/semantic-conventions-genai
```

Preview reports cannot be published. A normal coordinator run builds a complete
report, then calls:

```sh
node .github/scripts/create-or-update-digest-issue.mjs ./digest.json
```

The publisher re-reads queue state and checkboxes before writing. A report built
against an older committed generation is rejected and must be rebuilt. Body and
comment limits are measured in UTF-8 bytes; whole entries move into additional
checklists rather than being cut mid-entry. Workflow artifacts retain the full
collected evidence and preview for 30 days; durable review state lives in the
queue comments independently of artifact retention.

`GH_TOKEN` or `GITHUB_TOKEN` provides repository read and issue-write access.
`GITHUB_REPOSITORY` selects the target repository. `DIGEST_BOT_LOGIN` defaults to
`github-actions[bot]`; set it explicitly when using another automation account.
Only that bot's marked issue/comments are eligible for machine state.

## Failure recovery

Collection failures do not erase previous entries. Each successful source can
propose its own checkpoint; incomplete sources retain theirs. During publication,
new candidates are staged in immutable chunks before checklist writes. The state
manifest commits only after all checklists and the queue body publish. A retry
recovers staged candidates without advancing their uncommitted checkpoints.
Identical rebuilt reports perform no writes, and timestamp-only collection
changes do not rewrite the visible queue.

If Git can no longer retrieve a previous upstream SHA, the collector keeps its
baseline and reports the error. A maintainer can explicitly establish a new one
using the manual workflow's `reset_baseline` input or:

```sh
node .github/scripts/build-digest.mjs due --reset-baseline owner/repository
```

This preserves existing review entries and reports the reset. Preview that reset
first when investigating a rewritten or unavailable source history. Missing or
corrupt committed state fails closed; restore the bot's state comments from
GitHub history rather than initializing an empty queue. Large maintainer notes
that exceed GitHub's size budget also block publication and checkpoint commits
until the notes are moved to a separate comment.
