/**
 * Confirming an email address by the login in front of the home copy, where no email is sent.
 *
 * That login (Authentik) passes a signed token along with every request. A valid token proves which address
 * the person signed in with. The address in a plain header proves nothing and is never read.
 *
 * Off unless all three settings are there, and always off in production.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { logger } from './logger';

export const HOUSE_LOGIN_HEADER = 'x-authentik-jwt';

function settings() {
  const { HOUSE_LOGIN_ISSUER: issuer, HOUSE_LOGIN_AUDIENCE: audience, HOUSE_LOGIN_SECRET: secret, NODE_ENV } = process.env;
  return issuer && audience && secret && NODE_ENV !== 'production' ? { issuer, audience, secret } : null;
}

const readPart = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/** The address the person passed the house login with, or null if that is not proven. */
export function houseLoginEmail(req: Pick<Request, 'headers'>, now: Date = new Date()): string | null {
  const expected = settings();
  const token = req.headers[HOUSE_LOGIN_HEADER];
  if (!expected || typeof token !== 'string') return null;

  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;
    // Authentik signs this app's tokens with a shared secret. No other way of signing is accepted.
    if (readPart(header).alg !== 'HS256') return null;
    const right = createHmac('sha256', expected.secret).update(`${header}.${body}`).digest();
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== right.length || !timingSafeEqual(given, right)) return null;

    const claims = readPart(body);
    const seconds = now.getTime() / 1000;
    if (claims.iss !== expected.issuer) {
      logger.warn('House login: the token is from another address than HOUSE_LOGIN_ISSUER', { issuer: claims.iss });
      return null;
    }
    if (![claims.aud].flat().includes(expected.audience)) return null;
    if (typeof claims.exp !== 'number' || claims.exp <= seconds) return null;
    if (claims.nbf !== undefined && !(claims.nbf <= seconds + 60)) return null;
    return typeof claims.email === 'string' && claims.email ? claims.email.toLowerCase() : null;
  } catch {
    return null; // Not a token
  }
}
