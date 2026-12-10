import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

vi.mock('../server/services/analyzer', () => ({
  analyzeCandidateProfiles: vi.fn(async () => {
    throw new Error('private upstream credential detail');
  }),
}));

describe('Request-bound profile task failure persistence', () => {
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

  it('marks a persisted task failed and does not expose internal exception details', async () => {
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

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toBe('Profile analysis failed. Please try again.');
    expect(JSON.stringify(body)).not.toContain('private upstream credential detail');

    const tasks = await db.getAllTasks(account.user.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('failed');
    expect(tasks[0].currentStage).toBe('Failed');
    expect(tasks[0].error).toBe('Profile analysis failed. Please retry.');

    await db.deleteUserAccount(account.user.id);
  });
});
