#!/usr/bin/env bun
/**
 * bin/jev.ts — the entry point.
 *
 *   bun run jev run <experiment> --input <path|-> [--out results/] [--limit N]
 *                   [--concurrency 8] [--model M] [--provider openrouter|typesafe]
 *                   [--keep-input] [--keep-state] [--resume <rows.jsonl>] [--dry-run]
 *   bun run jev ask --state <text|@file> [--noul "id=question"]...
 *                   [--choice "id=question|optA,optB"]... [--score "id=question|l0,l1,l2"]...
 *   bun run jev list
 *   bun run jev calibrate --rows <rows.jsonl> --truth <truth.jsonl> [--bins 10]
 *   bun run jev stability <rows.jsonl> <rows.jsonl>...
 *   bun run jev compare <before.jsonl> <after.jsonl>
 *
 * `run` writes one JSONL row per record plus a `.report.txt` to --out and prints
 * the report; `--resume` appends to an earlier run's rows instead, sending only
 * the records it lacks. `ask` is for one-off pokes without writing an
 * experiment file. `--dry-run` prints the first request payload, for the
 * provider and model the real call would use, and exits without calling Jev.
 * `calibrate` checks a run's probabilities against known answers (truth lines are
 * `{"id": "...", "truth": {"<question>": "<option>" | <level> | true | false}}`);
 * `stability` compares repeated runs over the same records; `compare` shows what
 * changed between two runs. None of the three calls Jev.
 */

import { appendFileSync, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  calibrate,
  compare,
  renderCalibration,
  renderComparison,
  renderStability,
  stability,
  truthLineSchema,
} from '../src/analysis/index.ts';
import { JevClient, JevHttpError, type Provider, type State } from '../src/client/index.ts';
import { listExperiments, loadExperiment, questionsFor } from '../src/experiments/index.ts';
import { loadRecords, readJsonl } from '../src/input/index.ts';
import { choice, noul, type Question, type Questions, score } from '../src/questions/index.ts';
import { type RunRow, readRows, renderReport, runExperiment } from '../src/run/index.ts';

const USAGE = `usage:
  jev run <experiment> --input <path|-> [--out results/] [--limit N] [--concurrency 8]
          [--model M] [--provider openrouter|typesafe] [--keep-input] [--keep-state]
          [--resume <rows.jsonl>] [--dry-run]
  jev ask --state <text|@file> [--noul "id=q"]... [--choice "id=q|a,b"]... [--score "id=q|l0,l1"]...
  jev list
  jev calibrate --rows <rows.jsonl> --truth <truth.jsonl> [--bins 10]
  jev stability <rows.jsonl> <rows.jsonl>...
  jev compare <before.jsonl> <after.jsonl>`;

/** The flags that are not free text. `parseArgs` hands every one over as a string. */
const flagsSchema = z.object({
  limit: z.coerce.number().int().positive().optional(),
  concurrency: z.coerce.number().int().positive(),
  bins: z.coerce.number().int().positive(),
  provider: z.enum(['openrouter', 'typesafe'] satisfies Provider[]).optional(),
});

