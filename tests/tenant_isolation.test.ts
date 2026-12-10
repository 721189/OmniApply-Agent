import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

describe('Tenant isolation for tasks and referenced job context', () => {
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

  it('requires authentication and returns only the current user tasks', async () => {
    const suffix = Date.now();
    const accountA = await db.createUser('Tenant A', `tenant-a-${suffix}@example.org`, 'StrongPass123!');
    const accountB = await db.createUser('Tenant B', `tenant-b-${suffix}@example.org`, 'StrongPass123!');

    await db.saveTask({
      taskId: `task-a-${suffix}`,
      userId: accountA.user.id,
      type: 'profile_analysis',
      status: 'completed',
      progress: 100,
      currentStage: 'Complete',
      workerId: 'worker-a',
      createdAt: new Date().toISOString(),
      logs: [],
      result: { privateNote: 'tenant-a-secret' },
    });
    await db.saveTask({
      taskId: `task-b-${suffix}`,
      userId: accountB.user.id,
      type: 'profile_analysis',
      status: 'completed',
      progress: 100,
      currentStage: 'Complete',
      workerId: 'worker-b',
      createdAt: new Date().toISOString(),
      logs: [],
      result: { privateNote: 'tenant-b-secret' },
    });

    const unauthenticated = await fetch(`${serverUrl}/api/tasks`);
    expect(unauthenticated.status).toBe(401);

    const responseA = await fetch(`${serverUrl}/api/tasks`, {
      headers: { Authorization: `Bearer ${accountA.token}` },
    });
    expect(responseA.status).toBe(200);
    const dataA = await responseA.json();
    expect(dataA.tasks.map((task: any) => task.taskId)).toContain(`task-a-${suffix}`);
    expect(dataA.tasks.map((task: any) => task.taskId)).not.toContain(`task-b-${suffix}`);
    expect(JSON.stringify(dataA)).not.toContain('tenant-b-secret');

    const crossTenantTask = await fetch(`${serverUrl}/api/tasks/task-b-${suffix}`, {
      headers: { Authorization: `Bearer ${accountA.token}` },
    });
    expect(crossTenantTask.status).toBe(404);
  });

  it('does not allow a user to reference another account job in AI chat context', async () => {
    const suffix = Date.now();
    const accountA = await db.createUser('Chat Tenant A', `chat-a-${suffix}@example.org`, 'StrongPass123!');
    const accountB = await db.createUser('Chat Tenant B', `chat-b-${suffix}@example.org`, 'StrongPass123!');
    const jobId = `private-job-${suffix}`;

    await db.saveJob({
      id: jobId,
      userId: accountB.user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: 'Confidential Role',
      companyName: 'Private Company',
      targetPlatform: 'wellfound',
      jobDescription: 'Confidential job description that must not enter another tenant prompt.',
      status: 'prepared',
      applicationPackage: {} as any,
    } as any);

    const response = await fetch(`${serverUrl}/api/chat/message`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accountA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: 'Summarise this job',
        referencedJobId: jobId,
      }),
    });

    expect(response.status).toBe(404);
    expect(await db.getChatHistory(accountA.user.id)).toEqual([]);
  });
});
