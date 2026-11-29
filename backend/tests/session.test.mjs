// Session restore after a page refresh: HttpOnly cookie + /api/auth/session and /logout.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PATIENT, startServer } from './helpers.mjs';

let api;
before(async () => { api = await startServer(); });
after(() => api.close());

const WEB = { 'X-GenMed-Client': 'web' };
const cookieFrom = res => (res.headers.get('set-cookie') || '').split(';')[0];

test('login sets an HttpOnly, SameSite=Strict session cookie limited to /api/auth', async () => {
  const res = await api.call('POST', '/api/auth/login', { body: PATIENT });
  assert.equal(res.status, 200);
  const header = res.headers.get('set-cookie');
  assert.match(header, /^genmed_session=[\w-]+\.[\w-]+\.[\w-]+;/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.match(header, /Path=\/api\/auth/);
  assert.match(header, /Max-Age=3600/);
});

test('after a refresh, the cookie restores the same user (no password needed)', async () => {
  const login = await api.call('POST', '/api/auth/login', { body: PATIENT });
  const restored = await api.call('POST', '/api/auth/session', { headers: { ...WEB, Cookie: cookieFrom(login) } });
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.data.user, login.data.user);
  // The restored token works for normal Bearer API calls.
  const me = await api.call('GET', '/api/auth/me', { token: restored.data.token });
  assert.equal(me.status, 200);
});

test('session restore is refused without the cookie, with a forged cookie, or without the client header', async () => {
  assert.equal((await api.call('POST', '/api/auth/session', { headers: WEB })).status, 401);
  const forged = await api.call('POST', '/api/auth/session', { headers: { ...WEB, Cookie: 'genmed_session=aaa.bbb.ccc' } });
  assert.equal(forged.status, 401);
  assert.match(forged.headers.get('set-cookie') || '', /Max-Age=0/, 'a bad cookie is cleared');
  const login = await api.call('POST', '/api/auth/login', { body: PATIENT });
  // A cross-site request cannot add the custom header: refused even with a valid cookie.
  assert.equal((await api.call('POST', '/api/auth/session', { headers: { Cookie: cookieFrom(login) } })).status, 403);
});

test('the cookie alone cannot call data APIs (no CSRF): they still need the Bearer header', async () => {
  const login = await api.call('POST', '/api/auth/login', { body: PATIENT });
  const cookie = cookieFrom(login);
  for (const [method, path] of [['GET', '/api/reviews'], ['POST', '/api/reviews'], ['GET', '/api/requests']]) {
    const res = await api.call(method, path, { headers: { ...WEB, Cookie: cookie }, body: method === 'POST' ? { medicineId: 2 } : undefined });
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test('logout clears the cookie; a pending pharma company cannot restore a session', async () => {
  const out = await api.call('POST', '/api/auth/logout', { headers: WEB });
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie'), /^genmed_session=;.*Max-Age=0/);
  assert.equal((await api.call('POST', '/api/auth/logout')).status, 403, 'client header required');

  // Pending companies never get a cookie at login (403, no token).
  await api.call('POST', '/api/auth/register/company', { body: {
    companyName: 'Session Pharma Ltd', contactName: 'Usman Ali', email: 'session.company@example.com', phone: '0300-1234567',
    address: 'Shop 1, Main Road', city: 'Peshawar', licenseNumber: 'DL-SESSION-01', password: 'Medic9Store2026',
  } });
  const blocked = await api.call('POST', '/api/auth/login', { body: { email: 'session.company@example.com', password: 'Medic9Store2026' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get('set-cookie'), null);
});
