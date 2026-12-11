import { describe, expect, it } from 'vitest';
import { readWorkerRunnerConfig } from '../server/worker-runner-config';

describe('worker bounded-run configuration', () => {
  it('preserves continuous-worker defaults', () => {
    expect(readWorkerRunnerConfig({})).toEqual({ maxJobs: 0, exitWhenIdle: false });
  });

  it('supports a bounded batch that exits when the queue is empty', () => {
    expect(readWorkerRunnerConfig({
      WORKER_MAX_JOBS: '10',
      WORKER_EXIT_WHEN_IDLE: 'true',
    })).toEqual({ maxJobs: 10, exitWhenIdle: true });
  });

  it('rejects unsafe job limits instead of silently changing them', () => {
    expect(() => readWorkerRunnerConfig({ WORKER_MAX_JOBS: '-1' })).toThrow('WORKER_MAX_JOBS');
    expect(() => readWorkerRunnerConfig({ WORKER_MAX_JOBS: '101' })).toThrow('WORKER_MAX_JOBS');
    expect(() => readWorkerRunnerConfig({ WORKER_MAX_JOBS: '1.5' })).toThrow('WORKER_MAX_JOBS');
  });

  it('rejects ambiguous boolean values', () => {
    expect(() => readWorkerRunnerConfig({ WORKER_EXIT_WHEN_IDLE: 'yes' })).toThrow('WORKER_EXIT_WHEN_IDLE');
  });
});
