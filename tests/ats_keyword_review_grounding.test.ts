import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { createApp } from '../server/app';

vi.mock('../server/services/gemini', () => ({
  generateContentWithFallback: vi.fn(async () => ({
    text: JSON.stringify({
      score: 99,
      grade: 'A+',
      matchedKeywords: ['TypeScript', 'Kafka'],
      missingKeywords: ['AWS', 'GraphQL'],
      strengths: ['Proven leadership'],
      criticalGaps: [],
      formattingIssues: [],
      tailoredSummaryPitch: 'I led a team and improved latency by 50%.',
      estimatedCallbackProbability: '90%',
    }),
  })),
}));

describe('ATS keyword review avoids invented scores and predictions', () => {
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

  it('filters exact keyword matches and ignores model-generated scores, strengths, and callback predictions', async () => {
    const response = await fetch(`${serverUrl}/api/ats/instant-scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resumeText: 'Candidate has used TypeScript to build a personal project.',
        jobDescription: 'The role requires TypeScript, Kafka, AWS, and GraphQL experience.',
        candidateName: 'Candidate',
        targetRole: 'Engineer',
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.result.score).toBe(0);
    expect(body.result.grade).toBe('Not Scored');
    expect(body.result.matchedKeywords).toEqual(['TypeScript']);
    expect(body.result.missingKeywords).toEqual(['AWS', 'GraphQL']);
    expect(body.result.strengths).toEqual([]);
    expect(body.result.estimatedCallbackProbability).toContain('Not estimated');
    expect(body.result.tailoredSummaryPitch).not.toContain('50%');
    expect(body.result.tailoredSummaryPitch).not.toContain('led a team');
    expect(body.result.formattingIssues.join(' ')).toContain('plain text only');
  });
});
