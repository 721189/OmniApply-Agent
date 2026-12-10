import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPubliclyRoutableAddress,
  scrapePortfolioWebsite,
  scrapeGitHubProfile,
  scrapeLeetCodeProfile,
  scrapeSubstackProfile,
  extractUsernameFromUrl,
} from '../server/services/scrapers';

describe('portfolio scraper network boundary', () => {
  it.each([
    '127.0.0.1',
    '10.0.0.8',
    '172.16.0.1',
    '192.168.1.20',
    '169.254.169.254',
    '100.64.0.1',
    '::',
    '::1',
    'fc00::1',
    'fe80::1',
    'fd12:3456:789a::1',
    'not-an-ip',
  ])('rejects non-public or invalid address %s', (address) => {
    expect(isPubliclyRoutableAddress(address)).toBe(false);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '2606:4700:4700::1111',
  ])('allows globally routable address %s', (address) => {
    expect(isPubliclyRoutableAddress(address)).toBe(true);
  });

  it.each([
    'http://127.0.0.1',
    'http://10.0.0.1',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost',
    'http://service.internal',
    'file:///etc/passwd',
  ])('does not fetch unsafe portfolio target %s', async (url) => {
    const result = await scrapePortfolioWebsite(url);
    expect(result.success).toBe(false);
    expect(result.detectedSkills).toEqual([]);
    expect(result.projectsFound).toEqual([]);
    expect(result.fullTextSnippet).toBe('');
  });

  it('returns no fabricated skills or profile details when the source is unavailable', async () => {
    const result = await scrapePortfolioWebsite('http://127.0.0.1:8080/candidate');
    expect(result).toMatchObject({
      success: false,
      title: '',
      description: '',
      bioText: '',
      detectedSkills: [],
      detectedSocials: {},
      projectsFound: [],
      fullTextSnippet: '',
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('profile scrapers do not manufacture candidate evidence', () => {
  it('keeps GitHub metrics empty when the public API reports an empty profile', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ public_repos: 0, followers: 0, bio: null }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await scrapeGitHubProfile('candidate-with-empty-profile');
    expect(result.success).toBe(true);
    expect(result.totalRepos).toBe(0);
    expect(result.topLanguages).toEqual([]);
    expect(result.featuredRepos).toEqual([]);
  });

  it('does not infer LeetCode rating, topics, or solved counts absent from the API response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: {
        matchedUser: {
          username: 'candidate',
          submitStats: { acSubmissionNum: [
            { difficulty: 'All', count: 0 },
            { difficulty: 'Easy', count: 0 },
            { difficulty: 'Medium', count: 0 },
            { difficulty: 'Hard', count: 0 },
          ] },
        },
        userContestRanking: null,
      },
    }), { status: 200 })));

    const result = await scrapeLeetCodeProfile('candidate');
    expect(result.success).toBe(true);
    expect(result.metrics).toMatchObject({
      totalSolved: 0,
      easySolved: 0,
      mediumSolved: 0,
      hardSolved: 0,
      estimatedRating: 0,
      topTopics: [],
      globalRankingTopPercent: 'Unavailable',
    });
  });

  it('uses only article titles actually present in the Substack feed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      '<rss><channel><title>Candidate blog</title><item><title><![CDATA[One real article]]></title></item></channel></rss>',
      { status: 200, headers: { 'content-type': 'application/rss+xml' } },
    )));

    const result = await scrapeSubstackProfile('candidate');
    expect(result.success).toBe(true);
    expect(result.publicationTopics).toEqual([]);
    expect(result.notableArticles).toEqual(['One real article']);
    expect(result.technicalDepthScore).toBe(0);
  });
  it('accepts only exact Substack publication hosts and handles', async () => {
    expect(extractUsernameFromUrl('https://writer.substack.com/feed', 'substack')).toBe('writer');
    expect(extractUsernameFromUrl('https://substack.com/@writer', 'substack')).toBe('writer');
    expect(extractUsernameFromUrl('https://writer.substack.com.attacker.example/feed', 'substack')).toBe('');
    expect(extractUsernameFromUrl('https://attacker.example/writer', 'substack')).toBe('');
  });

  it('never fetches a user-supplied non-Substack host as an RSS feed', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await scrapeSubstackProfile('https://attacker.example/feed');
    expect(result.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

});
