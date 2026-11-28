// Regression tests: the API must never crash or drop the connection on bad input or
// database connection errors; it always answers with a safe JSON error.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';
import { currentPool } from '../src/db.js';

let api;
before(async () => { api = await startServer({ sampleData: false }); });
after(() => api.close());

test('REGRESSION: an idle PostgreSQL client error does not crash the server', async () => {
  // pg emits 'error' on the Pool when PostgreSQL drops an idle connection. Without a
  // listener, EventEmitter throws and Node exits, closing every open HTTP connection.
  const pool = currentPool();
  assert.ok(pool.listenerCount('error') > 0, 'pool has an error listener');

  const originalError = console.error;
  console.error = () => {}; // keep test output clean; the handler only logs
  try {
    const simulated = Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
    assert.doesNotThrow(() => pool.emit('error', simulated));
  } finally {
    console.error = originalError;
  }

  // The same server keeps answering.
  const health = await api.call('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.database, 'connected');
});

test('REGRESSION: malformed register bodies get a safe JSON 4xx and the server stays up', async () => {
  const bodies = [
    '{bad json',
    'null',
    '[1,2]',
    '"just a string"',
    '{"__proto__":{"role":"doctor"}}',
    '{"constructor":{"prototype":{"role":"doctor"}}}',
    '{"name":["A"],"email":{"x":1},"password":12345678,"role":"doctor"}',
    `{"name":"${'a'.repeat(20_000)}"}`,
  ];
  for (const body of bodies) {
    const res = await api.call('POST', '/api/auth/register', { body });
    assert.ok(res.status >= 400 && res.status < 500, `${body.slice(0, 40)} -> ${res.status}`);
    assert.equal(typeof res.data, 'object', 'JSON response');
    assert.equal(res.data.ok, false);
    const text = JSON.stringify(res.data);
    assert.doesNotMatch(text, /at .+\.js|stack|SELECT|INSERT|syntax error/i, 'no stack trace or SQL details');
  }
  const { rows: [{ n }] } = await api.query('SELECT COUNT(*)::int AS n FROM users');
  assert.equal(n, 0, 'no account was created');
  assert.equal(({}).role, undefined, 'Object.prototype was not polluted');

  const health = await api.call('GET', '/api/health');
  assert.equal(health.status, 200);
});
