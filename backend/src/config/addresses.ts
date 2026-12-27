/** The web address of the app, for links in emails. CORS_ORIGIN may list several; the first one is the app. */
export function appUrl(path: string): string {
  const base = process.env.FRONTEND_URL || (process.env.CORS_ORIGIN || '').split(',')[0].trim() || 'http://localhost:5173';
  return base.replace(/\/+$/, '') + path;
}
