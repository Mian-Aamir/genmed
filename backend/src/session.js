// Session cookie: keeps a user signed in across a page refresh.
//
// SECURITY design (explain in the presentation):
//  - The JWT is put in an HttpOnly cookie, so JavaScript (and therefore an XSS payload) can never
//    read it. The browser keeps nothing in localStorage/sessionStorage.
//  - SameSite=Strict: the browser never sends the cookie with requests started by another site.
//  - Path=/api/auth: the cookie is sent ONLY to the session/logout endpoints below. Every other
//    API still requires the "Authorization: Bearer" header, so the cookie alone can never call an
//    API (no CSRF on data endpoints).
//  - The two cookie endpoints also require a custom X-GenMed-Client header, which a cross-site
//    form or image cannot send (a cross-site fetch with it would need a CORS pre-flight that the
//    server refuses for other origins).
//  - Secure flag in production (HTTPS). Lifetime = the JWT lifetime (1 hour); not extended.
const COOKIE = 'genmed_session';
const MAX_AGE_SECONDS = 60 * 60;
export const CLIENT_HEADER = 'x-genmed-client';

function cookieAttributes(maxAge) {
  return [
    `Path=/api/auth`, 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`,
    ...(process.env.NODE_ENV === 'production' ? ['Secure'] : []),
  ].join('; ');
}

export function setSessionCookie(res, token) {
  res.append('Set-Cookie', `${COOKIE}=${token}; ${cookieAttributes(MAX_AGE_SECONDS)}`);
}

export function clearSessionCookie(res) {
  res.append('Set-Cookie', `${COOKIE}=; ${cookieAttributes(0)}`);
}

/** Reads the session token from the Cookie header (JWT characters only, else null). */
export function readSessionCookie(req) {
  const header = req.get('cookie') || '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) {
      const value = rest.join('=');
      return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) ? value : null;
    }
  }
  return null;
}

/** True when the request carries the custom header only our own frontend sends. */
export function hasClientHeader(req) {
  return req.get(CLIENT_HEADER) === 'web';
}
