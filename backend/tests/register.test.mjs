// Registration: anyone can create a patient account and log in with it.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { startServer } from './helpers.mjs';

let api;
before(async () => { api = await startServer({ sampleData: false }); });
after(() => api.close());

const newUser = { name: '  Hamza   Tariq ', email: ' Hamza.Tariq@Example.com ', password: 'Hamza2026Secure' };

test('a fresh database has no accounts or sample records, only the medicine catalogue', async () => {
  const { rows: [{ n: users    }] } = await api.query('SELECT COUNT(*)::int AS n FROM users');
  const { rows: [{ n: requests }] } = await api.query('SELECT COUNT(*)::int AS n FROM medicine_requests');
  const { rows: [{ n: reviews  }] } = await api.query('SELECT COUNT(*)::int AS n FROM review_requests');
  const { rows: [{ n: meds     }] } = await api.query('SELECT COUNT(*)::int AS n FROM medicines');
  assert.equal(users,    0);
  assert.equal(requests, 0);
  assert.equal(reviews,  0);
  assert.ok(meds > 0);
});

test('register creates a patient with a bcrypt hash and logs them in', async () => {
  const res = await api.call('POST', '/api/auth/register', { body: newUser });
  assert.equal(res.status, 201);
  assert.deepEqual({ name: res.data.user.name, role: res.data.user.role }, { name: 'Hamza Tariq', role: 'patient' });
  assert.equal(jwt.decode(res.data.token).role, 'patient');

  const { rows: [row] } = await api.query(
    'SELECT name, email, role, password_hash FROM users WHERE id = $1', [res.data.user.id],
  );
  assert.equal(row.email, 'hamza.tariq@example.com');
  assert.equal(row.role, 'patient');
  assert.match(row.password_hash, /^\$2[aby]\$/);
  assert.equal(row.password_hash.includes(newUser.password), false);

  const me = await api.call('GET', '/api/auth/me', { token: res.data.token });
  assert.equal(me.status, 200);
});

