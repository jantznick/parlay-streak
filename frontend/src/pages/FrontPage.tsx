import { useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { HAS_SITE, siteUrl } from '../config/addresses';

/**
 * Visitors who are not signed in belong on the website's front page (public/index.html). It is asked for as /home:
 * where the app and the website share an address, / is the app for anyone with a sign-in cookie, even an old one.
 */
export function FrontPage() {
  useEffect(() => {
    if (HAS_SITE) window.location.replace(siteUrl('/home'));
  }, []);
  return HAS_SITE ? null : <Navigate to="/login" />;
}
