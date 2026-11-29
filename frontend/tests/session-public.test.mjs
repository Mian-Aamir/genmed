// Page refresh keeps the user signed in (server HttpOnly cookie), and medicine search is public.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = file => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
const code = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

test('on start-up the app restores the session from the server, and logout asks the server to clear it', async () => {
  const context = code(await read('context/AuthContext.jsx'));
  assert.match(context, /apiRequest\('\/auth\/session', \{ method: 'POST', headers: CLIENT_HEADERS \}\)/);
  assert.match(context, /apiRequest\('\/auth\/logout', \{ method: 'POST', headers: CLIENT_HEADERS \}\)/);
  assert.match(context, /'X-GenMed-Client': 'web'/);
  // The token is still never written to browser storage or a JavaScript cookie.
  assert.doesNotMatch(context, /(localStorage|sessionStorage)\.setItem|document\.cookie/);
});

test('protected pages wait for the session check instead of redirecting to login on refresh', async () => {
  const guard = code(await read('components/ProtectedRoute.jsx'));
  const waitAt = guard.indexOf('if (!ready)');
  const redirectAt = guard.indexOf('<Navigate to="/login"');
  assert.ok(waitAt > 0 && redirectAt > waitAt, 'the ready check comes before the login redirect');
});

test('API calls send cookies only to the same origin', async () => {
  assert.match(code(await read('services/api.js')), /credentials: 'same-origin'/);
});

test('the one medicine search is a public route (no login needed); everything else is protected', async () => {
  const app = code(await read('App.jsx'));
  assert.match(app, /<Route path="\/search" element=\{<Search \/>\} \/>/);
  // Everything else stays protected (including "Ask the doctor").
  for (const path of ['/patient', '/doctor', '/ask-doctor', '/company', '/admin']) {
    const block = app.slice(app.indexOf(`path="${path}"`), app.indexOf('/>', app.indexOf(`path="${path}"`) + 60) + 80);
    assert.match(block, /ProtectedRoute/, path);
  }
  const navbar = code(await read('components/Navbar.jsx'));
  assert.match(navbar, /\(!user \|\| user\.role === 'patient'\) && \(\s*<NavLink to="\/search"/);
});
