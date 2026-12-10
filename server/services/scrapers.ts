import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import * as http from 'node:http';
import * as https from 'node:https';

const MAX_PORTFOLIO_BYTES = 1_000_000;
const MAX_PORTFOLIO_REDIRECTS = 3;
const PORTFOLIO_TIMEOUT_MS = 5_000;

const IPV4_BLOCKED_CIDRS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const;

const IPV6_BLOCKED_CIDRS = [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2001:10::', 28],
  ['2001:20::', 28], ['2002::', 16], ['64:ff9b::', 96], ['fc00::', 7],
  ['fe80::', 10], ['ff00::', 8],
] as const;

function ipv4ToBigInt(address: string): bigint {
  return address.split('.').reduce((value, octet) => (value << 8n) | BigInt(Number(octet)), 0n);
}

function ipv6ToBigInt(address: string): bigint | null {
  if (address.includes('%')) return null;
  let value = address.toLowerCase();
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    if (lastColon < 0) return null;
    const ipv4 = value.slice(lastColon + 1);
    if (isIP(ipv4) !== 4) return null;
    const number = ipv4ToBigInt(ipv4);
    value = `${value.slice(0, lastColon)}:${((number >> 16n) & 0xffffn).toString(16)}:${(number & 0xffffn).toString(16)}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.reduce((result, part) => (result << 16n) | BigInt(parseInt(part, 16)), 0n);
}

function isInCidr(address: bigint, network: bigint, prefix: number, bits: number): boolean {
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix);
  return (address & mask) === (network & mask);
}

export function isPubliclyRoutableAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4ToBigInt(address);
    return !IPV4_BLOCKED_CIDRS.some(([network, prefix]) =>
      isInCidr(value, ipv4ToBigInt(network), prefix, 32));
  }
  if (family === 6) {
    const value = ipv6ToBigInt(address);
    if (value === null) return false;
    return !IPV6_BLOCKED_CIDRS.some(([network, prefix]) => {
      const networkValue = ipv6ToBigInt(network);
      return networkValue !== null && isInCidr(value, networkValue, prefix, 128);
    });
  }
  return false;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeoutId: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function resolvePublicTarget(url: URL): Promise<{ address: string; family: number }> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Portfolio URL host is not publicly routable.');
  }

  const literalFamily = isIP(hostname);
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await withTimeout(
        dnsLookup(hostname, { all: true, verbatim: true }),
        PORTFOLIO_TIMEOUT_MS,
        'Portfolio DNS resolution timed out.',
      );

  if (!addresses.length || addresses.some((entry) => !isPubliclyRoutableAddress(entry.address))) {
    throw new Error('Portfolio URL resolves to a non-public or reserved IP address.');
  }
  return addresses[0];
}

async function requestPinnedPortfolioPage(url: URL, address: { address: string; family: number }): Promise<{ status: number; location?: string; contentType: string; body: string }> {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = transport.request(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'OmniApply-Career-AI-Engine/1.0',
        Accept: 'text/html,application/xhtml+xml',
      },
      // Pin the socket to the address that was checked above, preventing a second DNS
      // lookup (and DNS-rebinding between validation and connection).
      lookup: (_hostname: string, _options: unknown, callback: (error: NodeJS.ErrnoException | null, address: string, family: number) => void) => {
        callback(null, address.address, address.family);
      },
    } as http.RequestOptions, (response) => {
      const status = response.statusCode || 0;
      const location = response.headers.location;
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      if ([301, 302, 303, 307, 308].includes(status)) {
        clearTimeout(timeoutId);
        response.resume();
        settled = true;
        resolve({ status, location, contentType, body: '' });
        return;
      }
      if (status < 200 || status >= 300) {
        clearTimeout(timeoutId);
        response.resume();
        settled = true;
        resolve({ status, contentType, body: '' });
        return;
      }
      if (contentType && !/(text\/html|application\/xhtml\+xml)/i.test(contentType)) {
        clearTimeout(timeoutId);
        response.resume();
        settled = true;
        resolve({ status: 415, contentType, body: '' });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buffer.length;
        if (total > MAX_PORTFOLIO_BYTES) {
          clearTimeout(timeoutId);
          response.destroy(new Error('Portfolio response exceeds the 1 MB limit.'));
          req.destroy(new Error('Portfolio response exceeds the 1 MB limit.'));
          if (!settled) {
            settled = true;
            reject(new Error('Portfolio response exceeds the 1 MB limit.'));
          }
          return;
        }
        chunks.push(buffer);
      });
      response.on('end', () => {
        clearTimeout(timeoutId);
        if (!settled) {
          settled = true;
          resolve({ status, contentType, body: Buffer.concat(chunks).toString('utf8') });
        }
      });
      response.on('error', (error) => {
        clearTimeout(timeoutId);
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
    });

    const timeoutId = setTimeout(() => req.destroy(new Error('Portfolio request timed out.')), PORTFOLIO_TIMEOUT_MS);
    req.on('error', (error) => {
      clearTimeout(timeoutId);
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    req.end();
  });
}

async function fetchPortfolioHtml(rawUrl: string): Promise<{ finalUrl: string; html: string }> {
  let current = new URL(rawUrl);
  if (!['http:', 'https:'].includes(current.protocol) || current.username || current.password) {
    throw new Error('Only public HTTP(S) portfolio URLs are supported.');
  }
  if (current.port && !['80', '443'].includes(current.port)) {
    throw new Error('Portfolio URLs on non-standard ports are not supported.');
  }

  for (let redirect = 0; redirect <= MAX_PORTFOLIO_REDIRECTS; redirect += 1) {
    const address = await resolvePublicTarget(current);
    const response = await requestPinnedPortfolioPage(current, address);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.location || redirect === MAX_PORTFOLIO_REDIRECTS) {
        throw new Error('Portfolio redirect limit exceeded or redirect target missing.');
      }
      const next = new URL(response.location, current);
      if (!['http:', 'https:'].includes(next.protocol) || next.username || next.password ||
          (next.port && !['80', '443'].includes(next.port))) {
        throw new Error('Portfolio redirect target is not allowed.');
      }
      current = next;
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Portfolio returned HTTP ${response.status}.`);
    }
    return { finalUrl: current.toString(), html: response.body };
  }
  throw new Error('Portfolio redirect limit exceeded.');
}

