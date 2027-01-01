/**
 * Slows down guessing passwords and sending mails: per account (the email address given) and per internet address.
 * Two separate counts each, so neither one address trying many accounts nor many addresses trying one gets far.
 *
 * Counted in memory: a restart starts again at 0, and a second server would count for itself.
 */
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, MemoryStore, rateLimit } from 'express-rate-limit';

const MINUTE = 60_000;

const WRONG_PASSWORD = 'Too many wrong passwords. Wait {wait} and try again, or use a magic link or "Forgot password".';
const TOO_MANY_TRIES = 'Too many tries from your connection. Wait {wait} and try again.';
const TOO_MANY_MAILS = 'Too many emails asked for. Check your inbox and spam folder, or try again in {wait}.';

/** Same form as the address is saved in, so capitals and spaces do not give extra tries */
const givenEmail = (req: Request) => `email:${typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''}`;
const signedIn = (req: Request) => `user:${req.session.userId}`;
const connection = (req: Request) => `ip:${ipKeyGenerator(req.ip ?? '')}`;

const inWords = (ms: number) => {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  if (minutes === 1) return '1 minute';
  return minutes < 120 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
};

interface Limit {
  key: (req: Request) => string;
  max: number;
  minutes: number;
  message: string;
  /** Only answers with one of these count; without it, every request does */
  countOnly?: (status: number) => boolean;
}

const stores: MemoryStore[] = [];

/** For tests, which sign the same player up again and again */
export const clearCounts = () => stores.forEach((store) => store.resetAll());

function limit({ key, max, minutes, message, countOnly }: Limit): RequestHandler {
  const store = new MemoryStore();
  stores.push(store);
  return rateLimit({
    store,
    windowMs: minutes * MINUTE,
    limit: max,
    keyGenerator: key,
    standardHeaders: true,
    legacyHeaders: false,
    // A request counts at once and is taken back after the answer, so many at the same moment do not slip through
    ...(countOnly ? { skipSuccessfulRequests: true, requestWasSuccessful: (_req, res) => !countOnly(res.statusCode) } : {}),
    validate: { xForwardedForHeader: false }, // app.ts decides when a proxy is trusted
    handler: (req, res) => {
      const resetTime: Date | undefined = (req as any).rateLimit?.resetTime;
      const wait = inWords(resetTime ? resetTime.getTime() - Date.now() : minutes * MINUTE);
      res.status(429).json({ success: false, error: { message: message.replace('{wait}', wait), code: 'TOO_MANY_REQUESTS' } });
    },
  });
}

const wrong = (status: number) => status === 400 || status === 401;
const sent = (status: number) => status < 400;

/** 5 wrong passwords for an account, 20 from one connection, in 15 minutes. Right ones do not count. */
export const limitSignIn = [
  limit({ key: connection, max: 20, minutes: 15, message: TOO_MANY_TRIES, countOnly: wrong }),
  limit({ key: givenEmail, max: 5, minutes: 15, message: WRONG_PASSWORD, countOnly: wrong }),
];

/** Changing a password asks for the old one, which could be guessed too */
export const limitPasswordChange = limit({ key: signedIn, max: 5, minutes: 15, message: WRONG_PASSWORD, countOnly: wrong });

const mailsFromConnection = limit({ key: connection, max: 20, minutes: 60, message: TOO_MANY_TRIES });
const mailsTo = (key: Limit['key']) => [
  limit({ key, max: 5, minutes: 60, message: TOO_MANY_MAILS, countOnly: sent }),
  limit({ key, max: 10, minutes: 24 * 60, message: TOO_MANY_MAILS, countOnly: sent }),
];

const mailsToGiven = mailsTo(givenEmail);

/** Sign-up, magic links and forgotten passwords share one count: 5 mails an hour and 10 a day to an address */
export const limitMails = [mailsFromConnection, ...mailsToGiven];

/** Mails a signed-in player asks for. A new address is counted for its receiver too. */
const mailsBySelf = mailsTo(signedIn);
export const limitResend = [mailsFromConnection, ...mailsBySelf];
export const limitNewEmail = [mailsFromConnection, ...mailsToGiven, ...mailsBySelf];
