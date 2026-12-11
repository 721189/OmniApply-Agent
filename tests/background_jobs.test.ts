import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { db } from '../server/db';
import { AgentTask } from '../src/types';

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

    const updated = await db.heartbeatBackgroundJob(task.taskId, winner === claims[0] ? claims[0]!.taskId === task.taskId ? (await db.getTaskForUser(task.taskId, userId))!.workerId : '' : (await db.getTaskForUser(task.taskId, userId))!.workerId, {
      progress: 55,
      stage: 'Testing heartbeat',
    });
    expect(updated).toBe(true);

    const persisted = await db.getTaskForUser(task.taskId, userId);
    expect(persisted?.progress).toBe(55);
    expect(persisted?.currentStage).toBe('Testing heartbeat');
    const workerId = persisted!.workerId;
    expect(await db.completeBackgroundJob(task.taskId, workerId, { accepted: true })).toBe(true);
    const completed = await db.getTaskForUser(task.taskId, userId);
    expect(completed?.status).toBe('completed');
    expect(completed?.result).toEqual({ accepted: true });
  });

  it('retries failed work and moves exhausted jobs to the dead-letter queue', async () => {
    const task = makeTask();
    await db.enqueueBackgroundTask(task, { input: 'retry-test' }, 2);
    const first = await db.claimBackgroundJob(`retry-worker-1-${randomUUID()}`, 30);
    expect(first?.taskId).toBe(task.taskId);
    expect(await db.failBackgroundJob(task.taskId, (await db.getTaskForUser(task.taskId, userId))!.workerId, 1)).toBe('retrying');
    expect(await db.claimBackgroundJob(`retry-too-early-${randomUUID()}`, 30)).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = await db.claimBackgroundJob(`retry-worker-2-${randomUUID()}`, 30);
    expect(second?.taskId).toBe(task.taskId);
    expect(second?.attemptCount).toBe(2);
    const workerId = (await db.getTaskForUser(task.taskId, userId))!.workerId;
    expect(await db.failBackgroundJob(task.taskId, workerId, 1)).toBe('dead_letter');
    expect((await db.getTaskForUser(task.taskId, userId))?.status).toBe('failed');

    expect(await db.replayDeadLetterBackgroundJob(task.taskId, userId)).toBe(true);
    const replay = await db.claimBackgroundJob(`replay-worker-${randomUUID()}`, 30);
    expect(replay?.taskId).toBe(task.taskId);
    expect(replay?.attemptCount).toBe(1);
    const replayWorkerId = (await db.getTaskForUser(task.taskId, userId))!.workerId;
    expect(await db.completeBackgroundJob(task.taskId, replayWorkerId, { replayed: true })).toBe(true);
  });

  it('does not allow another account to replay a dead-lettered task', async () => {
    const task = makeTask();
    await db.enqueueBackgroundTask(task, { input: 'owner-only' }, 1);
    const claim = await db.claimBackgroundJob(`owner-worker-${randomUUID()}`, 30);
    expect(claim?.taskId).toBe(task.taskId);
    const workerId = (await db.getTaskForUser(task.taskId, userId))!.workerId;
    expect(await db.failBackgroundJob(task.taskId, workerId, 1)).toBe('dead_letter');
    expect(await db.replayDeadLetterBackgroundJob(task.taskId, 'some-other-account')).toBe(false);
    expect(await db.replayDeadLetterBackgroundJob(task.taskId, userId)).toBe(true);
  });
});
