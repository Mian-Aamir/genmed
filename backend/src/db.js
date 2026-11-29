import pg from 'pg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { sampleMedicines } from './seed/medicines.js';
import { checkPasswordPolicy, validateRegistration } from './validation.js';

const { Pool } = pg;

// ---------------------------------------------------------------------------
// Pool singleton – lazy, so the URL is read after dotenv has loaded.
// Tests call overridePool() to redirect to TEST_DATABASE_URL before any query runs.
// ---------------------------------------------------------------------------
let _pool = null;

// SECURITY / AVAILABILITY: pg emits 'error' on the Pool when an *idle* client loses its
// connection (PostgreSQL restarted, network drop, idle timeout). An EventEmitter 'error'
// with no listener throws and kills the whole Node process, dropping every open HTTP
// connection. Log a short message (no connection string) and let the pool reconnect.
export function handlePoolError(error) {
  console.error('[genmed-api] PostgreSQL idle client error:', error?.code || error?.message || 'unknown');
}

function createPool(connectionString) {
  const pool = new Pool({
    connectionString,
    ...(process.env.DATABASE_SSL === 'true' && { ssl: { rejectUnauthorized: false } }),
  });
  pool.on('error', handlePoolError);
  return pool;
}

function getPool() {
  if (!_pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and configure it.');
    _pool = createPool(url);
  }
  return _pool;
}

/** Replace the pool (used by tests to point at TEST_DATABASE_URL). */
export function overridePool(connectionString) {
  if (_pool) _pool.end().catch(() => {}); // best-effort close of old pool
  _pool = createPool(connectionString);
}

/** The live pool (exposed for tests). */
export const currentPool = () => getPool();

/** Run a single parameterised query. */
export function query(text, params) {
  return getPool().query(text, params);
}

/** Run fn(client) inside a BEGIN / COMMIT / ROLLBACK transaction. */
export async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Drain and close the pool (call at process exit or after each test file). */
export async function closePool() {
  if (_pool) {
    const p = _pool;
    _pool = null;
    await p.end();
  }
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
const schemaPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'database', 'schema.sql',
);

/** Apply database/schema.sql to the current database. Safe to run more than once. */
export async function initSchema() {
  await query(readFileSync(schemaPath, 'utf8'));
}

// ---------------------------------------------------------------------------
// Seed helpers
// ---------------------------------------------------------------------------

/** Insert medicine catalogue rows idempotently, then advance the identity sequence. */
export async function seedMedicines() {
  for (const m of sampleMedicines) {
    await query(
      `INSERT INTO medicines (id, brand, formula, strength, form, manufacturer, pack, price)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT DO NOTHING`,
      [m.id, m.brand, m.formula, m.strength, m.form, m.manufacturer, m.pack, m.price],
    );
  }
  // Fix the identity sequence so future auto-generated ids don't collide.
  await query(
    `SELECT setval(pg_get_serial_sequence('medicines','id'),
       COALESCE((SELECT MAX(id) FROM medicines), 0), true)`,
  );
}

// TEST_ACCOUNTS: fictional credentials used only by the automated test suite.
// A production database starts empty; people create their own accounts on the Register page.
export const TEST_ACCOUNTS = Object.freeze({
  patient:      { name: 'Ali Khan',      email: 'patient@example.com',       password: 'PatientPass1',  role: 'patient' },
  otherPatient: { name: 'Zara Ahmed',    email: 'other.patient@example.com', password: 'OtherPatient1', role: 'patient' },
  doctor:       { name: 'Dr Sara Malik', email: 'doctor@example.com',        password: 'DoctorPass1',   role: 'doctor'  },
});

