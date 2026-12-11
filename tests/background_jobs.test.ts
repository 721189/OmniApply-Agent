import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { db } from '../server/db';
import { AgentTask } from '../src/types';

const postgresConfigured = Boolean(process.env.DATABASE_URL && /^(postgres|postgresql):\/\//.test(process.env.DATABASE_URL));
const pgPool = postgresConfigured ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;

describe('Durable background job queue', () => {
  let userId: string;

  beforeAll(async () => {
    await db.initialize();
    const account = await db.createUser(
      'Background Queue Test',
      `background-queue-${randomUUID()}@example.org`,
      'QueueTestPassword123!'
    );
    userId = account.user.id;
  });

  afterAll(async () => {
    if (userId) await db.deleteUserAccount(userId);
    await pgPool?.end();
  });

  const makeTask = (type: AgentTask['type'] = 'profile_analysis'): AgentTask => ({
    taskId: `task-queue-${randomUUID()}`,
    userId,
    type,
    status: 'queued',
    progress: 0,
    currentStage: 'Waiting for worker',
    workerId: 'pending',
    createdAt: new Date().toISOString(),
    logs: [],
  });

  it('enqueues task and payload atomically and deduplicates owner idempotency keys', async () => {
    const first = makeTask();
    const second = makeTask();
    const key = `idempotency-${randomUUID()}`;
    const firstId = await db.enqueueBackgroundTask(first, { urls: { github: 'https://github.com/example' } }, 3, key);
    const duplicateId = await db.enqueueBackgroundTask(second, { urls: { github: 'https://github.com/ignored' } }, 3, key);

    expect(firstId).toBe(first.taskId);
    expect(duplicateId).toBe(first.taskId);
    const persisted = await db.getTaskForUser(firstId, userId);
    expect(persisted?.status).toBe('queued');
    const claim = await db.claimBackgroundJob(`idempotency-worker-${randomUUID()}`, 30);
    expect(claim?.taskId).toBe(firstId);
    expect(await db.completeBackgroundJob(firstId, claim!.workerId, { deduplicated: true })).toBe(true);
  });

  it('allows exactly one concurrent worker to claim a queued task and completes it under its lease', async () => {
    const task = makeTask();
    await db.enqueueBackgroundTask(task, { input: 'safe-test-payload' });
    const claims = await Promise.all([
      db.claimBackgroundJob(`worker-a-${randomUUID()}`, 30),
      db.claimBackgroundJob(`worker-b-${randomUUID()}`, 30),
    ]);
    const winners = claims.filter((claim) => claim?.taskId === task.taskId);
    expect(winners).toHaveLength(1);
    const winner = winners[0]!;
    expect(winner.payload).toEqual({ input: 'safe-test-payload' });
    expect(winner.attemptCount).toBe(1);

    const updated = await db.heartbeatBackgroundJob(task.taskId, winner.workerId, {
      progress: 55,
      stage: 'Testing heartbeat',
    });
    expect(updated).toBe(true);

    const persisted = await db.getTaskForUser(task.taskId, userId);
    expect(persisted?.progress).toBe(55);
    expect(persisted?.currentStage).toBe('Testing heartbeat');
    expect(await db.completeBackgroundJob(task.taskId, winner.workerId, { accepted: true })).toBe(true);
    const completed = await db.getTaskForUser(task.taskId, userId);
    expect(completed?.status).toBe('completed');
    expect(completed?.result).toEqual({ accepted: true });
  });

  it('retries failed work and moves exhausted jobs to the dead-letter queue', async () => {
    const task = makeTask();
    await db.enqueueBackgroundTask(task, { input: 'retry-test' }, 2);
    const first = await db.claimBackgroundJob(`retry-worker-1-${randomUUID()}`, 30);
    expect(first?.taskId).toBe(task.taskId);
    expect(await db.failBackgroundJob(task.taskId, first!.workerId, 1)).toBe('retrying');
    expect(await db.claimBackgroundJob(`retry-too-early-${randomUUID()}`, 30)).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = await db.claimBackgroundJob(`retry-worker-2-${randomUUID()}`, 30);
    expect(second?.taskId).toBe(task.taskId);
    expect(second?.attemptCount).toBe(2);
    expect(await db.failBackgroundJob(task.taskId, second!.workerId, 1)).toBe('dead_letter');
    expect((await db.getTaskForUser(task.taskId, userId))?.status).toBe('failed');
    expect((await db.getTaskForUser(task.taskId, userId))?.retryable).toBe(true);

    expect(await db.replayDeadLetterBackgroundJob(task.taskId, userId)).toBe(true);
    expect((await db.getTaskForUser(task.taskId, userId))?.retryable).toBe(false);
    const replay = await db.claimBackgroundJob(`replay-worker-${randomUUID()}`, 30);
    expect(replay?.taskId).toBe(task.taskId);
    expect(replay?.attemptCount).toBe(1);
    expect(await db.completeBackgroundJob(task.taskId, replay!.workerId, { replayed: true })).toBe(true);
  });

  it('does not allow another account to replay a dead-lettered task', async () => {
    const task = makeTask();
    await db.enqueueBackgroundTask(task, { input: 'owner-only' }, 1);
    const claim = await db.claimBackgroundJob(`owner-worker-${randomUUID()}`, 30);
    expect(claim?.taskId).toBe(task.taskId);
    expect(await db.failBackgroundJob(task.taskId, claim!.workerId, 1)).toBe('dead_letter');
    expect(await db.replayDeadLetterBackgroundJob(task.taskId, 'some-other-account')).toBe(false);
    expect(await db.replayDeadLetterBackgroundJob(task.taskId, userId)).toBe(true);
    const replay = await db.claimBackgroundJob(`owner-replay-worker-${randomUUID()}`, 30);
    expect(replay?.taskId).toBe(task.taskId);
    expect(await db.completeBackgroundJob(task.taskId, replay!.workerId, { ownerReplay: true })).toBe(true);
  });

  it('registers worker heartbeats and reports active worker capacity', async () => {
    const workerId = 'telemetry-worker-' + randomUUID();
    await db.registerBackgroundWorker(workerId, 'test-host', 1234);
    await db.heartbeatBackgroundWorker(workerId, null);
    const stats = await db.getBackgroundJobStats();
    expect(stats.activeWorkers).toBeGreaterThanOrEqual(1);
    await db.unregisterBackgroundWorker(workerId);
  });

  it.skipIf(!postgresConfigured)('recovers a stale worker lease without losing the job', async () => {
    const task = makeTask();
    await db.enqueueBackgroundTask(task, { input: 'stale-lease-recovery' }, 2);
    const first = await db.claimBackgroundJob(`stale-worker-${randomUUID()}`, 30);
    expect(first?.taskId).toBe(task.taskId);
    await pgPool!.query(
      "UPDATE background_jobs SET locked_at = NOW() - INTERVAL '2 minutes', heartbeat_at = NOW() - INTERVAL '2 minutes' WHERE task_id = $1",
      [task.taskId]
    );
    const recovered = await db.claimBackgroundJob(`recovery-worker-${randomUUID()}`, 30);
    expect(recovered?.taskId).toBe(task.taskId);
    expect(recovered?.attemptCount).toBe(2);
    expect(recovered?.workerId).toBeDefined();
    expect(await db.failBackgroundJob(task.taskId, recovered!.workerId, 1)).toBe('dead_letter');
  });
});
