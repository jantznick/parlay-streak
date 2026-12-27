/**
 * Where the parts of Parlay Streak live. Set when the site is built (VITE_API_URL, VITE_SITE_URL), never
 * written into a page: see env.example. Left empty, links stay on the address the app itself is served from.
 */
export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

const SITE_URL = (import.meta.env.VITE_SITE_URL || '').replace(/\/+$/, '');

/** False in a build without a website, such as local development */
export const HAS_SITE = SITE_URL !== '';

/** A page of the website (legal, company), for example siteUrl('/legal/terms'). */
export const siteUrl = (path: string) => `${SITE_URL}${path}`;