import { GithubHighlight, LeetCodeMetrics, LiveScrapeResult, ProfileUrls } from '../../src/types';

export interface PortfolioScrapeResult {
  success: boolean;
  url: string;
  title: string;
  description: string;
  bioText: string;
  projectsFound: Array<{
    name: string;
    desc: string;
    tech?: string;
  }>;
  detectedSkills: string[];
  detectedSocials: Partial<ProfileUrls>;
  fullTextSnippet: string;
}

/**
 * Extracts username from common platform URL patterns
 */
export function extractUsernameFromUrl(url: string, platform: 'github' | 'leetcode' | 'substack' | 'twitter' | 'linkedin'): string {
  if (!url || typeof url !== 'string') return '';
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) return '';
  
  if (platform === 'github') {
    const match = clean.match(/github\.com\/([a-zA-Z0-9_-]+)/i);
    return match ? match[1] : (clean.startsWith('http') ? '' : clean.replace(/^@/, ''));
  }
  if (platform === 'leetcode') {
    const match = clean.match(/leetcode\.com\/(?:u\/)?([a-zA-Z0-9_-]+)/i);
    return match ? match[1] : (clean.startsWith('http') ? '' : clean.replace(/^@/, ''));
  }
  if (platform === 'substack') {
    const rawHandle = clean.replace(/^@/, '');
    if (/^[a-zA-Z0-9_-]+$/.test(rawHandle)) return rawHandle;
    try {
      const parsed = new URL(clean.startsWith('http') ? clean : `https://${clean}`);
      const host = parsed.hostname.toLowerCase();
      const publication = host.match(/^([a-z0-9_-]+)\.substack\.com$/);
      if (publication) return publication[1];
      if (host === 'substack.com') {
        const handle = parsed.pathname.match(/^\/@([a-zA-Z0-9_-]+)/);
        return handle ? handle[1] : '';
      }
      return '';
    } catch {
      return /^[a-zA-Z0-9_-]+$/.test(clean.replace(/^@/, '')) ? clean.replace(/^@/, '') : '';
    }
  }
  if (platform === 'twitter') {
    const match = clean.match(/(?:twitter|x)\.com\/([a-zA-Z0-9_]+)/i);
    return match ? match[1] : (clean.startsWith('http') ? '' : clean.replace(/^@/, ''));
  }
  if (platform === 'linkedin') {
    const match = clean.match(/linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i);
    return match ? match[1] : (clean.startsWith('http') ? '' : clean.replace(/^@/, ''));
  }
  return clean;
}

