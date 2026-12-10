import crypto from 'crypto';

function getSecretKey(): string {
  const secret = process.env.JWT_SECRET || process.env.SECRET_KEY;
  if (!secret) {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      throw new Error('FATAL SECURITY ERROR: JWT_SECRET (or SECRET_KEY) environment variable must be defined in production environment.');
    }
    console.warn('[SECURITY WARNING] Neither JWT_SECRET nor SECRET_KEY is defined. Falling back to local development signing key.');
    return 'omni-apply-ai-dev-only-jwt-secret-key-2026';
  }
  return secret;
}

export interface PasswordRecord {
  hash: string;
  salt: string;
}

const CURRENT_PBKDF2_ITERATIONS = 210000;
const LEGACY_PBKDF2_ITERATIONS = 100000;
const PASSWORD_SALT_PREFIX = 'pbkdf2-sha512';

function parsePasswordSalt(encodedSalt: string): { iterations: number; salt: string } | null {
  const match = /^pbkdf2-sha512\$(\d+)\$([a-f0-9]{16,128})$/i.exec(encodedSalt);
  if (!match) return null;
  const iterations = Number(match[1]);
  if (!Number.isSafeInteger(iterations) || iterations < LEGACY_PBKDF2_ITERATIONS || iterations > 1000000) {
    return null;
  }
  return { iterations, salt: match[2] };
}

/**
 * Versioned PBKDF2-HMAC-SHA512 password hashing.
 * New hashes use 210,000 iterations. Legacy unversioned 100,000-iteration
 * hashes remain verifiable and are upgraded after successful authentication.
 */
export function hashPassword(password: string, salt?: string): PasswordRecord {
  const parsed = salt ? parsePasswordSalt(salt) : null;
  const actualSalt = parsed?.salt || (salt && !salt.startsWith(PASSWORD_SALT_PREFIX + '$')
    ? salt
    : crypto.randomBytes(16).toString('hex'));
  const encodedSalt = `${PASSWORD_SALT_PREFIX}$${CURRENT_PBKDF2_ITERATIONS}$${actualSalt}`;
  const hash = crypto.pbkdf2Sync(password, actualSalt, CURRENT_PBKDF2_ITERATIONS, 64, 'sha512').toString('hex');
  return { hash, salt: encodedSalt };
}

/**
 * Timing-safe password verification with legacy hash compatibility.
 */
export function verifyPassword(password: string, savedHash?: string, salt?: string): boolean {
  if (!password || !savedHash || !salt) return false;
  try {
    const parsed = parsePasswordSalt(salt);
    const iterations = parsed?.iterations ?? LEGACY_PBKDF2_ITERATIONS;
    const actualSalt = parsed?.salt ?? salt;
    const computedHash = crypto.pbkdf2Sync(password, actualSalt, iterations, 64, 'sha512').toString('hex');
    const a = Buffer.from(computedHash, 'hex');
    const b = Buffer.from(savedHash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function needsPasswordRehash(salt?: string): boolean {
  if (!salt) return true;
  const parsed = parsePasswordSalt(salt);
  return !parsed || parsed.iterations < CURRENT_PBKDF2_ITERATIONS;
}

/**
 * HMAC-SHA256 signed session tokens with expiration and token versioning
 */
export function generateSignedToken(userId: string, tokenVersion: number = 1): { token: string; expiresAt: number } {
  const secretKey = getSecretKey();
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const payload = `${userId}:${tokenVersion}:${expiresAt}`;
  const signature = crypto.createHmac('sha256', secretKey).update(payload).digest('hex');
  const token = Buffer.from(`${payload}:${signature}`).toString('base64url');
  return { token, expiresAt };
}

/**
 * Verifies signed session token signature, expiration, and token version
 */
export function verifySignedToken(token: string): { valid: boolean; userId?: string; tokenVersion?: number } {
  try {
    const secretKey = getSecretKey();
    const decoded = Buffer.from(token, 'base64url').toString('utf-8');
    const parts = decoded.split(':');
    
    // 4-part token: userId:tokenVersion:expiresAt:signature
    if (parts.length === 4) {
      const [userId, tokenVersionStr, expiresAtStr, signature] = parts;
      const expiresAt = parseInt(expiresAtStr, 10);
      const tokenVersion = parseInt(tokenVersionStr, 10);
      if (isNaN(expiresAt) || isNaN(tokenVersion) || Date.now() > expiresAt) {
        return { valid: false };
      }
      const payload = `${userId}:${tokenVersionStr}:${expiresAtStr}`;
      const expectedSig = crypto.createHmac('sha256', secretKey).update(payload).digest('hex');
      const sigA = Buffer.from(signature, 'hex');
      const sigB = Buffer.from(expectedSig, 'hex');
      if (sigA.length === sigB.length && crypto.timingSafeEqual(sigA, sigB)) {
        return { valid: true, userId, tokenVersion };
      }
    }
    // Backward-compatible 3-part token: userId:expiresAt:signature
    else if (parts.length === 3) {
      const [userId, expiresAtStr, signature] = parts;
      const expiresAt = parseInt(expiresAtStr, 10);
      if (isNaN(expiresAt) || Date.now() > expiresAt) {
        return { valid: false };
      }
      const payload = `${userId}:${expiresAtStr}`;
      const expectedSig = crypto.createHmac('sha256', secretKey).update(payload).digest('hex');
      const sigA = Buffer.from(signature, 'hex');
      const sigB = Buffer.from(expectedSig, 'hex');
      if (sigA.length === sigB.length && crypto.timingSafeEqual(sigA, sigB)) {
        return { valid: true, userId, tokenVersion: 1 };
      }
    }
  } catch (e) {
    return { valid: false };
  }
  return { valid: false };
}

/**
 * Cryptographically secure 6-digit OTP generation (using crypto.randomInt)
 */
export function generateSecureVerificationCode(): string {
  // Generates unbiased, cryptographically strong integer in range [100000, 999999]
  return crypto.randomInt(100000, 1000000).toString();
}

/**
 * Timing-safe comparison for OTP verification to prevent side-channel timing attacks
 */
export function verifySecureCode(inputCode: string, savedCode?: string): boolean {
  if (!inputCode || !savedCode) return false;
  try {
    const a = Buffer.from(inputCode.trim());
    const b = Buffer.from(savedCode.trim());
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}