test('the new account can log in later and use patient features', async () => {
  const login = await api.call('POST', '/api/auth/login', { body: { email: 'HAMZA.TARIQ@example.com', password: newUser.password } });
  assert.equal(login.status, 200);
  const created = await api.call('POST', '/api/requests', {
    token: login.data.token, body: { medicine: 'Panadol 500mg', category: 'Painkiller', quantity: '1', notes: '' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.request.patientName, 'Hamza Tariq');
  const list = await api.call('GET', '/api/requests', { token: login.data.token });
  assert.deepEqual(list.data.requests.map(r => r.id), [created.data.request.id]);
});

test('duplicate email (any letter case) is rejected with 409', async () => {
  const res = await api.call('POST', '/api/auth/register', { body: { ...newUser, email: 'HAMZA.tariq@EXAMPLE.com' } });
  assert.equal(res.status, 409);
  assert.ok(res.data.errors.email);
  const { rows: [{ n }] } = await api.query('SELECT COUNT(*)::int AS n FROM users');
  assert.equal(n, 1);
});

test('SECURITY: only patient or doctor roles are accepted; unknown role values are rejected', async () => {
  // Valid role: doctor
  const docRes = await api.call('POST', '/api/auth/register', {
    body: { name: 'Dr Mia Patel', email: 'mia@example.com', password: 'SecurePass2026', role: 'doctor' },
  });
  assert.equal(docRes.status, 201);
  assert.equal(docRes.data.user.role, 'doctor');
  const { rows: [dr] } = await api.query("SELECT role FROM users WHERE lower(email) = lower('mia@example.com')");
  assert.equal(dr.role, 'doctor');

  // Valid role: patient
  const patRes = await api.call('POST', '/api/auth/register', {
    body: { name: 'Ali Raza', email: 'aliraza@example.com', password: 'SecurePass2026', role: 'patient' },
  });
  assert.equal(patRes.status, 201);
  assert.equal(patRes.data.user.role, 'patient');

  // No role field → defaults to patient
  const defRes = await api.call('POST', '/api/auth/register', {
    body: { name: 'Zain Farooq', email: 'zainfarooq@example.com', password: 'SecurePass2026' },
  });
  assert.equal(defRes.status, 201);
  assert.equal(defRes.data.user.role, 'patient');

  // Unknown/invalid roles are rejected with 400 — including null, numbers and empty string.
  // Only an *absent* role field (undefined) defaults to 'patient'.
  const invalidRoles = ['admin', 'superuser', 'isAdmin', '', 123, null];
  for (let i = 0; i < invalidRoles.length; i += 1) {
    const role = invalidRoles[i];
    const res = await api.call('POST', '/api/auth/register', {
      body: { name: 'Mallory Test', email: `badrole${i}@example.com`, password: 'SecurePass2026', role },
    });
    assert.equal(res.status, 400, `role=${JSON.stringify(role)} should be rejected`);
  }

  // Doctor accounts have the right permissions after login
  const doctorToken = docRes.data.token;
  const decide = await api.call('PATCH', '/api/reviews/1', { token: doctorToken, body: { decision: 'reviewed', note: 'x' } });
  // 404 is acceptable here (no pending review in this suite with sampleData:false)
  assert.ok([200, 404].includes(decide.status), `expected 200 or 404, got ${decide.status}`);
});

test('server-side validation of name, email and password policy', async () => {
  const cases = [
    [{}, ['name', 'email', 'password']],
    [{ ...newUser, name: '  ', email: 'a@b.co' }, ['name']],
    [{ ...newUser, name: 'Al', email: 'a@b.co' }, ['name']],
    [{ ...newUser, name: '<script>alert(1)</script>', email: 'a@b.co' }, ['name']],
    [{ ...newUser, name: 'x'.repeat(81), email: 'a@b.co' }, ['name']],
    [{ ...newUser, email: 'not-an-email' }, ['email']],
    [{ ...newUser, email: 'a@b.co', password: 'short1A' }, ['password']],
    [{ ...newUser, email: 'a@b.co', password: 'alllowercase123' }, ['password']],
    [{ ...newUser, email: 'a@b.co', password: 'NoNumbersHere' }, ['password']],
    [{ ...newUser, email: 'a@b.co', password: `Aa1${'x'.repeat(126)}` }, ['password']],
    [{ ...newUser, email: 'ayesha@b.co', password: 'Ayesha12345' }, ['password']],
  ];
  for (const [body, fields] of cases) {
    const res = await api.call('POST', '/api/auth/register', { body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 70));
    assert.deepEqual(Object.keys(res.data.errors).sort(), fields.sort(), JSON.stringify(body).slice(0, 70));
  }
  // Names in other scripts and with common punctuation are accepted.
  const urdu = await api.call('POST', '/api/auth/register', { body: { name: "علی O'Brien-Khan", email: 'urdu@example.com', password: 'Lahore2026Name' } });
  assert.equal(urdu.status, 201);
});

test('SQL injection in registration fields is rejected or stored as plain text', async () => {
  const res = await api.call('POST', '/api/auth/register', {
    body: { name: "Robert'); DROP TABLE users;--", email: 'bobby@example.com', password: 'Bobby2026Tables' },
  });
  assert.equal(res.status, 400);
  const { rows: [{ n }] } = await api.query('SELECT COUNT(*)::int AS n FROM users');
  assert.ok(n >= 1, 'users table still exists');
});

test('account creation is rate limited per client address', async () => {
  // resetDb:false — bulk emails don't conflict with existing accounts;
  // poolOwner:false — outer api owns the pool.
  const local = await startServer({ sampleData: false, resetDb: false, poolOwner: false });
  try {
    let last;
    for (let i = 0; i < 11; i += 1) {
      last = await local.call('POST', '/api/auth/register', {
        body: { name: 'Bulk User', email: `bulk${i}@example.com`, password: 'BulkUser2026' },
      });
    }
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
  } finally {
    await local.close();
  }
});

test('the doctor account is created from .env settings, not from sign-up', async () => {
  // resetDb:false — builds on the existing DB; ensureDoctorAccount runs for the env provided.
  const local = await startServer({
    sampleData: false,
    resetDb:    false,
    poolOwner:  false,
    env: { DOCTOR_NAME: 'Dr Ayesha Raza', DOCTOR_EMAIL: 'Doctor@GenMed.local', DOCTOR_PASSWORD: 'Clinic2026Secure' },
  });
  try {
    const { rows: [row] } = await local.query(
      'SELECT name, role, password_hash FROM users WHERE lower(email) = lower($1)',
      ['doctor@genmed.local'],
    );
    assert.equal(row.role, 'doctor');
    assert.match(row.password_hash, /^\$2[aby]\$/);
    const login = await local.call('POST', '/api/auth/login', { body: { email: 'doctor@genmed.local', password: 'Clinic2026Secure' } });
    assert.equal(login.data.user.role, 'doctor');
  } finally {
    await local.close();
  }
});
