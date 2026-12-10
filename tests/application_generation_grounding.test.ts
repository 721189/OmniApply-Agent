import { describe, expect, it, vi } from 'vitest';
import { CandidateAnalysis } from '../src/types';

vi.mock('../server/services/gemini', () => ({
  generateContentWithFallback: vi.fn(async () => {
    throw new Error('simulated provider outage');
  }),
}));

import { generateApplicationPackage } from '../server/services/appGenerator';

const emptyCandidate: CandidateAnalysis = {
  id: 'candidate-empty-evidence',
  fullName: 'Jordan Taylor',
  tagline: '',
  executiveSummary: '',
  experienceLevel: 'Not established',
  skillsMatrix: [],
  githubMetrics: {
    username: '',
    totalRepos: 0,
    topLanguages: [],
    featuredRepos: [],
    commitFrequency: 'Not available',
    codeQualityRating: 0,
  },
  leetcodeMetrics: {
    totalSolved: 0,
    easySolved: 0,
    mediumSolved: 0,
    hardSolved: 0,
    estimatedRating: 0,
    topTopics: [],
    globalRankingTopPercent: 'Not available',
  },
  linkedinHighlights: {
    headline: 'Not available',
    yearsOfExp: 0,
    keyAchievements: [],
    industryDomains: [],
  },
  substackInsights: {
    handle: '',
    publicationTopics: [],
    technicalDepthScore: 0,
    notableArticles: [],
  },
  twitterSignals: {
    handle: '',
    publicBuildingFocus: [],
    domainAuthority: 'Not available',
  },
  keyStrengths: [],
  competitiveAdvantages: [],
  growthAreas: [],
  overallMarketFitScore: 0,
  analyzedAt: new Date().toISOString(),
  sourcesAnalyzed: {
    linkedin: false,
    github: false,
    leetcode: false,
    substack: false,
    twitter: false,
    portfolio: false,
  },
};

describe('Application generation fallback evidence integrity', () => {
  it('does not invent candidate experience, projects, or performance claims when AI provider fails', async () => {
    const result = await generateApplicationPackage(
      emptyCandidate,
      'Software Engineer',
      'Example Co',
      'linkedin',
      ''
    );

    expect(result.candidateReviewRequired).toBe(true);
    expect(result.draftWarnings?.length).toBeGreaterThan(0);
    expect(result.atsReport.score).toBe(0);
    expect(result.atsReport.strengths).toEqual([]);
    expect(result.keyProjectsShowcase).toEqual([]);
    expect(result.latexResume?.structuredResume.experience).toEqual([]);
    expect(result.latexResume?.structuredResume.projects).toEqual([]);
    expect(result.latexResume?.structuredResume.links.linkedin).toBeUndefined();
    expect(result.latexResume?.structuredResume.links.leetcode).toBeUndefined();

    const generatedText = [
      result.coverLetter,
      result.elevatorPitch,
      result.tailoredBio,
      ...result.screeningQuestions.map((question) => question.answer),
      ...Object.values(result.platformSpecific.linkedin || {}).flatMap((value) =>
        Array.isArray(value) ? value.map((item) => JSON.stringify(item)) : [String(value)]
      ),
    ].join('\n');

    expect(generatedText).toContain('[CANDIDATE INPUT REQUIRED');
    expect(generatedText).not.toMatch(/architected and shipped|production experience|10M events|reduced latency by|active open-source contributions/i);
  });
});
