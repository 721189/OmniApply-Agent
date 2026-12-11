export interface WorkerRunnerConfig {
  /** Zero means unlimited; use a positive value for short-lived runners. */
  maxJobs: number;
  /** Exit after the first empty queue poll instead of waiting for more work. */
  exitWhenIdle: boolean;
}

function positiveInteger(value: string | undefined, fallback: number, name: string, max: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`${name} must be an integer between 0 and ${max}.`);
  }
  return parsed;
}

function booleanValue(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be either "true" or "false".`);
}

export function readWorkerRunnerConfig(env: NodeJS.ProcessEnv = process.env): WorkerRunnerConfig {
  return {
    maxJobs: positiveInteger(env.WORKER_MAX_JOBS, 0, 'WORKER_MAX_JOBS', 100),
    exitWhenIdle: booleanValue(env.WORKER_EXIT_WHEN_IDLE, false, 'WORKER_EXIT_WHEN_IDLE'),
  };
}
