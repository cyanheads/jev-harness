/**
 * src/run/index.ts — public surface of the run module.
 */
export { readRows } from './read-rows.ts';
export { renderReport } from './report.ts';
export {
  type RunFailure,
  type RunOptions,
  type RunOutcome,
  type RunRow,
  runExperiment,
} from './runner.ts';