try {
  await main();
} catch (error) {
  console.error(
    error instanceof z.ZodError
      ? z.prettifyError(error)
      : error instanceof Error
        ? error.message
        : String(error),
  );
  process.exit(1);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      input: { type: 'string', short: 'i' },
      out: { type: 'string', short: 'o', default: 'results' },
      limit: { type: 'string' },
      concurrency: { type: 'string', default: '8' },
      model: { type: 'string' },
      provider: { type: 'string' },
      'keep-input': { type: 'boolean', default: false },
      'keep-state': { type: 'boolean', default: false },
      resume: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      state: { type: 'string' },
      noul: { type: 'string', multiple: true, default: [] },
      choice: { type: 'string', multiple: true, default: [] },
      score: { type: 'string', multiple: true, default: [] },
      rows: { type: 'string' },
      truth: { type: 'string' },
      bins: { type: 'string', default: '10' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const [command, ...rest] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
  }
  const flags = flagsSchema.parse(values);

  /** A dry run builds the same client the real call would, minus the key. */
  const makeClient = (dryRun = false): JevClient =>
    new JevClient({
      ...(flags.provider !== undefined && { provider: flags.provider }),
      ...(values.model !== undefined && { model: values.model }),
      ...(dryRun && { apiKey: 'dry-run' }),
    });

  switch (command) {
    case 'list': {
      for (const name of await listExperiments()) console.log(name);
      break;
    }

    case 'run': {
      const ref = rest[0];
      if (!ref || !values.input) {
        console.error(USAGE);
        process.exit(1);
      }
      const experiment = await loadExperiment(ref);
      const loaded = (await loadRecords(values.input)).slice(0, flags.limit);
      if (loaded.length === 0) throw new Error(`no records in ${values.input}`);
      const prior = values.resume ? await readPriorRows(values.resume, experiment.name) : [];
      const answered = new Set(prior.map((r) => r.id));
      const records = loaded.filter((r) => !answered.has(r.id));
      if (values.resume) {
        console.error(
          `resuming: ${prior.length} row(s) on disk, ${records.length} record(s) to send`,
        );
      }

      if (values['dry-run']) {
        const first = records[0];
        if (first) {
          const payload = makeClient(true).payload(
            experiment.state(first.data),
            questionsFor(experiment, first.data),
          );
          console.log(JSON.stringify(payload, null, 2));
        }
        console.error(`\n${records.length} record(s) would be sent. Dry run — nothing called.`);
        break;
      }

      const client = makeClient();
      let rowsPath: string;
      if (values.resume) {
        rowsPath = resolve(values.resume);
      } else {
        // Milliseconds, so repeated runs started together (for `stability`) never share a file.
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
        const outDir = resolve(values.out);
        await mkdir(outDir, { recursive: true });
        rowsPath = join(outDir, `${experiment.name}-${stamp}.jsonl`);
      }
      const reportPath = `${rowsPath.replace(/\.jsonl$/, '')}.report.txt`;

      /** Rows and failures both count: a run with failures still reaches N/N. */
      let done = 0;
      const progress = (): void => {
        done += 1;
        if (done % 25 === 0 || done === records.length) {
          process.stderr.write(`\r${done}/${records.length}`);
        }
      };
      const outcome = await runExperiment(client, experiment, records, {
        concurrency: flags.concurrency,
        keepInput: values['keep-input'],
        keepState: values['keep-state'],
        // Appended synchronously, one line per row: a run that dies loses nothing it finished.
        onRow: (row) => {
          appendFileSync(rowsPath, `${JSON.stringify(row)}\n`);
          progress();
        },
        onFailure: (f) => {
          process.stderr.write(`\n! ${f.id}: ${f.error}\n`);
          progress();
        },
      }).catch((error: unknown) => {
        if (!(error instanceof JevHttpError && error.isAccountFailure)) throw error;
        const reason =
          error.status === 402
            ? 'the account is out of credit.'
            : 'the key was rejected. A key exported in the shell takes precedence over .env.';
        const finish = existsSync(rowsPath) ? `\nFinish it with --resume ${rowsPath}` : '';
        console.error(`\n${error.message}\nThe run stopped: ${reason}${finish}`);
        process.exit(1);
      });
      process.stderr.write('\n');

      const report = renderReport(experiment, {
        rows: [...prior, ...outcome.rows],
        failures: outcome.failures,
      });
      await Bun.write(reportPath, `${report}\n`);
      console.log(report);
      console.log(`\nrows: ${rowsPath}\nreport: ${reportPath}`);
      if (outcome.failures.length > 0) process.exitCode = 2;
      break;
    }

    case 'ask': {
      if (!values.state) {
        console.error(USAGE);
        process.exit(1);
      }
      const state: State = values.state.startsWith('@')
        ? await Bun.file(values.state.slice(1)).text()
        : values.state;
      const questions = parseAdHocQuestions(values.noul, values.choice, values.score);
      if (Object.keys(questions).length === 0) {
        throw new Error('ask needs at least one --noul/--choice/--score');
      }
      if (values['dry-run']) {
        console.log(JSON.stringify(makeClient(true).payload(state, questions), null, 2));
        break;
      }
      const result = await makeClient().ask(state, questions);
      console.log(JSON.stringify(result, null, 2));
      break;
    }

    case 'calibrate': {
      if (!values.rows || !values.truth) {
        console.error(USAGE);
        process.exit(1);
      }
      const rows = await readRows(values.rows);
      const truth = new Map(
        (await readJsonl(values.truth)).map((line) => {
          const { id, truth } = truthLineSchema.parse(line);
          return [id, truth];
        }),
      );
      console.log(renderCalibration(calibrate(rows, truth, flags.bins)));
      break;
    }

    case 'stability': {
      if (rest.length < 2) {
        console.error(USAGE);
        process.exit(1);
      }
      const runs = await Promise.all(rest.map(readRows));
      console.log(renderStability(stability(runs), runs.length));
      break;
    }

    case 'compare': {
      const [before, after] = rest;
      if (!before || !after || rest.length > 2) {
        console.error(USAGE);
        process.exit(1);
      }
      const [runA, runB] = await Promise.all([readRows(before), readRows(after)]);
      console.log(renderComparison(compare(runA, runB), [before, after]));
      break;
    }

    default:
      console.error(`unknown command "${command}"\n${USAGE}`);
      process.exit(1);
  }
}