/**
 * Live Scraper for Personal Portfolio & Website
 * Extracts bio, projects, detected tech stack, and any social links linked on the website.
 */
export async function scrapePortfolioWebsite(rawUrl: string): Promise<PortfolioScrapeResult> {
  const emptyResult: PortfolioScrapeResult = {
    success: false,
    url: rawUrl,
    title: '',
    description: '',
    bioText: '',
    projectsFound: [],
    detectedSkills: [],
    detectedSocials: {},
    fullTextSnippet: '',
  };

  if (!rawUrl || !rawUrl.trim()) return emptyResult;
  let targetUrl = rawUrl.trim();
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = `https://${targetUrl}`;

  try {
    const { finalUrl, html } = await fetchPortfolioHtml(targetUrl);
    targetUrl = finalUrl;

      // 1. Extract Page Title
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';

      // 2. Extract Meta Description
      const descMatch = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']*)["']/i) ||
                        html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i);
      const description = descMatch ? descMatch[1].trim() : '';

      // 3. Detect Social URLs embedded on the page
      const detectedSocials: Partial<ProfileUrls> = {};
      const ghMatch = html.match(/https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)(?!\/)/i);
      if (ghMatch && ghMatch[1] && !['features', 'topics', 'pricing', 'site'].includes(ghMatch[1])) {
        detectedSocials.github = `https://github.com/${ghMatch[1]}`;
      }
      const liMatch = html.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i);
      if (liMatch && liMatch[1]) {
        detectedSocials.linkedin = `https://linkedin.com/in/${liMatch[1]}`;
      }
      const lcMatch = html.match(/https?:\/\/(?:www\.)?leetcode\.com\/(?:u\/)?([a-zA-Z0-9_-]+)/i);
      if (lcMatch && lcMatch[1]) {
        detectedSocials.leetcode = `https://leetcode.com/u/${lcMatch[1]}`;
      }
      const twMatch = html.match(/https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([a-zA-Z0-9_]+)/i);
      if (twMatch && twMatch[1] && !['share', 'intent'].includes(twMatch[1])) {
        detectedSocials.twitter = `https://x.com/${twMatch[1]}`;
      }

      // 4. Clean HTML to readable plain text
      let cleaned = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<header[\s\S]*?<\/header>/gi, ' ')
        .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
        .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .trim();

      // 5. Detect Technology Keywords
      const knownTech = [
        'React', 'Next.js', 'Vue', 'Angular', 'Svelte', 'Node.js', 'Express', 'FastAPI', 'Django', 'Flask',
        'Python', 'TypeScript', 'JavaScript', 'Go', 'Golang', 'Rust', 'Java', 'C++', 'C#', 'SQL',
        'PostgreSQL', 'Postgres', 'MySQL', 'MongoDB', 'Redis', 'Docker', 'Kubernetes', 'AWS', 'GCP', 'Azure',
        'Tailwind CSS', 'Tailwind', 'GraphQL', 'REST API', 'Prisma', 'Drizzle', 'Supabase', 'Firebase',
        'WebSockets', 'Socket.io', 'Redux', 'Zustand', 'Vite', 'CI/CD', 'Git', 'Linux'
      ];
      const detectedSkills: string[] = [];
      const lowerCleaned = cleaned.toLowerCase();
      for (const tech of knownTech) {
        const regex = new RegExp(`\\b${tech.toLowerCase().replace('.', '\\.')}\\b`, 'i');
        if (regex.test(lowerCleaned)) {
          detectedSkills.push(tech);
        }
      }

      // 6. Extract Project Mentions from headings or project keywords
      const projectsFound: Array<{ name: string; desc: string; tech?: string }> = [];
      const projectMatches = html.matchAll(/<(?:h[2-4]|strong|b)[^>]*>([^<]{3,40})<\/(?:h[2-4]|strong|b)>\s*<p[^>]*>([^<]{10,250})<\/p>/gi);
      for (const m of projectMatches) {
        const pName = m[1].trim();
        const pDesc = m[2].trim();
        if (pName.length > 2 && !pName.toLowerCase().includes('about') && !pName.toLowerCase().includes('contact') && !pName.toLowerCase().includes('skills')) {
          projectsFound.push({
            name: pName,
            desc: pDesc,
          });
        }
        if (projectsFound.length >= 4) break;
      }

      // Truncate full text snippet for AI prompt injection (clean 2000 chars)
      const fullTextSnippet = cleaned.slice(0, 2500);

      return {
        success: true,
        url: targetUrl,
        title: title || 'Portfolio Website',
        description: description || cleaned.slice(0, 180),
        bioText: description || cleaned.slice(0, 350),
        projectsFound,
        detectedSkills: Array.from(new Set(detectedSkills)).slice(0, 15),
        detectedSocials,
        fullTextSnippet,
      };
  } catch (err) {
    console.warn('[Portfolio Scraper] Portfolio source unavailable or rejected:', err instanceof Error ? err.message : 'Unknown error');
  }

  // Unavailable sources must remain unavailable; never manufacture candidate skills.
  return emptyResult;
}

