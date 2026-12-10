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
    await db.verifyEmail(accountA.user.email, accountA.code);
    await db.verifyEmail(accountB.user.email, accountB.code);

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

    await db.deleteUserAccount(accountA.user.id);
    expect(await db.getAllTasks(accountA.user.id)).toEqual([]);
  });

  it('does not allow a user to reference another account job in AI chat context', async () => {
    const suffix = Date.now();
    const accountA = await db.createUser('Chat Tenant A', `chat-a-${suffix}@example.org`, 'StrongPass123!');
    const accountB = await db.createUser('Chat Tenant B', `chat-b-${suffix}@example.org`, 'StrongPass123!');
    await db.verifyEmail(accountA.user.email, accountA.code);
    await db.verifyEmail(accountB.user.email, accountB.code);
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
  it('keeps job IDs and ownership immutable even when clients submit mass-assignment fields', async () => {
    const suffix = Date.now();
    const owner = await db.createUser('Job Owner', `job-owner-${suffix}@example.org`, 'StrongPass123!');
    const other = await db.createUser('Other User', `job-other-${suffix}@example.org`, 'StrongPass123!');
    await db.verifyEmail(owner.user.email, owner.code);
    await db.verifyEmail(other.user.email, other.code);
    const jobId = `owned-job-${suffix}`;

    await db.saveJob({
      id: jobId,
      userId: owner.user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: 'Original Role',
      companyName: 'Original Company',
      targetPlatform: 'wellfound',
      jobDescription: '',
      status: 'prepared',
      applicationPackage: {} as any,
    } as any);

    const attackerUpdate = await fetch(`${serverUrl}/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: 'attacker-chosen-id',
        userId: other.user.id,
        createdAt: '2000-01-01T00:00:00.000Z',
        jobTitle: 'Updated Role',
      }),
    });
    expect(attackerUpdate.status).toBe(200);
    const stored = await db.getJobForUser(jobId, owner.user.id);
    expect(stored?.id).toBe(jobId);
    expect(stored?.userId).toBe(owner.user.id);
    expect(stored?.createdAt).not.toBe('2000-01-01T00:00:00.000Z');
    expect(stored?.jobTitle).toBe('Updated Role');
    expect(await db.getJobForUser('attacker-chosen-id', owner.user.id)).toBeUndefined();

    const crossTenantUpdate = await fetch(`${serverUrl}/api/jobs/${jobId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${other.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jobTitle: 'Stolen Role' }),
    });
    expect(crossTenantUpdate.status).toBe(404);
    expect((await db.getJobForUser(jobId, owner.user.id))?.userId).toBe(owner.user.id);
  });

  it('does not expose operational metrics or migration details without admin secrets', async () => {
    const metrics = await fetch(`${serverUrl}/api/metrics`);
    const migrations = await fetch(`${serverUrl}/api/system/migrations`);
    expect(metrics.status).toBe(404);
    expect(migrations.status).toBe(404);
  });

  it('issues separate HttpOnly guest conversation identifiers', async () => {
    const first = await fetch(`${serverUrl}/api/chat/history`);
    const second = await fetch(`${serverUrl}/api/chat/history`);
    const firstCookie = first.headers.get('set-cookie') || '';
    const secondCookie = second.headers.get('set-cookie') || '';
    expect(firstCookie).toContain('omniapply_guest_id=guest_');
    expect(firstCookie).toContain('HttpOnly');
    expect(firstCookie).toContain('SameSite=Lax');
    expect(firstCookie).toMatch(/omniapply_guest_id=guest_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
    expect(secondCookie).toContain('omniapply_guest_id=guest_');
    expect(firstCookie.split(';')[0]).not.toBe(secondCookie.split(';')[0]);

    const predictableCookie = await fetch(`${serverUrl}/api/chat/history`, {
      headers: { Cookie: 'omniapply_guest_id=guest_predictable' },
    });
    const replacedCookie = predictableCookie.headers.get('set-cookie') || '';
    expect(replacedCookie).toMatch(/omniapply_guest_id=guest_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
    expect(replacedCookie).not.toContain('guest_predictable');
    const billingSubscription = await fetch(`${serverUrl}/api/billing/subscription`);
    expect(billingSubscription.status).toBe(200);
    expect(await billingSubscription.json()).not.toHaveProperty('guestId');
  });

  it('does not grant authenticated access or login sessions before email verification', async () => {
    const email = `unverified-${Date.now()}@example.org`;
    const created = await db.createUser('Unverified User', email, 'StrongPass123!');

    const login = await db.verifyUserCredentials(email, 'StrongPass123!');
    expect(login.success).toBe(false);
    expect(login.error).toContain('verify your email');

    const beforeVerification = await fetch(`${serverUrl}/api/tasks`, {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(beforeVerification.status).toBe(401);

    expect((await db.verifyEmail(email, created.code)).success).toBe(true);
    const afterVerification = await fetch(`${serverUrl}/api/tasks`, {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(afterVerification.status).toBe(200);
  });

  it('imports backup jobs under new IDs without overwriting another tenant records', async () => {
    const suffix = Date.now();
    const source = await db.createUser('Backup Source', `backup-source-${suffix}@example.org`, 'StrongPass123!');
    const destination = await db.createUser('Backup Destination', `backup-dest-${suffix}@example.org`, 'StrongPass123!');
    const sourceJobId = `source-job-${suffix}`;
    await db.saveJob({
      id: sourceJobId,
      userId: source.user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: 'Source Private Role',
      companyName: 'Source Private Company',
      targetPlatform: 'wellfound',
      jobDescription: 'Source private description',
      status: 'prepared',
      applicationPackage: {} as any,
    } as any);

    const imported = await db.importUserData(destination.user.id, {
      jobApplicationRecords: [{
        id: sourceJobId,
        userId: source.user.id,
        jobTitle: 'Imported Copy',
        companyName: 'Destination Company',
        targetPlatform: 'wellfound',
        jobDescription: 'Imported description',
        status: 'prepared',
        applicationPackage: {},
      }],
    });
    expect(imported).toBe(true);

    const original = await db.getJobForUser(sourceJobId, source.user.id);
    expect(original?.userId).toBe(source.user.id);
    expect(original?.companyName).toBe('Source Private Company');

    const destinationJobs = await db.getAllJobs(destination.user.id);
    expect(destinationJobs).toHaveLength(1);
    expect(destinationJobs[0].id).not.toBe(sourceJobId);
    expect(destinationJobs[0].companyName).toBe('Destination Company');
  });

});
