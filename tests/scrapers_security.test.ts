import { describe, expect, it } from 'vitest';
import {
  isPubliclyRoutableAddress,
  scrapePortfolioWebsite,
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