/** Seed test accounts and sample records. No-op if any users already exist. */
export async function seedTestData(bcryptRounds = config.bcryptRounds) {
  const { rows } = await query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n > 0) return;

  await withTransaction(async (client) => {
    const ids = {};
    for (const [key, user] of Object.entries(TEST_ACCOUNTS)) {
      if (checkPasswordPolicy(user.password)) {
        throw new Error(`Test account "${key}" breaks the password policy`);
      }
      const { rows: r } = await client.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id",
        [user.name, user.email, await bcrypt.hash(user.password, bcryptRounds), user.role],
      );
      ids[key] = r[0].id;
    }

    await client.query(
      'INSERT INTO review_requests (patient_id, medicine_id, internal_note) VALUES ($1,$2,$3)',
      [ids.patient, 1, 'Intake: confirm formulation before discussing options.'],
    );
    await client.query(
      'INSERT INTO review_requests (patient_id, medicine_id, internal_note) VALUES ($1,$2,$3)',
      [ids.otherPatient, 8, 'Second patient record for ownership testing.'],
    );

    for (const [owner, medicine, category, qty, notes, status, date] of [
      [ids.patient,      'Paracetamol', 'Painkiller',   1, '',                               'Delivered', '2026-10-01'],
      [ids.patient,      'Omeprazole',  'Stomach/Acid', 2, '',                               'Approved',  '2026-10-02'],
      [ids.patient,      'Cetirizine',  'Allergy',      1, '',                               'Dispatched','2026-10-03'],
      [ids.otherPatient, 'Amoxicillin', 'Antibiotic',   1, 'Record owned by another patient.','Pending',  '2026-10-04'],
    ]) {
      await client.query(
        `INSERT INTO medicine_requests
           (owner_id, medicine, category, quantity, notes, status, request_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [owner, medicine, category, qty, notes, status, date],
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Doctor provisioning
// ---------------------------------------------------------------------------

/**
 * Creates the doctor account from DOCTOR_* env vars if it does not exist yet.
 * Public sign-up only creates patients; this is how a doctor is provisioned.
 */
export async function ensureDoctorAccount(env = process.env, rounds = config.bcryptRounds) {
  const { DOCTOR_NAME: name = 'Doctor', DOCTOR_EMAIL: email, DOCTOR_PASSWORD: password } = env;
  if (!email || !password) return { created: false, reason: 'not-configured' };

  const { ok, errors, values } = validateRegistration({ name, email, password });
  if (!ok) throw new Error(`Invalid doctor account in .env: ${Object.values(errors).join(' ')}`);

  const { rows } = await query(
    'SELECT 1 FROM users WHERE lower(email) = lower($1)', [values.email],
  );
  if (rows.length > 0) return { created: false, reason: 'exists' };

  // GenMed has exactly ONE doctor, who reviews every patient request (like an administrator).
  // If a doctor with a different email already exists, do not create a second one.
  const { rows: doctors } = await query("SELECT 1 FROM users WHERE role = 'doctor' LIMIT 1");
  if (doctors.length > 0) return { created: false, reason: 'another-doctor-exists' };

  // SECURITY: Hash before storing; the plaintext password is never written anywhere.
  await query(
    "INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'doctor')",
    [values.name, values.email, await bcrypt.hash(values.password, rounds)],
  );
  return { created: true, email: values.email };
}

// ---------------------------------------------------------------------------
// Admin provisioning (Admin module). Run with:  npm run admin:create
// ---------------------------------------------------------------------------

/**
 * Creates the admin account from ADMIN_NAME / ADMIN_EMAIL / ADMIN_PASSWORD (in .env).
 * SECURITY: no password is written in the code; it is read from the environment, checked
 * against the password policy and stored only as a bcrypt hash. The admin can never be
 * created through the website.
 */
export async function ensureAdminAccount(env = process.env, rounds = config.bcryptRounds) {
  const { ADMIN_NAME: name = 'GenMed Admin', ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = env;
  if (!email || !password) return { created: false, reason: 'not-configured' };
  const { ok, errors, values } = validateRegistration({ name, email, password });
  if (!ok) throw new Error(`Invalid admin account in .env: ${Object.values(errors).join(' ')}`);

  const { rows } = await query('SELECT role FROM users WHERE lower(email) = lower($1)', [values.email]);
  if (rows.length && rows[0].role === 'admin') return { created: false, reason: 'exists', email: values.email };
  if (rows.length) throw new Error('ADMIN_EMAIL already belongs to a non-admin account. Choose another email.');

  await query(
    "INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'admin')",
    [values.name, values.email, await bcrypt.hash(values.password, rounds)],
  );
  return { created: true, email: values.email };
}