/**
 * Scrapes public GitHub user details and repositories
 */
export async function scrapeGitHubProfile(urlOrUsername: string): Promise<{
  success: boolean;
  username: string;
  totalRepos: number;
  followers: number;
  topLanguages: string[];
  featuredRepos: GithubHighlight[];
  bio?: string;
  source: 'live_api' | 'fallback_heuristic' | 'api_unavailable';
}> {
  const username = extractUsernameFromUrl(urlOrUsername, 'github');
  if (!username) {
    return {
      success: false,
      username: '',
      totalRepos: 0,
      followers: 0,
      topLanguages: [],
      featuredRepos: [],
      source: 'fallback_heuristic',
    };
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    // 1. Fetch public profile
    const userRes = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, {
      headers: {
        'User-Agent': 'OmniApply-Career-AI-Engine/1.0',
        'Accept': 'application/vnd.github.v3+json',
      },
      signal: controller.signal,
    });

    if (userRes.ok) {
      const userData = await userRes.json();
      
      // 2. Fetch public repos
      const reposRes = await fetch(
        `https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=10&type=owner`,
        {
          headers: {
            'User-Agent': 'OmniApply-Career-AI-Engine/1.0',
            'Accept': 'application/vnd.github.v3+json',
          },
          signal: controller.signal,
        }
      );

      clearTimeout(timeoutId);

      let repos: any[] = [];
      if (reposRes.ok) {
        repos = await reposRes.json();
      }

      // Compute language distribution
      const langCounts: Record<string, number> = {};
      const featuredRepos: GithubHighlight[] = [];

      for (const repo of repos) {
        if (repo.fork) continue;
        if (repo.language) {
          langCounts[repo.language] = (langCounts[repo.language] || 0) + (repo.stargazers_count + 1);
        }
        
        featuredRepos.push({
          repoName: repo.name,
          stars: repo.stargazers_count || 0,
          forks: repo.forks_count || 0,
          primaryLanguage: repo.language || 'Not specified',
          description: repo.description || '',
          architecturalHighlights: '',
        });
      }

      const topLanguages = Object.entries(langCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([lang]) => lang);

      return {
        success: true,
        username,
        totalRepos: typeof userData.public_repos === 'number' ? userData.public_repos : repos.length,
        followers: userData.followers || 0,
        bio: userData.bio || '',
        topLanguages,
        featuredRepos: featuredRepos.slice(0, 4),
        source: 'live_api',
      };
    }
  } catch (err) {
    console.warn(`[GitHub Scraper] Network or rate limit on ${username}, reporting API unavailable:`, err);
  }

  // Strict Grounding - Do NOT manufacture fake repositories or follower metrics on API lookup failure
  return {
    success: false,
    username,
    totalRepos: 0,
    followers: 0,
    bio: 'Profile unavailable or rate-limited',
    topLanguages: [],
    featuredRepos: [],
    source: 'api_unavailable',
  };
}

/**
 * Scrapes public LeetCode user statistics via public GraphQL endpoint
 */
