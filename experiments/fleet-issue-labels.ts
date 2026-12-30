/**
 * experiments/fleet-issue-labels.ts
 *
 * Proposes labels for an open GitHub issue in the cyanheads MCP fleet: its type
 * (one Choice over the canonical type labels), the cross-cutting flags (one Noul
 * each), severity and effort (Scores), and whether it is actionable. `derive`
 * turns the answers into a proposed label set and diffs it against the labels
 * already on the issue. Records are the `Issue` shape `scripts/label-issues.ts`
 * fetches; its `id` (`<repo>#<number>`) is what a truth file joins on.
 *
 * Canonical labels: `bug`, `enhancement`, `documentation`, `security`,
 * `performance`, `regression`, `breaking-change`, plus the grandfathered
 * `blocked-by-sdk`, `blocked-by-framework`, and `discussion`. `duplicate` and
 * `surplus-token-idea` are never proposed: the first needs candidate issues (a
 * second request), the second is a priority call, not a property of the issue.
 */

import { defineExperiment } from '../src/experiments/index.ts';
import { choice, noul, score } from '../src/questions/index.ts';

export interface Issue {
  /** `<repo>#<number>`. */
  readonly id: string;
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly author: string;
  readonly authorRole: 'maintainer' | 'outside';
  readonly comments: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type Derived = {
  readonly existing: string[];
  readonly proposed: string[];
  readonly other_flags: string[];
  readonly additions: string[];
  readonly removals: string[];
  readonly type_agrees: boolean;
  /** A different type label is already on the issue: a swap, the change most worth a second look. */
  readonly type_change: boolean;
  readonly set_agrees: boolean;
  readonly stale_days: number;
};

/** Body characters sent to Jev. Longer bodies cost accuracy (context rot), not just tokens. */
const BODY_CHARS = 6000;

/**
 * Flag policy is three-way: a flag Noul at or above FLAG_ADD proposes its label,
 * below FLAG_REMOVE proposes removing an existing one, and in between leaves
 * whatever is there alone.
 */
const FLAG_ADD = 0.7;
const FLAG_REMOVE = 0.35;
/** At most this many new flag labels per issue (the type label comes on top). */
const MAX_NEW_FLAGS = 1;

const TYPE_LABEL: Record<string, string | null> = {
  bug: 'bug',
  enhancement: 'enhancement',
  documentation: 'documentation',
  question: 'discussion',
  other: null,
};
const TYPE_LABELS = ['bug', 'enhancement', 'documentation', 'discussion'];

/** Which Noul answer drives each flag label, so a proposed change can show its probability. */
export const FLAG_ANSWER: Record<string, string> = {
  security: 'security',
  performance: 'performance',
  regression: 'regression',
  'breaking-change': 'breaking_change',
  'blocked-by-sdk': 'blocked_upstream',
  'blocked-by-framework': 'blocked_upstream',
};

export default defineExperiment({
  name: 'fleet-issue-labels',
  description: 'Type, flags, severity, and effort for open issues across the cyanheads fleet.',
  questions: {
    kind: choice(
      {
        question: 'What kind of issue is this?',
        focus:
          'Judge the primary request in `issue.title` and `issue.body`, not every topic mentioned.',
      },
      {
        bug: {
          what: 'Existing behavior is wrong: an error, crash, incorrect output, or a mismatch between documented and actual behavior.',
          not_for: 'A request for behavior that never existed, or a doc that is merely incomplete.',
        },
        enhancement: {
          what: 'A request for new or changed capability: a new tool, parameter, output field, integration, refactor, or improvement to how something works.',
          not_for: 'Fixing behavior that is currently wrong.',
        },
        documentation: {
          what: 'The code behaves correctly; the README, tool description, schema description, changelog, or comments are wrong, missing, or unclear.',
          not_for: 'A description bug that makes a tool reject valid input — that is a bug.',
        },
        question:
          'A question, discussion, or design conversation with no concrete change requested.',
        other: 'None of the above.',
      },
    ),
    security: noul(
      'Resolving the issue closes a security weakness in the project itself: a vulnerability, a leaked or mishandled credential, an injection, or a missing protection against an attacker.',
      {
        true: 'The issue names what an attacker or an unauthorized caller could do, or a secret that is exposed.',
        false:
          'Security data is only what the tool looks up, authentication is added as a feature, or text is escaped or decoded so that it displays correctly.',
      },
    ),
    performance: noul(
      'The main problem in the issue is that the project is slow, or uses too much memory, CPU, disk, or connections.',
      {
        true: 'The issue reports or fixes slowness, a memory or process leak, or heavy use of a resource.',
        false:
          'The issue is about rate limits or quotas, how large a response is, pagination, or configuration, and speed or resource use is at most a side effect.',
      },
    ),
    regression: noul(
      'The issue states that something worked before and broke after an update, upgrade, or change.',
      {
        true: 'A prior working state is claimed and the break is tied to a change.',
        false: 'No prior working state is claimed.',
      },
    ),
    breaking_change: noul(
      "Resolving the issue as described would require a major version bump: it removes or renames a tool, parameter, output field, env var, or config key, or changes one's type or meaning so that existing valid calls stop working.",
      {
        true: 'Existing valid calls or configs would fail or mean something different after the change.',
        false:
          'The change adds something, rejects input that was already invalid, fixes wrong behavior, or only affects internals, docs, or defaults.',
      },
    ),
    blocked_upstream: noul(
      'The issue explicitly states that work cannot proceed until a change lands elsewhere: in the MCP SDK, in the mcp-ts-core framework, or in a third-party API.',
      {
        true: 'The text says blocked, waiting on, depends on a pending release, or names an upstream issue that must land first.',
        false:
          'The issue merely uses, mentions, or builds on the framework or an API; the work could start today.',
      },
    ),
    needs_more_info: noul(
      'The issue lacks something needed to act on it: a reproduction, a version, an example input, or a clear statement of expected behavior.',
    ),
    actionable: noul(
      'A maintainer could start work on this issue today without asking the author anything.',
    ),
    severity: score('How serious is this issue for users of the project?', [
      'Cosmetic or trivial; no functional impact.',
      'Minor: a workaround exists or the impact is narrow.',
      'Major: a common path is broken or materially degraded.',
      'Critical: data loss, security exposure, or the project is unusable.',
    ]),
    effort: score(
      'How much work would resolving this issue take a maintainer who knows the codebase?',
      [
        'Trivial: a one-line or one-file change.',
        'Small: a focused change in one area with tests.',
        'Medium: several files or subsystems, or a design decision.',
        'Large: a new subsystem, a migration, or cross-repo coordination.',
      ],
    ),
  },
  state: (issue: Issue) => ({
    project:
      issue.repo === 'mcp-ts-core'
        ? 'mcp-ts-core (the framework every server imports)'
        : `${issue.repo} (an MCP server built on mcp-ts-core)`,
    issue: {
      title: issue.title,
      body:
        issue.body.length > BODY_CHARS
          ? `${issue.body.slice(0, BODY_CHARS)}\n…[truncated]`
          : issue.body,
      author: issue.authorRole,
      comment_count: String(issue.comments),
    },
  }),
  derive: (answers, issue): Derived => {
    const primary = TYPE_LABEL[answers.kind.choice] ?? null;
    const flagLabels: Array<[string, number]> = [
      ['security', answers.security.noul],
      ['performance', answers.performance.noul],
      ['regression', answers.regression.noul],
      ['breaking-change', answers.breaking_change.noul],
      [
        issue.repo === 'mcp-ts-core' ? 'blocked-by-sdk' : 'blocked-by-framework',
        answers.blocked_upstream.noul,
      ],
    ];
    const existing = issue.labels.filter((l) => l !== 'duplicate' && l !== 'surplus-token-idea');
    const existingType = existing.find((l) => TYPE_LABELS.includes(l)) ?? null;
    const prob = new Map(flagLabels);
    const strong = flagLabels
      .filter(([, p]) => p >= FLAG_ADD)
      .sort((a, b) => b[1] - a[1])
      .map(([l]) => l);
    const newFlags = strong.filter((l) => !existing.includes(l)).slice(0, MAX_NEW_FLAGS);
    const keptFlags = existing.filter(
      (l) => !TYPE_LABELS.includes(l) && (prob.get(l) ?? 1) >= FLAG_REMOVE,
    );
    const proposed = [...(primary ? [primary] : []), ...keptFlags, ...newFlags].sort();
    const additions = proposed.filter((l) => !existing.includes(l));
    const removals = existing.filter((l) => !proposed.includes(l));
    return {
      existing,
      proposed,
      other_flags: strong.filter((l) => !proposed.includes(l)),
      additions,
      removals,
      type_agrees: existingType === primary,
      type_change: existingType !== null && primary !== null && existingType !== primary,
      set_agrees: additions.length === 0 && removals.length === 0,
      stale_days: Math.floor((Date.now() - Date.parse(issue.updatedAt)) / 86_400_000),
    };
  },
});