/** The rows of an earlier run of `experiment`, which `--resume` appends to. */
async function readPriorRows(path: string, experiment: string): Promise<RunRow[]> {
  const rows = await readRows(path);
  const other = rows.find((r) => r.experiment !== experiment);
  if (other) {
    throw new Error(`${path} holds rows of experiment "${other.experiment}", not "${experiment}"`);
  }
  return rows;
}

/**
 * `id=question` for nouls; `id=question|a,b,c` for choices (options) and
 * scores (ordered levels). The id is optional: `question|a,b` gets `q<N>`. An id
 * is one word, so an `=` later in a question is part of the question.
 */
function parseAdHocQuestions(nouls: string[], choices: string[], scores: string[]): Questions {
  const questions: Record<string, Question> = {};
  let n = 0;
  const split = (spec: string, withList: boolean): { id: string; q: string; list: string[] } => {
    n += 1;
    const bar = withList ? spec.lastIndexOf('|') : -1;
    const head = bar < 0 ? spec : spec.slice(0, bar);
    const named = head.match(/^\s*([^\s=]+)\s*=(.*)$/s);
    const id = named?.[1] ?? `q${n}`;
    const q = (named?.[2] ?? head).trim();
    if (Object.hasOwn(questions, id)) throw new Error(`question id "${id}" is used twice`);
    const list =
      bar < 0
        ? []
        : spec
            .slice(bar + 1)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    if (withList && list.length < 2) {
      throw new Error(`"${spec}" needs |a,b,... with at least two entries`);
    }
    // A repeated choice option would collapse into one key.
    if (new Set(list).size < list.length) throw new Error(`"${spec}" repeats an entry`);
    return { id, q, list };
  };
  for (const spec of nouls) {
    const { id, q } = split(spec, false);
    questions[id] = noul(q);
  }
  for (const spec of choices) {
    const { id, q, list } = split(spec, true);
    questions[id] = choice(q, Object.fromEntries(list.map((o) => [o, null])));
  }
  for (const spec of scores) {
    const { id, q, list } = split(spec, true);
    questions[id] = score(q, list);
  }
  return questions;
}
