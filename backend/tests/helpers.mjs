import {
  overridePool, closePool, query,
  initSchema, seedMedicines, seedTestData, ensureDoctorAccount,
  TEST_ACCOUNTS,
} from '../src/db.js';
import { createApp } from '../src/app.js';

const credentials = ({ email, password }) => ({ email, password });
export const PATIENT      = credentials(TEST_ACCOUNTS.patient);
export const OTHER_PATIENT = credentials(TEST_ACCOUNTS.otherPatient);
export const DOCTOR       = credentials(TEST_ACCOUNTS.doctor);
export const PATIENT_NAME = TEST_ACCOUNTS.patient.name;

/**
 * Starts the real Express app connected to TEST_DATABASE_URL.
 *
 * resetDb (default true):
 *   Wipes and re-seeds the test database. Set to false for inner servers
 *   created within individual tests that share the outer server's DB state.
 *
 * poolOwner (default true):
 *   When true, close() also drains the pg pool. Inner servers set this to
 *   false so they don't pull the pool out from under the outer server.
 */
export async function startServer({
  sampleData = true,
  resetDb    = true,
  poolOwner  = true,
  env        = {},
  ...options
} = {}) {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    throw new Error('TEST_DATABASE_URL is not set. Add it to backend/.env');
  }

  overridePool(testUrl);

  if (resetDb) {
    await query('DROP SCHEMA public CASCADE');
    await query('CREATE SCHEMA public');
    await initSchema();
    await seedMedicines();
    if (sampleData) await seedTestData(4); // cost-4 bcrypt so tests run fast
  }

  if (env.DOCTOR_EMAIL) {
    await ensureDoctorAccount(env, 4);
  }

  const app    = createApp({ bcryptRounds: 4, ...options });
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { token, body, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token            ? { Authorization: `Bearer ${token}` }   : {}),
        ...headers,
      },
      body: body === undefined ? undefined
          : typeof body === 'string' ? body
          : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, headers: response.headers };
  }

  async function login(account) {
    const res = await call('POST', '/api/auth/login', { body: account });
    if (res.status !== 200) {
      throw new Error(`login failed: ${res.status} ${JSON.stringify(res.data)}`);
    }
    return res.data.token;
  }

  return {
    query,  // exposed so tests can run direct DB assertions
    call,
    login,
    close: async () => {
      await new Promise(resolve => server.close(resolve));
      if (poolOwner) await closePool();
    },
  };
}
