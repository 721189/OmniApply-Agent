import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, needsPasswordRehash, verifyPassword } from '../server/services/auth';

describe('Versioned password hashing', () => {
  it('creates and verifies a versioned PBKDF2-HMAC-SHA512 hash', () => {
    const record = hashPassword('CorrectHorseBatteryStaple123!');
    expect(record.salt).toMatch(/^pbkdf2-sha512\$210000\$/);
    expect(verifyPassword('CorrectHorseBatteryStaple123!', record.hash, record.salt)).toBe(true);
    expect(verifyPassword('incorrect-password', record.hash, record.salt)).toBe(false);
    expect(needsPasswordRehash(record.salt)).toBe(false);
  });

  it('continues to verify legacy 100,000-iteration hashes and marks them for rehash', () => {
    const password = 'LegacyPassword123!';
    const legacySalt = crypto.randomBytes(16).toString('hex');
    const legacyHash = crypto.pbkdf2Sync(password, legacySalt, 100000, 64, 'sha512').toString('hex');

    expect(verifyPassword(password, legacyHash, legacySalt)).toBe(true);
    expect(needsPasswordRehash(legacySalt)).toBe(true);
    expect(verifyPassword('wrong-password', legacyHash, legacySalt)).toBe(false);
  });
});
