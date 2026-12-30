#!/usr/bin/env bun
/**
 * scripts/label-issues.ts
 *
 * Fetch the open issues of the named cyanheads repos, run the
 * `fleet-issue-labels` experiment over the maintainer-authored ones, and write a
 * report of proposed label changes. Report only: this script never edits an
 * issue.
 *
 *   fetch   per-repo `gh issue list` (never `gh search`, which under-reports) →
 *           results/issue-labels/<stamp>.issues.jsonl, every author; the
 *           maintainer filter runs at judge time so a saved fetch stays complete
 *   judge   one Jev request per issue (experiments/fleet-issue-labels.ts)
 *   report  proposed vs existing labels → <stamp>.rows.jsonl + <stamp>.report.md
 *
 * Reviewing the report:
 *   - It is the input to a hand review, not a queue to apply. Decide from the
 *     title where it settles the call; otherwise read the body and comments
 *     (`gh api repos/cyanheads/<repo>/issues/<n>`).
 *   - Label meanings: `regression` = worked before, broken after a change (an
 *     upstream API changing under a server is not one); `performance` = memory,
 *     CPU, latency, or resource usage (not rate-limit messaging, not oversized
 *     output); `breaking-change` = a public field, tool, or config key removed or
 *     renamed; `blocked-by-sdk` = needs `@modelcontextprotocol/sdk`;
 *     `blocked-by-framework` = needs mcp-ts-core. Check that a cited blocker is
 *     still open before adding either.
 *   - Description-contract mismatches filed as bugs stay `bug`. Jev under-weights
 *     `security` and `breaking-change`, so treat its removals of those as noise
 *     unless the body plainly agrees.
 *   - Apply what holds up one issue at a time with
 *     `gh issue edit -R cyanheads/<repo> <n> --add-label … --remove-label …`.
 *
 * Usage (from the repo root, so Bun loads `.env`):
 *   bun run scripts/label-issues.ts --repos a,b,c [--limit 20] [--concurrency 8]
 *   bun run scripts/label-issues.ts --repos a,b,c --fetch-only
 *   bun run scripts/label-issues.ts --from results/issue-labels/<stamp>.issues.jsonl
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import experiment, {
  type Derived,
  FLAG_ANSWER,
  type Issue,
} from '../experiments/fleet-issue-labels.ts';
import { JevClient } from '../src/client/index.ts';
import { readJsonl } from '../src/input/index.ts';
import { type RunRow, renderReport, runExperiment } from '../src/run/index.ts';

const OWNER = 'cyanheads';
const OUT_DIR = resolve(import.meta.dir, '../results/issue-labels');

const { values: args } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    repos: { type: 'string' },
    from: { type: 'string' },
    limit: { type: 'string' },
    'fetch-only': { type: 'boolean', default: false },
    concurrency: { type: 'string', default: '8' },
  },
});
const flags = z
  .object({
    limit: z.coerce.number().int().positive().optional(),
    concurrency: z.coerce.number().int().positive(),
  })
  .safeParse(args);
if (!flags.success) {
  console.error(z.prettifyError(flags.error));
  process.exit(1);
}

async function sh(cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if ((await proc.exited) !== 0) throw new Error(`${cmd.join(' ')}: ${err.trim()}`);
  return out;
}

async function fetchIssues(repo: string): Promise<Issue[]> {
  const raw = await sh([
    'gh',
    'issue',
    'list',
    '-R',
    `${OWNER}/${repo}`,
    '--state',
    'open',
    '--limit',
    '1000',
    '--json',
    'number,title,body,labels,author,createdAt,updatedAt,comments,url',
  ]);
  const items = JSON.parse(raw) as Array<{
    number: number;
    title: string;
    body: string | null;
    url: string;
    labels: Array<{ name: string }>;
    author: { login: string };
    createdAt: string;
    updatedAt: string;
    comments: unknown[];
  }>;
  return items.map((i) => ({
    id: `${repo}#${i.number}`,
    repo,
    number: i.number,
    url: i.url,
    title: i.title,
    body: i.body ?? '',
    labels: i.labels.map((l) => l.name).sort(),
    author: i.author.login,
    authorRole: i.author.login === OWNER ? 'maintainer' : 'outside',
    comments: i.comments.length,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  }));
}

async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++] as T;
        out.push(await fn(item));
      }
    }),
  );
  return out;
}

function evidence(row: RunRow, label: string): string {
  const a = row.answers[FLAG_ANSWER[label] ?? ''];
  return a?.type === 'noul' ? ` ${a.noul.toFixed(2)}` : '';
}

const cell = (s: string) => s.replace(/[\\|]/g, '\\$&').replace(/\s+/g, ' ').trim();

/**
 * One row per issue with a proposed change: type swaps first (both halves of the
 * swap appear in `change`), then the rest by id. Each proposed flag carries the
 * Noul probability behind it; the kind column carries the Choice and its
 * confidence.
 */
