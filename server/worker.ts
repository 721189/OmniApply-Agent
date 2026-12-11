import { randomUUID } from 'node:crypto';
import { readWorkerRunnerConfig } from './worker-runner-config';
import os from 'node:os';
import { db } from './db';
import { analyzeCandidateProfiles } from './services/analyzer';
import { generateApplicationPackage } from './services/appGenerator';
import { AgentTask, JobApplication, PlatformType, ProfileUrls } from '../src/types';

const POLL_INTERVAL_MS = Math.max(250, Number(process.env.JOB_POLL_INTERVAL_MS || 1000));
const LEASE_SECONDS = Math.max(30, Math.min(900, Number(process.env.JOB_LEASE_SECONDS || 90)));
const HEARTBEAT_INTERVAL_MS = Math.max(5000, Math.floor((LEASE_SECONDS * 1000) / 3));
const MAX_IDLE_LOG_INTERVAL_MS = 60_000;

let stopping = false;
let lastIdleLogAt = 0;
let currentTaskId: string | null = null;

const workerId = `${os.hostname()}-${process.pid}-${randomUUID()}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function executeJob(job: {
  taskId: string;
  userId: string;
  jobType: AgentTask['type'];
  payload: Record<string, any>;
  attemptCount: number;
}): Promise<unknown> {
  if (job.jobType === 'profile_analysis') {
    const urls = (job.payload.urls || {}) as ProfileUrls;
    const userName = typeof job.payload.userName === 'string' ? job.payload.userName : 'Candidate';
    const analysis = await analyzeCandidateProfiles(urls, userName, async (progress, stage, log) => {
      const owned = await db.heartbeatBackgroundJob(job.taskId, workerId, { progress, stage, log });
      if (!owned) throw new Error('Worker lease lost while updating task progress.');
    });
    analysis.userId = job.userId;
    if (!await db.heartbeatBackgroundJob(job.taskId, workerId)) throw new Error('Worker lease lost before profile persistence.');
    await db.saveAnalysis(analysis);
    if (!await db.heartbeatBackgroundJob(job.taskId, workerId)) throw new Error('Worker lease lost before activity persistence.');
    await db.logActivity(job.userId, 'Generated Candidate Analysis', 'profile', `Analyzed profiles for ${analysis.fullName}`);
    return { analysis };
  }

  if (job.jobType === 'application_generation') {
    const jobId = `job-${job.taskId}`;
    const existingJob = await db.getJobForUser(jobId, job.userId);
    if (existingJob) {
      return { jobApplication: existingJob, applicationPackage: existingJob.applicationPackage };
    }
    const candidate = await db.getAnalysis(job.userId);
    if (!candidate) throw new Error('Candidate analysis is unavailable for this account.');
    const jobTitle = String(job.payload.jobTitle || '');
    const companyName = String(job.payload.companyName || '');
    const targetPlatform = String(job.payload.targetPlatform || 'wellfound') as PlatformType;
    const jobDescription = String(job.payload.jobDescription || '');
    const salaryExpectation = typeof job.payload.salaryExpectation === 'string' ? job.payload.salaryExpectation : undefined;
    const noticePeriod = typeof job.payload.noticePeriod === 'string' ? job.payload.noticePeriod : undefined;

    const applicationPackage = await generateApplicationPackage(
      candidate, jobTitle, companyName, targetPlatform, jobDescription, salaryExpectation, noticePeriod,
      async (progress, stage, log) => {
        const owned = await db.heartbeatBackgroundJob(job.taskId, workerId, { progress, stage, log });
        if (!owned) throw new Error('Worker lease lost while updating task progress.');
      }
    );

    // Deterministic application ID makes a retry safe if the process crashes
    // after persisting the application but before acknowledging the queue item.
    let jobApplication: JobApplication | undefined;
    if (job.payload.saveImmediately !== false) {
      if (!await db.heartbeatBackgroundJob(job.taskId, workerId)) throw new Error('Worker lease lost before application persistence.');
      jobApplication = {
        id: jobId,
        userId: job.userId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        jobTitle,
        companyName,
        targetPlatform,
        jobDescription,
        salaryExpectation,
        noticePeriod,
        status: 'prepared',
        applicationPackage,
      } satisfies JobApplication;
      await db.saveJob(jobApplication);
    }
    return { jobApplication: jobApplication || null, applicationPackage };
  }

  throw new Error('Unsupported background job type.');
}

async function processOne(): Promise<boolean> {
  const job = await db.claimBackgroundJob(workerId, LEASE_SECONDS);
  if (!job) return false;
  currentTaskId = job.taskId;
  await db.heartbeatBackgroundWorker(workerId, currentTaskId).catch(() => {
    console.warn('[Worker] Worker registry heartbeat unavailable.');
  });

  let heartbeatBusy = false;
  let leaseLost = false;
  const heartbeat = setInterval(() => {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    db.heartbeatBackgroundJob(job.taskId, workerId)
      .then((owned) => { if (!owned) leaseLost = true; })
      .catch(() => console.error('[Worker] Heartbeat failed; task recovery will use the lease timeout.'))
      .finally(() => { heartbeatBusy = false; });
  }, HEARTBEAT_INTERVAL_MS);

  try {
    const result = await executeJob(job);
    if (leaseLost) throw new Error('Worker lease lost during execution.');
    const completed = await db.completeBackgroundJob(job.taskId, workerId, result);
    if (!completed) console.warn(`[Worker] Lease lost before completion for task ${job.taskId}.`);
  } catch (error: any) {
    const retryDelay = Math.min(300, 5 * (2 ** Math.max(0, job.attemptCount - 1)));
    try {
      const outcome = await db.failBackgroundJob(job.taskId, workerId, retryDelay);
      console.warn(`[Worker] Task ${job.taskId} ended with ${outcome}; attempt ${job.attemptCount}/${job.maxAttempts || 'configured'}.`);
    } catch (persistError: any) {
      console.error('[Worker] Could not persist task failure state:', persistError?.message || 'unknown error');
    }
    // Never log provider response bodies, prompt contents, or task payloads.
    console.error('[Worker] Execution failed; internal provider and payload details are redacted.');
  } finally {
    clearInterval(heartbeat);
    currentTaskId = null;
    await db.heartbeatBackgroundWorker(workerId, null).catch(() => {
      console.warn('[Worker] Could not clear worker activity marker.');
    });
  }
  return true;
}

async function main() {
  const runnerConfig = readWorkerRunnerConfig();
  await db.initialize();
  if (!db.getDatabaseStatus().durable) {
    throw new Error('The dedicated worker requires shared PostgreSQL; separate SQLite processes are not supported.');
  }
  await db.registerBackgroundWorker(workerId, os.hostname(), process.pid);
  const registryHeartbeat = setInterval(() => {
    db.heartbeatBackgroundWorker(workerId, currentTaskId).catch(() => {
      console.warn('[Worker] Worker registry heartbeat unavailable.');
    });
  }, 15_000);
  console.log(`[Worker] Durable job worker ${workerId} started (lease=${LEASE_SECONDS}s, maxJobs=${runnerConfig.maxJobs || 'unlimited'}, exitWhenIdle=${runnerConfig.exitWhenIdle}).`);
  let processedJobs = 0;
  try {
    while (!stopping && (runnerConfig.maxJobs === 0 || processedJobs < runnerConfig.maxJobs)) {
      try {
        const processed = await processOne();
        if (processed) {
          processedJobs += 1;
          continue;
        }
        if (!processed) {
          if (runnerConfig.exitWhenIdle) {
            console.log('[Worker] Queue is empty; bounded runner is exiting.');
            break;
          }
          const now = Date.now();
          if (now - lastIdleLogAt > MAX_IDLE_LOG_INTERVAL_MS) {
            console.log('[Worker] Waiting for queued jobs.');
            lastIdleLogAt = now;
          }
          await sleep(POLL_INTERVAL_MS);
        }
      } catch (error: any) {
        if (runnerConfig.exitWhenIdle) {
          console.error('[Worker] Bounded runner could not poll the queue; exiting so the runner reports failure.');
          throw error;
        }
        console.error('[Worker] Queue polling failed; retrying after a short delay.');
        await sleep(Math.min(5000, POLL_INTERVAL_MS * 5));
      }
    }
  } finally {
    clearInterval(registryHeartbeat);
    await db.unregisterBackgroundWorker(workerId).catch(() => {
      console.error('[Worker] Could not remove worker registry record; it will become stale.');
    });
  }
  console.log(`[Worker] Shutdown complete; processed ${processedJobs} job(s), and no new jobs will be claimed.`);
}

process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

main().catch((error) => {
  console.error('[Worker] Fatal startup failure:', error?.message || 'unknown error');
  process.exitCode = 1;
});
