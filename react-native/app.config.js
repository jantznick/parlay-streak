// Fills in the addresses when the phone app is built: EXPO_PUBLIC_SITE_URL (links that open the app) and
// EXPO_PUBLIC_API_URL. Everything else is in app.json. Without a site address only parlaystreak:// links open it.
module.exports = ({ config }) => {
  const siteUrl = (process.env.EXPO_PUBLIC_SITE_URL || '').replace(/\/+$/, '');
  const host = siteUrl ? new URL(siteUrl).host : null;
  const [filter] = config.android.intentFilters;
  return {
    ...config,
    ios: { ...config.ios, ...(host && { associatedDomains: [`applinks:${host}`] }) },
    android: {
      ...config.android,
      intentFilters: [
        {
          ...filter,
          autoVerify: Boolean(host),
          data: [...(host ? [{ scheme: 'https', host, pathPrefix: '/auth/verify' }] : []), ...filter.data],
        },
      ],
    },
    extra: {
      ...config.extra,
      siteUrl,
      ...(process.env.EXPO_PUBLIC_API_URL && { apiUrl: process.env.EXPO_PUBLIC_API_URL }),
    },
  };
};
