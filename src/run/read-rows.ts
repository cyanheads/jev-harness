/**
 * src/run/read-rows.ts
 *
 * Read a run's rows file back, for the commands that work on rows already on
 * disk and for `--resume`. Every line is checked against the row shape, so a
 * truth file or an input file passed by mistake is named as such.
 */

import { z } from 'zod';
import { readJsonl } from '../input/index.ts';
import { answerSchema } from '../questions/index.ts';
import type { RunRow } from './runner.ts';

const rowSchema = z.object({
  id: z.string(),
  experiment: z.string(),
  model: z.string(),
  answers: z.record(z.string(), answerSchema),
  derived: z.record(z.string(), z.unknown()).optional(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
  costUsd: z.number(),
  latencyMs: z.number(),
  attempts: z.number(),
  input: z.unknown().optional(),
  state: z.unknown().optional(),
}) satisfies z.ZodType<RunRow>;

/** The rows of `path` in file order. Throws when any line is not a row a run wrote. */
export async function readRows(path: string): Promise<RunRow[]> {
  return (await readJsonl(path)).map((value, index) => {
    const parsed = rowSchema.safeParse(value);
    if (!parsed.success) {
      const where = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)').join(', ');
      throw new Error(`${path} is not a rows file: entry ${index + 1} is wrong at ${where}`);
    }
    return parsed.data;
  });
}
