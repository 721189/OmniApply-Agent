import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db } from '../server/sqlite_db';

describe('Account profile defaults and password hash migration', () => {
  it('does not invent profile URLs for a newly created account', async () => {
    const suffix = Date.now();
    const account = await db.createUser(
      'Candidate Without URLs',
      `no-profile-urls-${suffix}@example.org`,
      'StrongPassword123!'
    );

    const storedUser = await db.getUserByEmail(account.user.email);
    expect(storedUser?.savedUrls).toEqual({
      linkedin: '',
      github: '',
      leetcode: '',
      substack: '',
      twitter: '',
      portfolio: '',
      resumeText: '',
    });

    await db.deleteUserAccount(account.user.id);
  });

  it('upgrades a legacy password hash after successful verified login', async () => {
    const suffix = Date.now();
    const email = `legacy-password-${suffix}@example.org`;
    const password = 'LegacyPassword123!';
    const account = await db.createUser('Legacy Password User', email, password);
    await db.verifyEmail(email, account.code);

    const storedUser = await db.getUserByEmail(email);
    expect(storedUser).toBeTruthy();

    const legacySalt = crypto.randomBytes(16).toString('hex');
    const legacyHash = crypto.pbkdf2Sync(password, legacySalt, 100000, 64, 'sha512').toString('hex');
    storedUser!.passwordHash = legacyHash;
    storedUser!.passwordSalt = legacySalt;
    await db.insertUserRecord(storedUser!);

    const login = await db.verifyUserCredentials(email, password);
    expect(login.success).toBe(true);

    const upgradedUser = await db.getUserByEmail(email);
    expect(upgradedUser?.passwordSalt).toMatch(/^pbkdf2-sha512\$210000\$/);
    expect(upgradedUser?.passwordHash).not.toBe(legacyHash);

    await db.deleteUserAccount(account.user.id);
  });
});
