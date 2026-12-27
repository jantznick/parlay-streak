/** After signing in: the page that asked for it, or the dashboard */
export const returnTo = (location: { state: unknown }): string =>
  (location.state as { from?: string } | null)?.from ?? '/';
