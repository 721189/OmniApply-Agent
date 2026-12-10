import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

describe('Candidate evidence requirements', () => {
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

  it('rejects missing or empty profile evidence instead of analyzing example profiles', async () => {
    const suffix = Date.now();
    const account = await db.createUser(
      'Evidence Test User',
      `evidence-required-${suffix}@example.org`,
      'StrongPass123!'
    );
    await db.verifyEmail(account.user.email, account.code);

    for (const body of [{}, { urls: {} }]) {
      const response = await fetch(`${serverUrl}/api/analyze-profiles`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${account.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.code).toBe('CANDIDATE_EVIDENCE_REQUIRED');
      expect(data.error).toContain('profile URL or resume/background text');
    }

    expect(await db.getAllTasks(account.user.id)).toEqual([]);
    await db.deleteUserAccount(account.user.id);
  });
});
