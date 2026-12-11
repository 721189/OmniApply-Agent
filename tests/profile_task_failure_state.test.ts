import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

vi.mock('../server/services/analyzer', () => ({
  analyzeCandidateProfiles: vi.fn(async () => {
    throw new Error('private upstream credential detail');
  }),
}));

describe('Durable background job fail-closed behavior', () => {
  let server: http.Server;
  let serverUrl: string;

  beforeAll(async () => {
    const app = await createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as { port: number };
        serverUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects long-running work when shared PostgreSQL is unavailable', async () => {
    const suffix = Date.now();
    const account = await db.createUser(
      'Task Failure User',
      `task-failure-${suffix}@example.org`,
      'StrongPass123!'
    );
    await db.verifyEmail(account.user.email, account.code);

    const response = await fetch(`${serverUrl}/api/analyze-profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${account.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        urls: { github: 'https://github.com/example-candidate' },
      }),
    });

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error).toContain('Durable background jobs require a shared PostgreSQL database');
    expect(JSON.stringify(body)).not.toContain('private upstream credential detail');

    const tasks = await db.getAllTasks(account.user.id);
    expect(tasks).toHaveLength(0);

    await db.deleteUserAccount(account.user.id);
  });
});
