# jev-harness

**Visibility:** public
**GitHub Issues:** yes — run `gh issue list` before starting; file what you don't fix
**Releases:** yes — version bump, dated changelog, annotated tag, GitHub Release
**Gate:** `bun run check`
**Ships to:** GitHub only, no registry

Bun/TypeScript harness for TypeSafe's Jev decision model. An **experiment** (`experiments/<name>.ts`) declares typed questions and a record → `state` mapper; `bun run jev run <name> --input <path>` sends every record to Jev through OpenRouter and writes JSONL rows plus a report to `results/`. Apache-2.0.

**Orientation:** this file is the behavioral layer. `README.md` has the command table, env vars, and structure. `docs/jev-prompting.md` is the condensed guide to writing questions; the live TypeSafe docs ([index](https://docs.typesafe.ai/llms.txt)) are the source of truth and every doc page serves Markdown with `.md` appended.

## Stack & gate

Bun ≥1.3, TypeScript strict (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`), Zod at the API edge, Biome for lint and format, Bun's native test runner. **Gate: `bun run check`** (typecheck → lint → test → changelog sync). `bun test` and `bun run test` are equivalent here. Zod is the only runtime dependency; don't add the TypeSafe or OpenRouter SDKs — `src/client/jev-client.ts` is the client on purpose (see `docs/decisions.md`).

## Running it

| Mode | Command | Notes |
|:---|:---|:---|
| Payload preview | `bun run jev run <exp> --input <path> --dry-run` | No key needed; prints the first request |
| Run | `bun run jev run <exp> --input <path>` | Needs `OPENROUTER_API_KEY` in `.env`; exit code 2 if any record failed, 1 if the key was rejected or the account is out of credit |
| Resume | `bun run jev run <exp> --input <path> --resume <rows>` | Sends only the records the rows file lacks (failures included), appends, rewrites the report over all rows |
| One-off | `bun run jev ask --state "..." --noul "..." --choice "id=q\|a,b"` | Ad-hoc questions, JSON result to stdout |
| List | `bun run jev list` | Experiments under `experiments/` |
| Calibrate | `bun run jev calibrate --rows <rows> --truth <truth>` | Offline; truth lines are `{id, truth: {question: option \| level \| boolean}}`; prints a threshold sweep per question |
| Stability | `bun run jev stability <rows> <rows>...` | Offline; same records sent more than once |
| Compare | `bun run jev compare <before> <after>` | Offline; what changed after a rewrite, model bump, or state change. Re-measure every question rewrite with it |

Results land in `results/` (gitignored). The row's `model` field is the versioned ID that answered — log it when comparing runs.

## Architecture

Record → `experiment.state(record)` → `JevClient.ask(state, questionsFor(experiment, record))` → typed answers → `experiment.derive(answers, record)` → JSONL row; `renderReport` tallies the rows. `questions` is an object, or a function of the record when options come from the record (`experiments/tool-ranking.ts`); one request per record either way.

| Path | Role |
|:---|:---|
| `bin/jev.ts` | CLI (`node:util` `parseArgs`, typed flags through a Zod schema); `run` / `ask` / `list` / `calibrate` / `stability` / `compare` |
| `src/client/jev-client.ts` | Both providers, one request body; retry on 408/429/5xx/timeouts/dropped connections honoring `retry-after` up to a minute, `JevHttpError` for a non-2xx answer, Zod response validation, the billed cost (listed price when the response states none) |
| `src/questions/questions.ts` | `choice` / `score` / `noul` builders; `AnswersFor<Qs>` infers answer types from the question map |
| `src/experiments/experiment.ts` | `defineExperiment` and `questionsFor`; `state`/`derive` are method signatures, and `QuestionsBuilder` a method-derived type, so typed experiments assign to the runner's `Experiment` |
| `src/experiments/load-experiment.ts` | Resolves a path or bare name under `experiments/` |
| `src/input/records.ts` | JSONL / JSON / text / directory / stdin → `{ id, data }`; rejects an input whose ids repeat, since every reader joins on `id`; `readJsonl` (rows, truth files) names the path and line of a bad line |
| `src/run/runner.ts` | Worker-pool runner; rows stream via `onRow`; stops taking records and throws at the first 401/402/403 instead of failing every record, and when `onRow` or `onFailure` throws |
| `src/run/read-rows.ts` | Reads a rows file back, checked against the row shape; every command that takes rows goes through it |
| `src/run/report.ts` | Text report; question ids come from the answers when questions are built per record; `!` notes flag a question whose answer barely varies |
| `src/analysis/` | `calibrate` (reliability bins, accuracy, Brier, ECE, threshold sweep, Score level error, counts of the truth values and truth records it could not score), `stability` (largest pairwise difference per question), and `compare` (directional before/after diff with the changed records) over rows on disk |

## The rules that matter

- **Questions and thresholds live in the experiment file.** Never scatter them into `src/`. The experiment file is the unit a human reviews.
- **`null` is only a Choice option value.** The question types enforce that; a null Score level is a 400. Everything else in a question takes a string or structured JSON, sent to both providers as written.
- **Never send the label in the state** when an experiment measures agreement with a carried label (`mcp-error-triage` keeps `errorClass` out of `state` and compares in `derive`). A label can hide in another field: `fleet-issue-labels` titles open with `bug(…):` or `feat(…):`, which matches the truth on 95.9% of issues by itself.
- **Pinned model by default.** `typesafe/jev-1.16` / `jev-1.16.0`. Don't switch the default to `jev-latest`; thresholds tuned on one version have to be measured again on the next.
- **Keep the harness thin.** New capability goes in an experiment first; it moves into `src/` only when a second experiment needs it.
- **`mcp-error-triage` has a downstream consumer.** RemoteSysAdmin's `scripts/triage-mcp-errors.ts` spawns `jev run mcp-error-triage` and reads `answers.origin`, `answers.message_clarity`, `derived.origin_disagrees`, and `derived.opaque_message` from the rows, joined on the record `id`. Renaming any of those, or the experiment, breaks it; change both repos together.
- **`jev-computer-use` links this package** (`bun link`) and imports the client, question builders, record loader, and calibration by subpath, and it runs on the default model here. After changing an export or the default, run its `bun run check`, and for a model change its offline eval too.
- **Rows are the record of a run.** Don't add fields that bloat rows by default — `--keep-input` / `--keep-state` exist for that.
- `.env` is gitignored and holds the only secrets. Never write a key with a file tool; open `.env` in an editor for the user to paste.
- **A shell-exported `OPENROUTER_API_KEY` wins over `.env`** (Bun does not override variables already in the environment). A stale export in a shell startup file stops the run at the first record with `401 {"error":{"message":"User not found."}}` even though `.env` is right. Diagnose with `bun -e 'console.log(process.env.OPENROUTER_API_KEY?.slice(-5))'` against the tail of the `.env` value; bypass with `env -u OPENROUTER_API_KEY bun run jev …`; fix by updating the export.

## Where things live

- `docs/decisions.md` — append-only decisions with rationale; add an entry when you change a default.
- `docs/findings.md` — what measurement has shown about Jev (stability, calibration by answer type, which signals held up). Read it before choosing a threshold; update the matching section when a new run supersedes it.
- `docs/jev-prompting.md` — question-writing rules; re-check the live jaggedness page when a new Jev version ships.
- `docs/ideas/` — write-ups of experiments worth running later, one file each with status, design, evaluation plan, and kill criteria: `literal-client-probe.md` (Jev as a weak-client reader of MCP tool descriptions), `tool-ranker.md` (Jev as a reranker for tool search). Add a file here when an idea is worth keeping; re-read its open questions before building from one.
- **Issue labels:** `bug` / `enhancement` / `documentation` are for the harness itself; `idea` marks a parked write-up that lives in `docs/ideas/` (one issue per file, body points at the doc); `experiment` marks a concrete run to do — a question, the data, and what result would settle it. An `idea` becomes an `experiment` when someone commits to running it. `duplicate` / `wontfix` for closing.
- `changelog/` — one file per version; `CHANGELOG.md` is generated (`bun run changelog:build`), never hand-edited.
- `samples/` — small synthetic inputs; `results/` — run output, gitignored.
- `scripts/label-issues.ts` — the driver for `experiments/fleet-issue-labels.ts`: fetches open issues with `gh issue list`, runs the experiment, and writes a proposed-label report to `results/issue-labels/` (the hand-labeled `truth.jsonl` for `calibrate` lives there too). Report only; its header holds the review procedure and label meanings.

## Triggers

| When the ask is | Do this |
|:---|:---|
| "new experiment for X", "try Jev on X" | Copy `experiments/ticket-routing.ts` (or `tool-ranking.ts` when options come from the record), write the `state` mapper for X's record shape, read `docs/jev-prompting.md` before writing questions, `--dry-run` first |
| "I reworded a question", "did the change help" | Run again over the same input, then `jev compare <before> <after>`; with labels, `calibrate` both |
| "run X on this data" | `bun run jev run <exp> --input <path>`; report the printed summary and the two result paths |
| "compare with GPT / Gemini / another model" | Run the experiment again with `--model <id>` for a decision model on OpenRouter (`README.md` § Comparing with another model), then `jev compare`. No chat-completions path: a chat model returns no probabilities |
| "switch to TypeSafe direct" | `JEV_PROVIDER=typesafe` + `TYPESAFE_API_KEY` in `.env`; nothing else changes |
| "new Jev version" | Measure before switching: run each experiment on the old and new version (`--model`) over the same real input, `jev compare` the two, `calibrate` both where truth exists (`results/issue-labels/truth.jsonl`), and read the rows that moved. Then update `PROVIDERS[*].defaultModel`, `.env.example`, and the README; re-read the [jaggedness](https://docs.typesafe.ai/model-jaggedness.md) and [changelog](https://docs.typesafe.ai/changelog.md) pages; record it in `docs/findings.md`, `docs/decisions.md`, and the changelog |

## Commit stance

Standing commit+push grant once `bun run check` is green. Versioned: a release is a version bump in `package.json` + README badge, a `changelog/<series>/<version>.md` entry, `bun run changelog:build`, commit, annotated `vX.Y.Z` tag, push, and a GitHub Release from the tag (`gh release create vX.Y.Z --verify-tag --notes-from-tag`). No publish pipeline.

GitHub disables the CodeQL workflow after 60 days without a commit, and a push does not turn it back on. After pushing, check `gh workflow list --all`; `gh workflow enable CodeQL` restores it.
