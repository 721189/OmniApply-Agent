import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

describe('Cross-account API authorization matrix', () => {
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

  it('isolates profile, saved URLs, jobs, tasks, activity, exports and job actions', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const owner = await db.createUser('Resource Owner', `resource-owner-${suffix}@example.org`, 'StrongPass123!');
    const other = await db.createUser('Other Account', `resource-other-${suffix}@example.org`, 'StrongPass123!');
    await db.verifyEmail(owner.user.email, owner.code);
    await db.verifyEmail(other.user.email, other.code);

    const ownerId = owner.user.id;
    const otherHeaders = { Authorization: `Bearer ${other.token}` };
    const otherId = other.user.id;

    await db.saveAnalysis({
      userId: ownerId,
      fullName: 'Private Candidate',
      tagline: 'Private profile evidence',
      keyStrengths: ['private-skill'],
    } as any);
    await db.saveUserUrls(ownerId, { github: 'https://github.com/private-owner' } as any);
    await db.logActivity(ownerId, 'Private owner event', 'profile', 'owner-only activity');
    const jobId = `owner-job-${suffix}`;
    await db.saveJob({
      id: jobId,
      userId: ownerId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: 'Private Role',
      companyName: 'Private Employer',
      targetPlatform: 'wellfound',
      jobDescription: 'Owner-only description',
      status: 'prepared',
      applicationPackage: { coverLetter: 'Owner-only application content' },
    } as any);
    const taskId = `owner-task-${suffix}`;
    await db.saveTask({
      taskId,
      userId: ownerId,
      type: 'profile_analysis',
      status: 'completed',
      progress: 100,
      currentStage: 'Complete',
      workerId: 'test-worker',
      createdAt: new Date().toISOString(),
      logs: [],
      result: { secret: 'owner-task-secret' },
    } as any);

    const [analysis, jobs, urls, task, logs] = await Promise.all([
      fetch(`${serverUrl}/api/candidate-analysis`, { headers: otherHeaders }),
      fetch(`${serverUrl}/api/jobs`, { headers: otherHeaders }),
      fetch(`${serverUrl}/api/profile-urls`, { headers: otherHeaders }),
      fetch(`${serverUrl}/api/tasks/${taskId}`, { headers: otherHeaders }),
      fetch(`${serverUrl}/api/activity/logs`, { headers: otherHeaders }),
    ]);

    expect(analysis.status).toBe(200);
    expect(await analysis.json()).toEqual({ analysis: null });
    expect(jobs.status).toBe(200);
    expect((await jobs.json()).jobs).toEqual([]);
    expect(urls.status).toBe(200);
    expect((await urls.json()).urls).toEqual({ linkedin: '', github: '', leetcode: '', substack: '', twitter: '', portfolio: '', resumeText: '' });
    expect(task.status).toBe(404);
    expect(JSON.stringify(await logs.json())).not.toContain('owner-only activity');

    const jobPaths = [
      { method: 'GET', path: `/api/jobs/${jobId}/ics` },
      { method: 'PATCH', path: `/api/jobs/${jobId}`, body: { jobTitle: 'Attacker edit' } },
      { method: 'PATCH', path: `/api/jobs/${jobId}/status`, body: { status: 'applied' } },
      { method: 'PATCH', path: `/api/jobs/${jobId}/offer`, body: { offerDetails: { amount: 1 } } },
      { method: 'DELETE', path: `/api/jobs/${jobId}` },
    ];

    for (const item of jobPaths) {
      const response = await fetch(`${serverUrl}${item.path}`, {
        method: item.method,
        headers: { ...otherHeaders, ...(item.body ? { 'Content-Type': 'application/json' } : {}) },
        ...(item.body ? { body: JSON.stringify(item.body) } : {}),
      });
      expect(response.status, `${item.method} ${item.path}`).toBe(404);
    }

    const crossAccountChat = await fetch(`${serverUrl}/api/chat/message`, {
      method: 'POST',
      headers: { ...otherHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Tell me about this role', referencedJobId: jobId }),
    });
    expect(crossAccountChat.status).toBe(404);
    expect(await db.getChatHistory(otherId)).toEqual([]);

    const ownerJob = await db.getJobForUser(jobId, ownerId);
    expect(ownerJob?.jobTitle).toBe('Private Role');
    expect(ownerJob?.userId).toBe(ownerId);
    expect(await db.getTaskForUser(taskId, ownerId)).toBeDefined();
    await expect(db.saveTask({
      taskId,
      userId: other.user.id,
      type: 'profile_analysis',
      status: 'failed',
      progress: 0,
      currentStage: 'Attacker overwrite',
      workerId: 'attacker',
      createdAt: new Date().toISOString(),
      logs: [],
    } as any)).rejects.toThrow('Task ID is already owned by another account.');
    expect((await db.getTaskForUser(taskId, ownerId))?.currentStage).toBe('Complete');
    expect(await db.getAppliedMigrations()).toEqual(
      expect.arrayContaining([expect.objectContaining({ version: 7, name: '007_task_owner_isolation' })])
    );
  });

  it('does not allow profile update mass assignment to change account identity or privileges', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const account = await db.createUser('Profile Owner', `profile-owner-${suffix}@example.org`, 'StrongPass123!');
    await db.verifyEmail(account.user.email, account.code);

    const response = await fetch(`${serverUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${account.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Updated Display Name',
        id: 'attacker-id',
        email: 'attacker@example.org',
        isVerified: false,
        tier: 'executive',
        subscriptionStatus: 'active',
        passwordHash: 'attacker-controlled',
        tokenVersion: 999,
      }),
    });

    expect(response.status).toBe(200);
    const stored = await db.getUserById(account.user.id);
    expect(stored?.name).toBe('Updated Display Name');
    expect(stored?.id).toBe(account.user.id);
    expect(stored?.email).toBe(account.user.email);
    expect(stored?.isVerified).toBe(true);
    expect(stored?.tier).not.toBe('executive');
    expect(stored?.passwordHash).not.toBe('attacker-controlled');
    expect(stored?.tokenVersion).not.toBe(999);
  });

  it('serializes competing task-ID claims so exactly one account can own the task', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const first = await db.createUser('Task Race A', `task-race-a-${suffix}@example.org`, 'StrongPass123!');
    const second = await db.createUser('Task Race B', `task-race-b-${suffix}@example.org`, 'StrongPass123!');
    await db.verifyEmail(first.user.email, first.code);
    await db.verifyEmail(second.user.email, second.code);
    const taskId = `shared-task-${suffix}`;
    const makeTask = (userId: string) => ({
      taskId,
      userId,
      type: 'profile_analysis',
      status: 'queued',
      progress: 0,
      currentStage: 'Queued',
      workerId: 'race-test',
      createdAt: new Date().toISOString(),
      logs: [],
    } as any);

    const outcomes = await Promise.allSettled([
      db.saveTask(makeTask(first.user.id)),
      db.saveTask(makeTask(second.user.id)),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    const firstOwns = Boolean(await db.getTaskForUser(taskId, first.user.id));
    const secondOwns = Boolean(await db.getTaskForUser(taskId, second.user.id));
    expect(Number(firstOwns) + Number(secondOwns)).toBe(1);
  });

  it('revokes a logged-out session and atomically purges account-owned records', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const account = await db.createUser('Deletion Owner', `deletion-owner-${suffix}@example.org`, 'StrongPass123!');
    await db.verifyEmail(account.user.email, account.code);
    const userId = account.user.id;
    const jobId = `deletion-job-${suffix}`;
    const taskId = `deletion-task-${suffix}`;

    await db.saveJob({
      id: jobId,
      userId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: 'Deletion Test Role',
      companyName: 'Deletion Test Co',
      targetPlatform: 'wellfound',
      jobDescription: 'Private record',
      status: 'prepared',
      applicationPackage: {} as any,
    } as any);
    await db.saveTask({
      taskId,
      userId,
      type: 'profile_analysis',
      status: 'completed',
      progress: 100,
      currentStage: 'Complete',
      workerId: 'deletion-test',
      createdAt: new Date().toISOString(),
      logs: [],
    } as any);
    await db.addChatMessage(userId, 'user', 'private account chat');
    await db.logActivity(userId, 'test', 'security', 'private account activity');

    const logout = await fetch(`${serverUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${account.token}` },
    });
    expect(logout.status).toBe(200);
    expect(await db.getUserIdFromToken(account.token)).toBeUndefined();

    const deleted = await db.deleteUserAccount(userId);
    expect(deleted).toBe(true);
    expect(await db.getUserById(userId)).toBeUndefined();
    expect(await db.getJobForUser(jobId, userId)).toBeUndefined();
    expect(await db.getAllTasks(userId)).toEqual([]);
    expect(await db.getChatHistory(userId)).toEqual([]);
    expect(await db.getActivityLogs(userId)).toEqual([]);
  });

});
