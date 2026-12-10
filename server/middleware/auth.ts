import { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { db } from '../db';

export const parseCookies = (req: Request): Record<string, string> => {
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

export const setSessionCookie = (res: Response, token: string) => {
  const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
  res.setHeader('Set-Cookie', [
    `omniapply_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${isProd ? '; Secure' : ''}`
  ]);
};

export const clearSessionCookie = (res: Response) => {
  const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
  res.setHeader('Set-Cookie', [
    `omniapply_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${isProd ? '; Secure' : ''}`
  ]);
};

export const getUserFromReq = async (req: Request) => {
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

export const getOrSetGuestId = (req: Request, res: Response): string => {
  const cookies = parseCookies(req);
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

