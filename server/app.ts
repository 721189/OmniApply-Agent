import express, { Request, Response } from 'express';
import path from 'path';
import { randomUUID, timingSafeEqual } from 'crypto';
import { db } from './db';
import { analyzeCandidateProfiles } from './services/analyzer';
import { generateApplicationPackage } from './services/appGenerator';
import { scrapeGitHubProfile, scrapeLeetCodeProfile, scrapeSubstackProfile } from './services/scrapers';
import { generateTailoredResumePackage, buildLatexResumeDocument } from './services/resumeGenerator';
import { generateFollowUpSequence, generateIcsCalendarFile } from './services/followupGenerator';
import { generateContentWithFallback } from './services/gemini';
import { sendVerificationEmail, EmailSendResult } from './services/email';
import { billingRouter } from './routes/billing';
import { atsRouter } from './routes/ats';
import { ProfileUrls, PlatformType, JobApplication, AgentTask } from '../src/types';

export async function createApp() {
  // Do not accept traffic until the configured durable database has migrated successfully.
  await db.initialize();
  const app = express();
  const isProductionEnvironment = () => process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
  app.disable('x-powered-by');
  if (isProductionEnvironment()) app.set('trust proxy', 1);
  const matchesConfiguredSecret = (provided: string | undefined, expected: string | undefined) => {
    if (!provided || !expected) return false;
    const suppliedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);
    return suppliedBuffer.length === expectedBuffer.length && timingSafeEqual(suppliedBuffer, expectedBuffer);
  };

  app.use(express.json({
    limit: '10mb',
    verify: (req, _res, buffer) => {
      // Preserve exact bytes only for Razorpay webhook HMAC verification.
      if (req.url?.includes('/razorpay/webhook')) {
        (req as any).rawBody = Buffer.from(buffer);
      }
    },
  }));
  app.use(express.urlencoded({ extended: true }));

  // --- Observability & Request Correlation Middleware ---
  app.use((req: Request, res: Response, next) => {
    const startTime = Date.now();
    const requestId = (req.headers['x-request-id'] as string) || randomUUID();
    (req as any).id = requestId;
    res.setHeader('X-Request-Id', requestId);

    res.on('finish', () => {
      const duration = Date.now() - startTime;
      if (req.path.startsWith('/api') && req.path !== '/api/health') {
        const logData = {
          requestId,
          method: req.method,
          path: req.path,
          statusCode: res.statusCode,
          durationMs: duration,
          ip: req.ip || req.socket.remoteAddress || 'unknown',
        };
        console.log(`[HTTP] ${logData.method} ${logData.path} ${logData.statusCode} in ${logData.durationMs}ms (req: ${logData.requestId})`);
      }
    });

    next();
  });

  // --- Security Headers Middleware ---
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (isProductionEnvironment()) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      // Report-only until external resource requirements are confirmed in browser QA.
      res.setHeader(
        'Content-Security-Policy-Report-Only',
        "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https://api.razorpay.com; frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com; worker-src 'self' blob:; upgrade-insecure-requests"
      );
    }
    next();
  });

  // --- Tiered Rate Limiter (shared Redis in production; memory only in development) ---
  const localRateLimitMap = new Map<string, { count: number; resetAt: number }>();

  app.use('/api/', async (req: Request, res: Response, next) => {
    // Health checks must remain available so the platform can detect dependency failures.
    if (req.path === '/health') return next();

    // In automated test environments, bypass rate limiter to prevent synthetic test throttling.
    if (process.env.NODE_ENV === 'test') return next();

    let limit = 100;
    if (req.path.startsWith('/auth/')) {
      limit = 15;
    } else if (
      req.path.startsWith('/analyze-profiles') ||
      req.path.startsWith('/generate-application') ||
      req.path.startsWith('/chat/message')
    ) {
      limit = 20;
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const windowSeconds = 60;
    const windowBucket = Math.floor(now / (windowSeconds * 1000));
    const rateLimitKey = `ratelimit:${ip}:${req.path.split('/')[1] || 'api'}:${windowBucket}`;

    const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
    const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    const production = isProductionEnvironment();

    if (production && (!upstashUrl || !upstashToken)) {
      return res.status(503).json({
        error: 'Shared rate-limiting service is not configured.',
        code: 'RATE_LIMIT_BACKEND_UNAVAILABLE',
      });
    }

    if (upstashUrl && upstashToken) {
      try {
        const luaScript = `
          local current = redis.call('INCR', KEYS[1])
          if tonumber(current) == 1 then
            redis.call('EXPIRE', KEYS[1], ARGV[1])
          end
          return current
        `;
        const evalRes = await fetch(upstashUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${upstashToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify([
            'EVAL',
            luaScript,
            1,
            rateLimitKey,
            String(windowSeconds * 2),
          ]),
          signal: AbortSignal.timeout(3000),
        });

        if (!evalRes.ok) {
          throw new Error(`Rate-limit provider returned HTTP ${evalRes.status}`);
        }

        const evalData: any = await evalRes.json();
        const currentCount = Number(evalData?.result);
        if (!Number.isSafeInteger(currentCount) || currentCount < 1) {
          throw new Error('Rate-limit provider returned an invalid counter value');
        }

        const remaining = Math.max(0, limit - currentCount);
        const resetTime = (windowBucket + 1) * windowSeconds;
        res.setHeader('X-RateLimit-Limit', limit);
        res.setHeader('X-RateLimit-Remaining', remaining);
        res.setHeader('X-RateLimit-Reset', resetTime);

        if (currentCount > limit) {
          const retryAfterSeconds = Math.max(1, resetTime - Math.floor(now / 1000));
          res.setHeader('Retry-After', retryAfterSeconds);
          return res.status(429).json({
            error: 'Too many requests. Please slow down and try again.',
            retryAfterSeconds,
          });
        }
        return next();
      } catch (redisErr) {
        if (production) {
          console.error('[Rate Limit Backend Error]:', redisErr);
          return res.status(503).json({
            error: 'Shared rate-limiting service is temporarily unavailable.',
            code: 'RATE_LIMIT_BACKEND_UNAVAILABLE',
          });
        }
        // Local development may use the in-memory limiter when Redis is unavailable.
      }
    }

    if (production) {
      return res.status(503).json({
        error: 'Shared rate-limiting service is unavailable.',
        code: 'RATE_LIMIT_BACKEND_UNAVAILABLE',
      });
    }

    // In-memory fallback is restricted to non-production single-process development.
    let record = localRateLimitMap.get(rateLimitKey);
    if (!record || now > record.resetAt) {
      record = { count: 1, resetAt: (windowBucket + 1) * windowSeconds * 1000 };
      localRateLimitMap.set(rateLimitKey, record);
    } else {
      record.count++;
    }

    const remaining = Math.max(0, limit - record.count);
    const resetTime = Math.floor(record.resetAt / 1000);
    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetTime);

    if (record.count > limit) {
      const retryAfterSeconds = Math.max(1, resetTime - Math.floor(now / 1000));
      res.setHeader('Retry-After', retryAfterSeconds);
      return res.status(429).json({
        error: 'Too many requests. Please slow down and try again.',
        retryAfterSeconds,
      });
    }

    return next();
  });

  // Helper to parse cookies from headers
  const parseCookies = (req: Request): Record<string, string> => {
    const list: Record<string, string> = {};
    const cookieHeader = req.headers.cookie;
    if (!cookieHeader) return list;
    cookieHeader.split(';').forEach((cookie) => {
      const parts = cookie.split('=');
      const name = parts.shift()?.trim();
      if (name) {
        const rawValue = parts.join('=').trim();
        try {
          list[name] = decodeURIComponent(rawValue).trim();
        } catch {
          // Ignore malformed cookie values rather than allowing URI decoding to abort auth handling.
          return;
        }
      }
    });
    return list;
  };

  const setSessionCookie = (res: Response, token: string) => {
    const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
    res.setHeader('Set-Cookie', [
      `omniapply_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${isProd ? '; Secure' : ''}`
    ]);
  };

  const clearSessionCookie = (res: Response) => {
    const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
    res.setHeader('Set-Cookie', [
      `omniapply_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${isProd ? '; Secure' : ''}`
    ]);
  };

  // Helper to extract auth user from Bearer header OR HttpOnly cookie
  const getUserFromReq = async (req: Request) => {
    let token: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1]?.trim();
    } else {
      const cookies = parseCookies(req);
      if (cookies.omniapply_session) {
        token = cookies.omniapply_session;
      }
    }
    if (token) {
      const userId = await db.getUserIdFromToken(token);
      if (userId) {
        const user = await db.getUserById(userId);
        if (user?.isVerified) {
          return db.sanitizeUser(user);
        }
      }
    }
    return null;
  };

  const getOrSetGuestId = (req: Request, res: Response): string => {
    const cookies = parseCookies(req);
    // Guest IDs are bearer capabilities. Accept only our high-entropy UUID
    // format; never let a caller choose a predictable conversation namespace.
    if (cookies.omniapply_guest_id && /^guest_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cookies.omniapply_guest_id)) {
      return cookies.omniapply_guest_id;
    }
    const guestId = `guest_${randomUUID()}`;
    const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
    const cookieStr = `omniapply_guest_id=${guestId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${isProd ? '; Secure' : ''}`;

    const existing = res.getHeader('Set-Cookie');
    if (Array.isArray(existing)) {
      res.setHeader('Set-Cookie', [...existing, cookieStr]);
    } else if (existing) {
      res.setHeader('Set-Cookie', [String(existing), cookieStr]);
    } else {
      res.setHeader('Set-Cookie', [cookieStr]);
    }
    return guestId;
  };

  // Cookie-authenticated state changes require a same-origin request.
  // Bearer-token integrations remain suitable for server-to-server API access.
  app.use('/api/', (req: Request, res: Response, next) => {
    if (process.env.NODE_ENV === 'test') return next();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) return next();

    if (req.get('sec-fetch-site')?.toLowerCase() === 'cross-site') {
      return res.status(403).json({ error: 'Cross-site state-changing requests are not allowed.' });
    }

    const origin = req.get('origin');
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        if (!['http:', 'https:'].includes(parsedOrigin.protocol) || parsedOrigin.host !== req.get('host')) {
          return res.status(403).json({ error: 'Request origin validation failed.' });
        }
        const configuredOrigin = process.env.APP_ORIGIN;
        if (configuredOrigin && parsedOrigin.origin !== new URL(configuredOrigin).origin) {
          return res.status(403).json({ error: 'Request origin validation failed.' });
        }
      } catch {
        return res.status(403).json({ error: 'Request origin validation failed.' });
      }
    } else {
      const isProduction = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
      if (isProduction && parseCookies(req).omniapply_session) {
        return res.status(403).json({ error: 'Origin header is required for cookie-authenticated state changes.' });
      }
    }

    next();
  });

  // --- Core Commercial Billing & ATS Lead Magnet Modules ---
  app.use('/api/billing', billingRouter);
  app.use('/api/ats', atsRouter);

  // --- 1. Health & Readiness Probe (Active PostgreSQL / SQL connectivity test) ---
  app.get('/api/health', async (req: Request, res: Response) => {
    const dbProbe = await db.probeHealth();
    const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
    const isHealthy = dbProbe.status === 'healthy' || (!isProd && dbProbe.status === 'degraded');
    const statusCode = isHealthy ? 200 : 503;

    res.status(statusCode).json({ 
      status: isHealthy ? 'ok' : 'error', 
      time: new Date().toISOString(), 
      engine: 'OmniApply AI Agent Core',
      database: dbProbe,
      workerPipeline: 'Request-bound AI processing; durable background queue not implemented'
    });
  });

  // --- 2. Auth & Email Verification Routes ---
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }
      const result = await db.verifyUserCredentials(email, password);
      if (!result.success || !result.token) {
        return res.status(401).json({ error: result.error || 'Invalid credentials' });
      }
      setSessionCookie(res, result.token);
      return res.json({
        user: result.user,
        message: 'Login successful',
      });
    } catch (err: any) {
      console.error('[Auth Login Error]:', err);
      return res.status(500).json({ error: err.message || 'Login failed' });
    }
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try {
      const { name, email, password } = req.body || {};
      if (!email || typeof email !== 'string' || !email.includes('@')) {
        return res.status(400).json({ error: 'Valid email is required' });
      }
      if (!password || typeof password !== 'string' || password.length < 12 || password.length > 128) {
        return res.status(400).json({ error: 'Password must be between 12 and 128 characters long' });
      }

      const existing = await db.getUserByEmail(email);
      if (existing) {
        return res.status(409).json({ error: 'An account with this email already exists. Please log in.' });
      }

      const result = await db.createUser(name || email.split('@')[0], email, password);
      setSessionCookie(res, result.token);

      let emailDispatch: EmailSendResult = { success: false, provider: 'none' };
      try {
        emailDispatch = await sendVerificationEmail(email, result.code, name || email.split('@')[0]);
      } catch (emailErr) {
        console.info('[Email Dispatch Notice]:', emailErr);
      }

      const isProduction = isProductionEnvironment();

      return res.json({
        user: result.user,
        emailDispatched: emailDispatch.success,
        emailProvider: emailDispatch.provider,
        code: isProduction ? undefined : result.code,
        message: emailDispatch.success
          ? 'Account registered successfully. Check your email for verification instructions.'
          : isProduction
            ? 'Account registered. Email verification delivery is temporarily unavailable; please try again later.'
            : (emailDispatch.sandboxNotice
                ? `Account registered! ${emailDispatch.sandboxNotice}`
                : `Account registered successfully! Verification code: ${result.code}`),
      });
    } catch (err: any) {
      console.info('[Auth Register Notice]:', err?.message || err);
      return res.status(500).json({ error: err.message || 'Failed to create account. Please try again.' });
    }
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization;
      const cookies = parseCookies(req);
      const token = (authHeader && authHeader.startsWith('Bearer ')) 
        ? authHeader.split(' ')[1]?.trim() 
        : cookies.omniapply_session;
      
      if (token) {
        await db.revokeToken(token);
      }
      clearSessionCookie(res);
      return res.json({ success: true, message: 'Logged out successfully' });
    } catch (err: any) {
      clearSessionCookie(res);
      return res.json({ success: true, message: 'Logged out' });
    }
  });

  app.post('/api/auth/resend-code', async (req: Request, res: Response) => {
    try {
      const { email } = req.body || {};
      if (!email) {
        return res.status(400).json({ error: 'Email is required' });
      }
      const user = await db.getUserByEmail(email);
      if (!user) {
        return res.json({ success: true, message: 'If that account exists, a verification code was sent.' });
      }
      const { generateSecureVerificationCode } = await import('./services/auth');
      const code = generateSecureVerificationCode();
      user.verificationCode = code;
      user.verificationCodeExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await db.insertUserRecord(user);
      const emailDispatch = await sendVerificationEmail(email, code, user.name);
      if (isProductionEnvironment()) {
        return res.json({ success: true, message: 'If that account exists, a verification code was sent.' });
      }
      return res.json({
        success: true,
        emailDispatched: emailDispatch.success,
        emailProvider: emailDispatch.provider,
        code,
        message: emailDispatch.success
          ? `New verification code sent to ${email} (expires in 15 minutes)`
          : (emailDispatch.sandboxNotice
              ? `New verification code: ${code} (${emailDispatch.sandboxNotice})`
              : `New verification code: ${code} (Simulated for testing)`),
      });
    } catch (err: any) {
      console.info('[Auth Resend Code Notice]:', err?.message || err);
      return res.status(500).json({ error: err.message || 'Failed to resend verification code' });
    }
  });

  app.post('/api/auth/verify-email', async (req: Request, res: Response) => {
    try {
      const { email, code } = req.body || {};
      if (!email || !code) {
        return res.status(400).json({ error: 'Email and verification code are required' });
      }
      const result = await db.verifyEmail(email, code);
      if (result.success) {
        const user = await db.getUserByEmail(email);
        return res.json({ success: true, user: user ? db.sanitizeUser(user) : null, message: 'Email verified successfully!' });
      } else {
        return res.status(400).json({ error: result.error || 'Invalid or expired verification code.' });
      }
    } catch (err: any) {
      console.error('[Auth Verify Email Error]:', err);
      return res.status(500).json({ error: err.message || 'Verification failed' });
    }
  });

  app.get('/api/auth/me', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      return res.json({ user: user || null });
    } catch (err: any) {
      return res.json({ user: null });
    }
  });

  app.patch('/api/auth/profile', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
      const updated = await db.updateUserProfile(user.id, req.body);
      return res.json({ success: true, user: updated });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Failed to update profile' });
    }
  });

  app.post('/api/auth/change-password', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
      const { newPassword } = req.body || {};
      if (!newPassword || newPassword.length < 12 || newPassword.length > 128) {
        return res.status(400).json({ error: 'Password must be between 12 and 128 characters' });
      }
      await db.changePassword(user.id, newPassword);
      return res.json({ success: true, message: 'Password updated successfully' });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Failed to change password' });
    }
  });

  app.get('/api/auth/export-data', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
      const data = await db.exportUserData(user.id);
      return res.json({ success: true, data });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Failed to export user data' });
    }
  });

  app.delete('/api/auth/account', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
      await db.deleteUserAccount(user.id);
      clearSessionCookie(res);
      return res.json({ success: true, message: 'Account and associated records purged successfully' });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Failed to delete account' });
    }
  });

  // --- Saved Platform URLs ---
  app.get('/api/profile-urls', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    const urls = await db.getUserUrls(user.id);
    res.json({ urls: urls || null });
  });

  app.post('/api/profile-urls', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    const { urls } = req.body as { urls: ProfileUrls };
    if (urls) {
      await db.saveUserUrls(user.id, urls);
    }
    res.json({ success: true, urls });
  });

  // --- 3. Profile Ingestion & Deep Analysis Routes ---
  app.post('/api/analyze-profiles', async (req: Request, res: Response) => {
    let taskForFailure: AgentTask | undefined;
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

      const { urls: requestedUrls, userName } = req.body as { urls?: ProfileUrls; userName?: string };
      const urls = (requestedUrls && typeof requestedUrls === 'object' ? requestedUrls : {}) as ProfileUrls;
      const hasCandidateInput = [
        urls.linkedin,
        urls.github,
        urls.leetcode,
        urls.substack,
        urls.twitter,
        urls.portfolio,
        urls.resumeText,
      ].some((value) => typeof value === 'string' && value.trim().length > 0);

      if (!hasCandidateInput) {
        return res.status(400).json({
          error: 'Provide at least one profile URL or resume/background text before analysis.',
          code: 'CANDIDATE_EVIDENCE_REQUIRED',
        });
      }

      const name = typeof userName === 'string' && userName.trim()
        ? userName.trim().slice(0, 120)
        : user.name || 'Candidate';

      const taskId = `task-analysis-${randomUUID()}`;
      const workerId = `request-${randomUUID()}`;
      const task: AgentTask = {
        taskId,
        userId: user.id,
        type: 'profile_analysis',
        status: 'running',
        progress: 10,
        currentStage: 'Initializing Multi-Platform Scraping Agent',
        workerId,
        createdAt: new Date().toISOString(),
        logs: [
          {
            timestamp: new Date().toISOString(),
            level: 'info',
            message: `Request-bound profile analysis started; no durable background queue is active.`,
            workerId,
            stage: 'Task Queued',
          },
        ],
      };
      taskForFailure = task;
      await db.saveTask(task);

      const analysis = await analyzeCandidateProfiles(
        urls,
        name,
        async (progress, stage, log) => {
          task.progress = progress;
          task.currentStage = stage;
          task.logs.push(log);
          await db.saveTask(task);
        }
      );

      analysis.userId = user.id;
      await db.saveAnalysis(analysis);
      await db.logActivity(analysis.userId, 'Generated Candidate Analysis', 'profile', `Analyzed profiles for ${analysis.fullName}`);

      task.status = 'completed';
      task.progress = 100;
      task.completedAt = new Date().toISOString();
      task.result = analysis;
      await db.saveTask(task);

      res.json({ success: true, taskId, analysis });
    } catch (err: any) {
      if (taskForFailure) {
        taskForFailure.status = 'failed';
        taskForFailure.currentStage = 'Failed';
        taskForFailure.error = 'Profile analysis failed. Please retry.';
        taskForFailure.completedAt = new Date().toISOString();
        try {
          await db.saveTask(taskForFailure);
        } catch (persistError) {
          console.error('Failed to persist profile-analysis failure state:', persistError);
        }
      }
      console.error('Error analyzing candidate profiles:', err);
      res.status(500).json({
        error: 'Profile analysis failed. Please try again.',
        requestId: (req as any).id,
      });
    }
  });

  app.get('/api/candidate-analysis', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    const analysis = await db.getAnalysis(user.id);
    res.json({ analysis: analysis || null });
  });

  // --- 4. Application Package Generation Routes ---
  app.post('/api/generate-application', async (req: Request, res: Response) => {
    let taskForFailure: AgentTask | undefined;
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

      const {
        jobTitle,
        companyName,
        targetPlatform,
        jobDescription,
        salaryExpectation,
        noticePeriod,
        saveImmediately,
      } = req.body as {
        jobTitle: string;
        companyName: string;
        targetPlatform: PlatformType;
        jobDescription: string;
        salaryExpectation?: string;
        noticePeriod?: string;
        saveImmediately?: boolean;
      };

      if (
        typeof jobTitle !== 'string' || !jobTitle.trim() ||
        typeof companyName !== 'string' || !companyName.trim()
      ) {
        return res.status(400).json({ error: 'Job title and Company name are required' });
      }

      const safeJobTitle = jobTitle.trim().slice(0, 200);
      const safeCompanyName = companyName.trim().slice(0, 200);
      const safeJobDescription = typeof jobDescription === 'string' ? jobDescription.slice(0, 50000) : '';
      const supportedPlatforms: PlatformType[] = ['wellfound', 'linkedin', 'internshala', 'greenhouse', 'lever', 'general'];
      const safeTargetPlatform = supportedPlatforms.includes(targetPlatform) ? targetPlatform : 'wellfound';

      const userId = user.id;

      const candidate = await db.getAnalysis(userId);
      if (!candidate) {
        return res.status(409).json({
          error: 'Complete your career profile analysis before generating a job-specific application.',
        });
      }

      const taskId = `task-appgen-${randomUUID()}`;
      const workerId = `request-${randomUUID()}`;
      const task: AgentTask = {
        taskId,
        userId,
        type: 'application_generation',
        status: 'running',
        progress: 15,
        currentStage: `Tailoring Application Package for ${safeTargetPlatform.toUpperCase()}`,
        workerId,
        createdAt: new Date().toISOString(),
        logs: [
          {
            timestamp: new Date().toISOString(),
            level: 'info',
            message: `Request-bound application generation started for ${safeCompanyName} (${safeJobTitle}).`,
            workerId,
            stage: 'Job Ingestion',
          },
        ],
      };
      taskForFailure = task;
      await db.saveTask(task);

      const applicationPackage = await generateApplicationPackage(
        candidate,
        safeJobTitle,
        safeCompanyName,
        safeTargetPlatform,
        safeJobDescription,
        salaryExpectation,
        noticePeriod,
        async (progress, stage, log) => {
          task.progress = progress;
          task.currentStage = stage;
          task.logs.push(log);
          await db.saveTask(task);
        }
      );

      const jobId = `job-${randomUUID()}`;
      const jobApplication: JobApplication = {
        id: jobId,
        userId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        jobTitle: safeJobTitle,
        companyName: safeCompanyName,
        targetPlatform: safeTargetPlatform,
        jobDescription: safeJobDescription,
        salaryExpectation,
        noticePeriod,
        status: 'prepared',
        applicationPackage,
      };

      if (saveImmediately !== false) {
        await db.saveJob(jobApplication);
      }

      task.status = 'completed';
      task.progress = 100;
      task.completedAt = new Date().toISOString();
      task.result = applicationPackage;
      await db.saveTask(task);

      res.json({
        success: true,
        taskId,
        jobApplication,
        applicationPackage,
      });
    } catch (err: any) {
      if (taskForFailure) {
        taskForFailure.status = 'failed';
        taskForFailure.currentStage = 'Failed';
        taskForFailure.error = 'Application generation failed. Please retry.';
        taskForFailure.completedAt = new Date().toISOString();
        try {
          await db.saveTask(taskForFailure);
        } catch (persistError) {
          console.error('Failed to persist application-generation failure state:', persistError);
        }
      }
      console.error('Error generating application package:', err);
      res.status(500).json({
        error: 'Application generation failed. Please try again.',
        requestId: (req as any).id,
      });
    }
  });

  // --- 5. Job Applications History & Tracker Routes ---
  app.get('/api/jobs', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    const jobs = await db.getAllJobs(user.id);
    res.json({ jobs });
  });

  app.post('/api/jobs', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    const jobData = req.body as Partial<JobApplication>;

    if (!jobData.jobTitle || !jobData.companyName || !jobData.applicationPackage) {
      return res.status(400).json({ error: 'Incomplete job application payload' });
    }

    const job: JobApplication = {
      id: `job-${randomUUID()}`,
      userId: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      jobTitle: jobData.jobTitle,
      companyName: jobData.companyName,
      targetPlatform: jobData.targetPlatform || 'wellfound',
      jobUrl: jobData.jobUrl,
      jobDescription: jobData.jobDescription || '',
      salaryExpectation: jobData.salaryExpectation,
      noticePeriod: jobData.noticePeriod,
      status: jobData.status || 'prepared',
      applicationPackage: jobData.applicationPackage,
      notes: jobData.notes,
      appliedDate: jobData.appliedDate,
    };

    await db.saveJob(job);
    res.json({ success: true, job });
  });

  app.patch('/api/jobs/:id', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

    const { id } = req.params;
    const existingJob = await db.getJobForUser(id, user.id);
    if (!existingJob) return res.status(404).json({ error: 'Job not found' });
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid job update payload.' });
    }

    const allowedFields = [
      'jobTitle', 'companyName', 'targetPlatform', 'jobUrl', 'jobDescription',
      'salaryExpectation', 'noticePeriod', 'status', 'applicationPackage',
      'offerDetails', 'notes', 'appliedDate',
    ] as const;
    const updates = Object.fromEntries(
      allowedFields
        .filter((field) => Object.prototype.hasOwnProperty.call(req.body, field))
        .map((field) => [field, req.body[field]])
    ) as Partial<JobApplication>;

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No supported job fields were provided.' });
    }
    if (updates.status && !['draft', 'prepared', 'applied', 'interviewing', 'offer', 'archived'].includes(updates.status)) {
      return res.status(400).json({ error: 'Invalid job status.' });
    }
    if (updates.notes !== undefined && (typeof updates.notes !== 'string' || updates.notes.length > 5000)) {
      return res.status(400).json({ error: 'Job notes must be a string of at most 5000 characters.' });
    }

    const updated = await db.updateJob(id, updates, user.id);
    res.json({ success: true, job: updated });
  });

  app.patch('/api/jobs/:id/status', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

    const { id } = req.params;
    const existingJob = await db.getJobForUser(id, user.id);
    if (!existingJob) {
      return res.status(404).json({ error: 'Job not found' });
    }

    const { status, notes } = req.body || {};
    if (!['draft', 'prepared', 'applied', 'interviewing', 'offer', 'archived'].includes(status)) {
      return res.status(400).json({ error: 'Invalid job status.' });
    }
    if (notes !== undefined && (typeof notes !== 'string' || notes.length > 5000)) {
      return res.status(400).json({ error: 'Job notes must be a string of at most 5000 characters.' });
    }
    const updated = await db.updateJobStatus(id, status, notes, user.id);
    res.json({ success: true, job: updated });
  });

  app.post('/api/refine-draft', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized.' });
      const { text, instruction, fieldType } = req.body as {
        text: string;
        instruction: string;
        fieldType?: string;
      };

      if (!text || !instruction) {
        return res.status(400).json({ error: 'Text and instruction are required' });
      }

      try {
        const prompt = `You are OmniApply AI, an expert career strategist and recruiter.
Refine the following job application ${fieldType || 'text draft'} according to this user instruction:
"${instruction}"

Original Text:
"""
${text}
"""

Guidelines:
- Return ONLY the refined, polished text directly with no extra conversational preamble or markdown codeblocks wrapping the whole response.
- Maintain high professionalism, clear active verbs, and compelling technical precision.`;

        const response = await generateContentWithFallback({
          contents: prompt,
        });

        const refinedText = response.text ? response.text.trim() : text;
        return res.json({ success: true, refinedText });
      } catch (geminiErr) {
        console.warn('Gemini refine fallback applied:', geminiErr);
        let fallback = text;
        const lowerInst = instruction.toLowerCase();
        if (lowerInst.includes('short') || lowerInst.includes('concise')) {
          const sentences = text.split('. ');
          fallback = sentences.slice(0, Math.max(2, Math.floor(sentences.length * 0.75))).join('. ') + (text.endsWith('.') ? '.' : '');
        } else if (lowerInst.includes('metric') || lowerInst.includes('data')) {
          fallback = text + '\n\n[Add concrete metrics here based on your verified experience]';
        } else if (lowerInst.includes('leader') || lowerInst.includes('lead')) {
          fallback = text.replace(/I worked on/gi, 'I architected and led the development of')
                         .replace(/I helped/gi, 'I spearheaded cross-functional efforts for');
        } else {
          fallback = `${text}\n\n[Refined with focus: ${instruction}]`;
        }
        return res.json({ success: true, refinedText: fallback });
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to refine draft' });
    }
  });

  // --- 6. Live Scraper Check & Telemetry ---
  app.post('/api/scrape/live-check', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized.' });
      const { platform, urlOrHandle } = req.body as { platform: 'github' | 'leetcode' | 'substack'; urlOrHandle: string };
      if (!urlOrHandle) {
        return res.status(400).json({ error: 'urlOrHandle is required' });
      }

      if (platform === 'github') {
        const result = await scrapeGitHubProfile(urlOrHandle);
        return res.json({ success: true, platform: 'github', result });
      }
      if (platform === 'leetcode') {
        const result = await scrapeLeetCodeProfile(urlOrHandle);
        return res.json({ success: true, platform: 'leetcode', result });
      }
      if (platform === 'substack') {
        const result = await scrapeSubstackProfile(urlOrHandle);
        return res.json({ success: true, platform: 'substack', result });
      }

      const [gh, lc, sub] = await Promise.all([
        scrapeGitHubProfile(urlOrHandle),
        scrapeLeetCodeProfile(urlOrHandle),
        scrapeSubstackProfile(urlOrHandle),
      ]);
      res.json({ success: true, results: { github: gh, leetcode: lc, substack: sub } });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Scrape execution failed' });
    }
  });

  // --- 7. ATS LaTeX Resume & PDF Routes ---
  app.post('/api/resume/generate', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
      const { jobTitle, companyName, jobDescription, customData } = req.body;

      const candidate = await db.getAnalysis(user.id);

      if (customData) {
        const latexSource = buildLatexResumeDocument(customData);
        return res.json({
          success: true,
          resumePackage: {
            latexSource,
            structuredResume: customData,
            atsKeywordsTargeted: [],
            evidenceStatus: 'candidate_provided_unverified',
            tailoredForRole: jobTitle || 'Software Engineer',
            tailoredForCompany: companyName || 'Target Company',
          },
        });
      }

      if (!candidate) {
        return res.status(409).json({
          error: 'Complete your career profile analysis or provide your own resume data before generating a resume.',
        });
      }

      const resumePackage = generateTailoredResumePackage(
        candidate,
        jobTitle || 'Senior Software Engineer',
        companyName || 'Target Organization',
        jobDescription || ''
      );

      res.json({ success: true, resumePackage });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to generate LaTeX resume' });
    }
  });

  // --- 8. Recruiter Follow-up Cadence & ICS Routes ---
  app.post('/api/followup/generate', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
      const { jobTitle, companyName, targetPlatform } = req.body;

      const candidate = await db.getAnalysis(user.id);
      if (!candidate) {
        return res.status(409).json({
          error: 'Complete your career profile analysis before generating personalised follow-up messages.',
        });
      }

      const sequence = generateFollowUpSequence(candidate, jobTitle || 'Software Engineer', companyName || 'Target Company', targetPlatform);
      res.json({ success: true, sequence });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to generate follow-up sequence' });
    }
  });

  app.get('/api/jobs/:id/ics', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

    const job = await db.getJobForUser(req.params.id, user.id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }
    if (job.userId !== user.id) {
      return res.status(403).json({ error: 'Forbidden. You do not have permission to export calendar for this job.' });
    }

    const candidate = await db.getAnalysis(job.userId);
    const sequence = job.applicationPackage.followUpSequence ||
      (candidate ? generateFollowUpSequence(candidate, job.jobTitle, job.companyName, job.targetPlatform) : null);
    if (!sequence) {
      return res.status(409).json({ error: 'Complete your career profile analysis before exporting follow-up calendar events.' });
    }
    const icsContent = generateIcsCalendarFile(sequence, new Date(job.createdAt));

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${job.companyName.toLowerCase().replace(/[^a-z0-9]/g, '_')}_followup_cadence.ics"`);
    res.send(icsContent);
  });

  // --- 9. Salary Negotiation & Offer Evaluation Routes ---
  app.patch('/api/jobs/:id/offer', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

      const { id } = req.params;
      const { offerDetails } = req.body;
      const job = await db.getJobForUser(id, user.id);
      if (!job) {
        return res.status(404).json({ error: 'Job not found' });
      }
      if (job.userId !== user.id) {
        return res.status(403).json({ error: 'Forbidden. You do not have permission to modify offer details for this job.' });
      }

      const updated = await db.updateJob(id, { offerDetails }, user.id);
      res.json({ success: true, job: updated });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update offer details' });
    }
  });

  app.delete('/api/jobs/:id', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });

    const { id } = req.params;
    const job = await db.getJobForUser(id, user.id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }
    if (job.userId !== user.id) {
      return res.status(403).json({ error: 'Forbidden. You do not have permission to delete this job.' });
    }

    const deleted = await db.deleteJob(id, user.id);
    res.json({ success: deleted });
  });

  // --- 6. Task Pipeline & Async Worker Telemetry Routes ---
  app.get('/api/tasks', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized.' });
    const tasks = await db.getAllTasks(user.id);
    res.json({ tasks });
  });

  app.get('/api/tasks/:id', async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized.' });
    const task = await db.getTaskForUser(req.params.id, user.id);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json({ task });
  });

  // --- Observability & System Metrics Endpoint ---
  app.get('/api/metrics', async (req: Request, res: Response) => {
    if (!matchesConfiguredSecret(req.get('x-metrics-key'), process.env.METRICS_API_KEY)) {
      return res.status(404).json({ error: 'Endpoint not found' });
    }
    const mem = process.memoryUsage();
    const dbProbe = await db.probeHealth();
    const tasks = await db.getAllTasksForMetrics();
    const activeTasks = tasks.filter(t => t.status === 'running' || t.status === 'queued').length;

    res.json({
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      database: {
        engine: dbProbe.engine,
        status: dbProbe.status,
        latencyMs: dbProbe.latencyMs,
        durable: dbProbe.durable,
      },
      memory: {
        rssMb: Math.round((mem.rss / 1024 / 1024) * 100) / 100,
        heapTotalMb: Math.round((mem.heapTotal / 1024 / 1024) * 100) / 100,
        heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100,
      },
      queue: {
        totalTasks: tasks.length,
        activeTasks,
        completedTasks: tasks.filter(t => t.status === 'completed').length,
        failedTasks: tasks.filter(t => t.status === 'failed').length,
      },
      rateLimiter: {
        redisDistributed: !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN),
        localTrackedBuckets: localRateLimitMap.size,
      },
    });
  });

  // --- Database Migration Tooling Status Endpoint ---
  app.get('/api/system/migrations', async (req: Request, res: Response) => {
    if (!matchesConfiguredSecret(req.get('x-system-admin-key'), process.env.SYSTEM_ADMIN_API_KEY)) {
      return res.status(404).json({ error: 'Endpoint not found' });
    }
    try {
      const migrations = await db.getAppliedMigrations();
      res.json({
        success: true,
        count: migrations.length,
        migrations,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to query migration status' });
    }
  });

  // --- 7. User Data Export & Import / Backup & Restore (GDPR Compliant) ---
  app.get(['/api/user/export', '/api/user/backup'], async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    }
    const exportData = await db.exportUserData(user.id);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="omniapply_backup_${user.id}.json"`);
    res.json(exportData);
  });

  app.post(['/api/user/import', '/api/user/restore'], async (req: Request, res: Response) => {
    const user = await getUserFromReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized. Bearer token required.' });
    }
    const success = await db.importUserData(user.id, req.body);
    if (success) {
      await db.logActivity(user.id, 'Restored Data Backup', 'security', 'Restored JSON backup state');
      res.json({ success: true, message: 'Data backup restored successfully!' });
    } else {
      res.status(400).json({ error: 'Failed to restore data backup' });
    }
  });

  // --- 8. Persistent AI Copilot Conversation Chat & Audit Logs ---
  app.get('/api/chat/history', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      const targetId = user ? user.id : getOrSetGuestId(req, res);
      const history = await db.getChatHistory(targetId);
      res.json({ history, isGuest: !user });
    } catch (err: any) {
      console.warn('[Chat History Notice]:', err?.message || err);
      res.status(500).json({ error: 'Failed to retrieve chat history' });
    }
  });

  app.post('/api/chat/message', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      const targetId = user ? user.id : getOrSetGuestId(req, res);
      const { text, topic, referencedJobId } = req.body;

      if (!text || typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Message text is required' });
      }

      const trimmedText = text.trim();
      let referencedJob: JobApplication | undefined;
      if (referencedJobId) {
        if (!user) return res.status(404).json({ error: 'Referenced job not found.' });
        referencedJob = await db.getJobForUser(referencedJobId, user.id);
        if (!referencedJob) {
          return res.status(404).json({ error: 'Referenced job not found.' });
        }
      }

      const userMsg = await db.addChatMessage(targetId, 'user', trimmedText, topic, referencedJobId);
      if (user) {
        await db.logActivity(user.id, 'AI Chat Message Sent', 'chat', `Topic: ${topic || 'general'}, Query: "${trimmedText.slice(0, 60)}..."`);
      }

      const candidateAnalysis = user ? await db.getAnalysis(user.id) : null;
      const jobContext = referencedJob
        ? `REFERENCED JOB TARGET: ${referencedJob.jobTitle} at ${referencedJob.companyName}\nJOB DESCRIPTION: ${referencedJob.jobDescription.slice(0, 500)}`
        : '';

      const pastHistory = (await db.getChatHistory(targetId)).slice(-8);
      const historyFormatted = pastHistory
        .map((m) => `${m.sender.toUpperCase()}: ${m.text}`)
        .join('\n');

      const prompt = `You are OmniApply Copilot, an elite AI career strategist and job application advisor.
Candidate Profile Context:
- Name: ${candidateAnalysis?.fullName || (user ? user.name : 'Candidate')}
- Title: ${candidateAnalysis?.tagline || candidateAnalysis?.experienceLevel || 'Software Engineer'}
- Key Strengths: ${candidateAnalysis?.keyStrengths?.join(', ') || 'Software Development, System Architecture'}
${jobContext}

CONVERSATION HISTORY:
${historyFormatted}

Candidate Question: "${trimmedText}"

Provide a concise, high-value, tactical, actionable answer for the candidate. Be encouraging, highly professional, and direct.`;

      let replyText = '';
      try {
        const geminiResponse = await generateContentWithFallback({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        });
        replyText = geminiResponse.text || '';
      } catch (geminiErr: any) {
        console.warn('[AI Copilot Notice] Gemini fallback response activated:', geminiErr?.message || geminiErr);
      }

      if (!replyText || !replyText.trim()) {
        replyText = `I understand you are asking about "${trimmedText.slice(0, 50)}...". I recommend highlighting your verified portfolio projects, aligning your technical stack with the job description keywords, and emphasizing measurable achievements in your outreach.`;
      }

      const assistantMsg = await db.addChatMessage(targetId, 'assistant', replyText, topic, referencedJobId);
      return res.json({ 
        userMessage: userMsg, 
        assistantMessage: assistantMsg,
        isGuest: !user 
      });
    } catch (err: any) {
      console.error('[AI Copilot Message Error]:', err);
      return res.status(500).json({ error: 'Failed to process AI Copilot message: ' + (err?.message || 'Server error') });
    }
  });

  app.delete('/api/chat/history', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      const targetId = user ? user.id : getOrSetGuestId(req, res);
      await db.clearChatHistory(targetId);
      if (user) {
        await db.logActivity(user.id, 'Cleared Chat History', 'chat', 'Candidate wiped AI conversation history');
      }
      res.json({ success: true, message: 'Chat history cleared' });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to clear chat history' });
    }
  });

  app.get('/api/activity/logs', async (req: Request, res: Response) => {
    try {
      const user = await getUserFromReq(req);
      if (!user) {
        return res.json({ logs: [] });
      }
      const logs = await db.getActivityLogs(user.id);
      res.json({ logs });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve activity logs' });
    }
  });

  // Catch-all 404 for unhandled API endpoints to prevent falling through to HTML
  app.all('/api/*', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/json');
    res.status(404).json({ error: `Endpoint not found: ${req.method} ${req.path}` });
  });

  // Global error handler for uncaught exceptions in Express routes
  app.use((err: any, req: Request, res: Response, next: any) => {
    console.error(`[Unhandled Error in ${req.method} ${req.path}]:`, err);
    if (res.headersSent) {
      return next(err);
    }
    const statusCode = err.status || err.statusCode || (err.name === 'SyntaxError' ? 400 : 500);
    const errorMessage = err.name === 'SyntaxError' && 'body' in err
      ? 'Invalid JSON payload in request body'
      : (err.message || 'An internal server error occurred');

    res.setHeader('Content-Type', 'application/json');
    res.status(statusCode).json({
      error: errorMessage,
      statusCode,
    });
  });

  return app;
}
