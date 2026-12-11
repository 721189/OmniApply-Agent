import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app';
import { db } from '../server/db';

const postgresConfigured = Boolean(process.env.DATABASE_URL && /^(postgres|postgresql):\/\//.test(process.env.DATABASE_URL));

describe.skipIf(!postgresConfigured)('Durable background job API', () => {
  let server: http.Server;
  let baseUrl: string;
  let owner: Awaited<ReturnType<typeof db.createUser>> | undefined;
  let other: Awaited<ReturnType<typeof db.createUser>> | undefined;

  beforeAll(async () => {
    await db.initialize();
    owner = await db.createUser('Queue API Owner', `queue-api-owner-${randomUUID()}@example.org`, 'OwnerPassword123!');
    other = await db.createUser('Queue API Other', `queue-api-other-${randomUUID()}@example.org`, 'OtherPassword123!');
    await db.verifyEmail(owner.user.email, owner.code);
    await db.verifyEmail(other.user.email, other.code);
    const app = await createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    }));
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (owner?.user?.id) await db.deleteUserAccount(owner.user.id);
    if (other?.user?.id) await db.deleteUserAccount(other.user.id);
  });

  it('accepts work with 202, deduplicates owner keys, and scopes task reads/replay', async () => {
    const key = `profile-analysis-${randomUUID()}`;
    const request = () => fetch(`${baseUrl}/api/analyze-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner!.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ urls: { github: 'https://github.com/queue-api-test' }, userName: 'Queue API Owner' }),
    });
    const first = await request();
    expect(first.status).toBe(202);
    const firstBody = await first.json() as { taskId: string; status: string };
    expect(firstBody.status).toBe('queued');

    const duplicate = await request();
    expect(duplicate.status).toBe(202);
    const duplicateBody = await duplicate.json() as { taskId: string };
    expect(duplicateBody.taskId).toBe(firstBody.taskId);

    const ownTask = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(firstBody.taskId)}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(ownTask.status).toBe(200);
    expect((await ownTask.json()).task.status).toBe('queued');

    const foreignTask = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(firstBody.taskId)}`, {
      headers: { Authorization: `Bearer ${other!.token}` },
    });
    expect(foreignTask.status).toBe(404);

    const invalidReplay = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(firstBody.taskId)}/retry`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${other.token}` },
    });
    expect(invalidReplay.status).toBe(409);
  });
});