function proposalTable(rows: RunRow[], byId: Map<string, Issue>): string {
  const changed = rows
    .map((r) => ({ row: r, d: r.derived as Derived, issue: byId.get(r.id) }))
    .filter(({ d }) => d.additions.length > 0 || d.removals.length > 0)
    .sort(
      (a, b) =>
        Number(b.d.type_change) - Number(a.d.type_change) ||
        a.row.id.localeCompare(b.row.id, undefined, { numeric: true }),
    );
  if (changed.length === 0) return 'No label changes proposed.';
  const lines = ['| issue | title | existing | change | kind |', '|:--|:--|:--|:--|:--|'];
  for (const { row, d, issue } of changed) {
    if (!issue) throw new Error(`row ${row.id} has no source issue`);
    const kind = row.answers.kind;
    const kindCell = kind?.type === 'choice' ? `${kind.choice} ${kind.confidence.toFixed(2)}` : '';
    const change = [
      ...d.additions.map((l) => `+${l}${evidence(row, l)}`),
      ...d.removals.map((l) => `−${l}${evidence(row, l)}`),
    ].join(', ');
    const title = issue.title.length > 90 ? `${issue.title.slice(0, 89)}…` : issue.title;
    lines.push(
      `| [${row.id}](${issue.url}) | ${cell(title)} | ${d.existing.join(', ') || '—'} | ${change} | ${kindCell} |`,
    );
  }
  return lines.join('\n');
}

if (!args.repos && !args.from) {
  console.error('label-issues: pass --repos a,b,c or --from <issues.jsonl>');
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

let issues: Issue[];
/** Repos whose fetch failed: named in the report, and the script exits 2. */
const unfetched: string[] = [];
if (args.from) {
  issues = (await readJsonl(args.from)) as Issue[];
  console.error(`loaded ${issues.length} issues from ${args.from}`);
} else {
  const repos = (args.repos ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
  console.error(`fetching open issues from ${repos.length} repos…`);
  const perRepo = await pool(repos, 4, async (repo) => {
    try {
      return await fetchIssues(repo);
    } catch (error) {
      console.error(`! ${repo}: ${error instanceof Error ? error.message : String(error)}`);
      unfetched.push(repo);
      return [];
    }
  });
  issues = perRepo.flat().sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
  const issuesPath = resolve(OUT_DIR, `${stamp}.issues.jsonl`);
  writeFileSync(issuesPath, `${issues.map((i) => JSON.stringify(i)).join('\n')}\n`);
  console.error(`${issues.length} open issues → ${issuesPath}`);
}
if (unfetched.length > 0) process.exitCode = 2;
if (args['fetch-only']) process.exit();

const outsideCount = issues.filter((i) => i.authorRole === 'outside').length;
issues = issues.filter((i) => i.authorRole === 'maintainer');
issues = issues.slice(0, flags.data.limit);
if (issues.length === 0) {
  console.error('label-issues: no maintainer-authored issues to judge');
  process.exit(1);
}

const records = issues.map((i) => ({ id: `${i.repo}#${i.number}`, data: i }));
const byId = new Map(records.map((r) => [r.id, r.data]));
const rowsPath = resolve(OUT_DIR, `${stamp}.rows.jsonl`);
let done = 0;
const outcome = await runExperiment(new JevClient(), experiment, records, {
  concurrency: flags.data.concurrency,
  onRow: (row) => {
    appendFileSync(rowsPath, `${JSON.stringify(row)}\n`);
    done += 1;
    if (done % 25 === 0 || done === records.length) {
      process.stderr.write(`\r${done}/${records.length}`);
    }
  },
  onFailure: (f) => {
    process.stderr.write(`\n! ${f.id}: ${f.error.replace(/\s+/g, ' ').slice(0, 300)}\n`);
  },
});
process.stderr.write('\n');

const derived = outcome.rows.map((r) => r.derived as Derived);
const pct = (n: number) => `${((n / Math.max(1, derived.length)) * 100).toFixed(1)}%`;
const sum = (f: (d: Derived) => number) => derived.reduce((s, d) => s + f(d), 0);
const report = [
  `# Fleet issue labels — ${stamp}`,
  '',
  `${derived.length} maintainer-authored issues judged (${outsideCount} outside-authored skipped), ${outcome.failures.length} failed · model ${outcome.rows[0]?.model ?? '?'}`,
  ...(unfetched.length > 0 ? [`not fetched, so not judged: ${unfetched.join(', ')}`] : []),
  `type agrees with existing label: ${pct(derived.filter((d) => d.type_agrees).length)} · full set agrees: ${pct(derived.filter((d) => d.set_agrees).length)}`,
  `proposed: ${sum((d) => d.additions.length)} additions · ${sum((d) => d.removals.length)} removals · ${derived.filter((d) => d.type_change).length} type swaps, across ${derived.filter((d) => !d.set_agrees).length} issues`,
  '',
  'Nothing below is applied. Review each row; open the issue when the title alone does not settle it',
  '(`gh api repos/cyanheads/<repo>/issues/<n>`), and apply what holds up with',
  '`gh issue edit -R cyanheads/<repo> <n> --add-label … --remove-label …`.',
  '',
  '## Proposed changes',
  '',
  proposalTable(outcome.rows, byId),
  '',
  '## Distributions',
  '',
  '```',
  renderReport(experiment, outcome),
  '```',
  '',
].join('\n');
const reportPath = resolve(OUT_DIR, `${stamp}.report.md`);
writeFileSync(reportPath, report);
console.log(report);
console.log(`rows: ${rowsPath}\nreport: ${reportPath}`);
if (outcome.failures.length > 0) process.exitCode = 2;
