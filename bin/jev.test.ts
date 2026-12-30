import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');

async function jev(
  args: string[],
  env: Record<string, string> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  // `--no-env-file`: the checkout's own `.env` must not decide what these assert.
  const proc = Bun.spawn(['bun', '--no-env-file', 'bin/jev.ts', ...args], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

const DRY_RUN = ['run', 'mcp-error-triage', '--input', 'samples/mcp-errors.jsonl', '--dry-run'];

/** A rows file holding one answered record, as an earlier run would have left it. */
async function rowsFile(id: string, experiment: string): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), 'jev-rows-')), 'prior.jsonl');
  const row = {
    id,
    experiment,
    model: 'm',
    answers: { urgent: { type: 'noul', noul: 0.4 } },
    usage: { inputTokens: 1, outputTokens: 1 },
    costUsd: 0,
    latencyMs: 1,
    attempts: 1,
  };
  await Bun.write(path, `${JSON.stringify(row)}\n`);
  return path;
}

describe('jev CLI flags', () => {
  test.each([
    ['--concurrency', 'abc'],
    ['--concurrency', '0'],
    ['--limit', 'abc'],
    ['--bins', '0'],
    ['--provider', 'foo'],
  ])('rejects %s %s by name, without a stack trace', async (flag, value) => {
    const { exitCode, stderr } = await jev([...DRY_RUN, flag, value]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain(flag.slice(2));
    expect(stderr).not.toContain('    at ');
  });

  test('--limit caps the records sent', async () => {
    const { exitCode, stderr } = await jev([...DRY_RUN, '--limit', '2']);
    expect(exitCode).toBe(0);
    expect(stderr).toContain('2 record(s) would be sent');
  });
});

describe('jev --dry-run', () => {
  test('previews the OpenRouter payload by default', async () => {
    const { stdout } = await jev(DRY_RUN);
    const payload = JSON.parse(stdout);
    expect(payload.model).toBe('typesafe/jev-1.16');
    expect(payload.questions.origin.instructions.question).toBe(
      'Who is responsible for this error?',
    );
  });

  test('follows JEV_PROVIDER, as the real call would', async () => {
    const { stdout } = await jev(DRY_RUN, { JEV_PROVIDER: 'typesafe' });
    expect(JSON.parse(stdout).model).toBe('jev-1.16.0');
  });

  test('ask honors --provider and --model', async () => {
    const { stdout } = await jev([
      'ask',
      '--state',
      'x',
      '--noul',
      'urgent=Is it urgent?',
      '--provider',
      'typesafe',
      '--model',
      'jev-9',
      '--dry-run',
    ]);
    expect(JSON.parse(stdout).model).toBe('jev-9');
  });

  test('builds per-record questions for the first record', async () => {
    const { exitCode, stdout } = await jev([
      'run',
      'tool-ranking',
      '--input',
      'samples/tool-queries.jsonl',
      '--dry-run',
    ]);
    expect(exitCode).toBe(0);
    const payload = JSON.parse(stdout);
    expect(payload.state).toEqual({ request: 'Will it snow in Denver this weekend?' });
    expect(Object.keys(payload.questions.tool.criteria)).toContain('weather_get_forecast');
  });

  test('--resume sends only the records the rows file lacks', async () => {
    const rows = await rowsFile('t1', 'ticket-routing');
    const { exitCode, stderr } = await jev([
      'run',
      'ticket-routing',
      '--input',
      'samples/tickets.jsonl',
      '--resume',
      rows,
      '--dry-run',
    ]);
    expect(exitCode).toBe(0);
    expect(stderr).toContain('resuming: 1 row(s) on disk, 4 record(s) to send');
  });

  test('--resume refuses the rows of another experiment', async () => {
    const rows = await rowsFile('t1', 'mcp-error-triage');
    const { exitCode, stderr } = await jev([
      'run',
      'ticket-routing',
      '--input',
      'samples/tickets.jsonl',
      '--resume',
      rows,
      '--dry-run',
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('not "ticket-routing"');
  });

  test.each([
    [['--noul', 'a=x?', '--noul', 'a=y?'], 'question id "a" is used twice'],
    [['--noul', 'x?', '--choice', 'q1=pick|a,b'], 'question id "q1" is used twice'],
    [['--choice', 'pick|a,a'], 'repeats an entry'],
  ])('ask rejects %p', async (flags, message) => {
    const { exitCode, stderr } = await jev(['ask', '--state', 'x', ...flags, '--dry-run']);
    expect(exitCode).toBe(1);
    expect(stderr).toContain(message);
  });

  test('ask reads an id only from one word before the first =', async () => {
    const { stdout } = await jev([
      'ask',
      '--state',
      'x',
      '--noul',
      'active = Is it on?',
      '--noul',
      'Does it say status=active?',
      '--dry-run',
    ]);
    expect(JSON.parse(stdout).questions).toEqual({
      active: { type: 'noul', instructions: 'Is it on?' },
      q2: { type: 'noul', instructions: 'Does it say status=active?' },
    });
  });
});

describe('jev analysis commands', () => {
  test('name a file that is not a rows file, and where it is wrong', async () => {
    const rows = await rowsFile('t1', 'ticket-routing');
    const { exitCode, stderr } = await jev(['compare', rows, 'samples/tickets.jsonl']);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('samples/tickets.jsonl is not a rows file: entry 1 is wrong at');
    expect(stderr).toContain('answers');
  });
});