export async function scrapeLeetCodeProfile(urlOrUsername: string): Promise<{
  success: boolean;
  username: string;
  metrics: LeetCodeMetrics;
  source: 'live_graphql' | 'fallback_heuristic' | 'api_unavailable';
}> {
  const username = extractUsernameFromUrl(urlOrUsername, 'leetcode');
  if (!username) {
    return {
      success: false,
      username: '',
      metrics: {
        totalSolved: 0,
        easySolved: 0,
        mediumSolved: 0,
        hardSolved: 0,
        estimatedRating: 0,
        topTopics: [],
        globalRankingTopPercent: '0%',
      },
      source: 'fallback_heuristic',
    };
  }

  const graphqlQuery = {
    query: `
      query userPublicProfile($username: String!) {
        matchedUser(username: $username) {
          username
          submitStats: submitStatsGlobal {
            acSubmissionNum {
              difficulty
              count
              submissions
            }
          }
          profile {
            ranking
            reputation
          }
        }
        userContestRanking(username: $username) {
          rating
          globalRanking
          topPercentage
        }
      }
    `,
    variables: { username },
  };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    const res = await fetch('https://leetcode.com/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://leetcode.com',
      },
      body: JSON.stringify(graphqlQuery),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      const matched = data?.data?.matchedUser;
      if (matched && matched.submitStats) {
        const counts = matched.submitStats.acSubmissionNum || [];
        let easy = 0;
        let medium = 0;
        let hard = 0;
        let total = 0;

        for (const item of counts) {
          if (item.difficulty === 'All') total = item.count;
          if (item.difficulty === 'Easy') easy = item.count;
          if (item.difficulty === 'Medium') medium = item.count;
          if (item.difficulty === 'Hard') hard = item.count;
        }

        const contest = data?.data?.userContestRanking;
        const rating = typeof contest?.rating === 'number' ? Math.round(contest.rating) : 0;
        const topPercent = typeof contest?.topPercentage === 'number' ? `${contest.topPercentage.toFixed(1)}%` : 'Unavailable';

        return {
          success: true,
          username,
          metrics: {
            totalSolved: total || easy + medium + hard,
            easySolved: easy,
            mediumSolved: medium,
            hardSolved: hard,
            estimatedRating: rating,
            topTopics: [],
            globalRankingTopPercent: topPercent,
          },
          source: 'live_graphql',
        };
      }
    }
  } catch (err) {
    console.warn(`[LeetCode Scraper] Network check for ${username}:`, err);
  }

  // Strict Grounding - Do NOT manufacture fake solved counts on API failure
  return {
    success: false,
    username,
    metrics: {
      totalSolved: 0,
      easySolved: 0,
      mediumSolved: 0,
      hardSolved: 0,
      estimatedRating: 0,
      topTopics: [],
      globalRankingTopPercent: 'Unlinked or Unavailable',
    },
    source: 'api_unavailable',
  };
}

/**
 * Scrapes Substack public publication RSS or summary
 */
export async function scrapeSubstackProfile(urlOrHandle: string): Promise<{
  success: boolean;
  handle: string;
  publicationTopics: string[];
  notableArticles: string[];
  technicalDepthScore: number;
  source: 'live_rss' | 'fallback_heuristic' | 'api_unavailable';
}> {
  const handle = extractUsernameFromUrl(urlOrHandle, 'substack');
  if (!handle) {
    return {
      success: false,
      handle: '',
      publicationTopics: [],
      notableArticles: [],
      technicalDepthScore: 0,
      source: 'fallback_heuristic',
    };
  }

  try {
    // Always fetch the canonical Substack host derived from a validated handle.
    // Never append /feed to a user-supplied URL or follow arbitrary redirects.
    const rssUrl = `https://${handle}.substack.com/feed`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(rssUrl, {
      headers: { 'User-Agent': 'OmniApply-Career-AI-Engine/1.0' },
      signal: controller.signal,
      redirect: 'error',
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const text = await res.text();
      if (text.length > 1_000_000) throw new Error('Substack feed exceeds the 1 MB limit.');
      const titleMatches = Array.from(text.matchAll(/<title>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/title>/gi));
      const articles: string[] = [];
      for (const match of titleMatches.slice(1, 4)) {
        const cleanTitle = (match[1] || match[2] || '').trim();
        if (cleanTitle && !cleanTitle.includes('Substack')) articles.push(cleanTitle);
      }

      return {
        success: true,
        handle,
        publicationTopics: [],
        notableArticles: articles,
        technicalDepthScore: 0,
        source: 'live_rss',
      };
    }
  } catch (err) {
    console.warn(`[Substack Scraper] RSS check for ${handle}:`, err);
  }

  // Strict Grounding - Do NOT manufacture fake articles on failure
  return {
    success: false,
    handle,
    publicationTopics: [],
    notableArticles: [],
    technicalDepthScore: 0,
    source: 'api_unavailable',
  };
}
