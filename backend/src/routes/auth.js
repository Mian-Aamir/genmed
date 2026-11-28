// Module 1 (Muhammad Aamir): registration, login, JWT, and /me.
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError } from '../errors.js';
import { requireAuth, signToken } from '../middleware/auth.js';
import { config } from '../config.js';
import { validateLogin, validateRegistration } from '../validation.js';
import { query } from '../db.js';

const MAX_REGISTRATIONS      = 10;
const REGISTRATION_WINDOW_MS = 10 * 60_000;
const MAX_FAILURES           = 5;
const LOCK_MS                = 30_000;

function createLoginThrottle(now = () => Date.now()) {
  const attempts = new Map();
  return {
    retryAfter(key) {
      const entry = attempts.get(key);
      if (!entry?.lockedUntil) return 0;
      const ms = entry.lockedUntil - now();
      if (ms <= 0) { attempts.delete(key); return 0; }
      return Math.ceil(ms / 1000);
    },
    fail(key) {
      const entry = attempts.get(key) || { failures: 0, lockedUntil: 0 };
      entry.failures += 1;
      if (entry.failures >= MAX_FAILURES) { entry.failures = 0; entry.lockedUntil = now() + LOCK_MS; }
      attempts.set(key, entry);
    },
    reset(key) { attempts.delete(key); },
  };
}

export function authRoutes({ now = () => Date.now(), bcryptRounds = config.bcryptRounds } = {}) {
  const router       = Router();
  const throttle     = createLoginThrottle(now);
  const registrations = new Map();

  // Compared against when the email is unknown, so both paths take similar time.
  // Cost 10 regardless of bcryptRounds so that the timing is production-like.
  const dummyHash = bcrypt.hashSync('genmed-timing-equaliser', 10);

  // POST /api/auth/register  { name, email, password }  ->  201 { ok, token, user }
  router.post('/register', async (req, res) => {
    // SECURITY: Limit account creation per client address.
    const recent = (registrations.get(req.ip) || [])
      .filter(time => now() - time < REGISTRATION_WINDOW_MS);
    if (recent.length >= MAX_REGISTRATIONS) {
      const err = new HttpError(429, 'Too many accounts created from this device. Please try again later.');
      err.retryAfter = Math.ceil((recent[0] + REGISTRATION_WINDOW_MS - now()) / 1000);
      throw err;
    }

    const { ok, errors, values } = validateRegistration(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);

    // SECURITY: Case-insensitive check using the lower(email) index.
    const { rows: existing } = await query(
      'SELECT 1 FROM users WHERE lower(email) = lower($1)', [values.email],
    );
    if (existing.length > 0) {
      throw new HttpError(409, 'An account with this email already exists. Please log in instead.', {
        email: 'This email is already registered.',
      });
    }

    // SECURITY: Hash before storing; plaintext password is never written anywhere.
    const hash = await bcrypt.hash(values.password, bcryptRounds);
    let id;
    try {
      // SECURITY: Public sign-up always creates a patient. The role is fixed in SQL and any
      // role field sent by the client is ignored. Doctors are only provisioned from .env at
      // startup (ensureDoctorAccount in db.js).
      const { rows } = await query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'patient') RETURNING id",
        [values.name, values.email, hash],
      );
      id = rows[0].id;
    } catch (error) {
      // Race condition: two simultaneous sign-ups for the same email, the unique index wins.
      if (error?.code === '23505') {
        throw new HttpError(409, 'An account with this email already exists. Please log in instead.', {
          email: 'This email is already registered.',
        });
      }
      throw error;
    }

    registrations.set(req.ip, [...recent, now()]);
    const user = { id, name: values.name, role: 'patient' };
    res.status(201).json({ ok: true, token: signToken(user), user, message: 'Account created.' });
  });

  // POST /api/auth/login  { email, password }  ->  { ok, token, user }
  router.post('/login', async (req, res) => {
    const { ok, values } = validateLogin(req.body);
    // Throttle key: email + IP so a lockout is per-email, per-device.
    const key  = `${ok ? values.email : ''}|${req.ip}`;
    const wait = throttle.retryAfter(key);
    if (wait) {
      const err = new HttpError(429, `Too many attempts. Try again in ${wait} seconds.`);
      err.retryAfter = wait;
      throw err;
    }

    // SECURITY: Parameterised query; email is bound as data, never concatenated into SQL.
    let account;
    if (ok) {
      const { rows } = await query(
        'SELECT id, name, role, password_hash FROM users WHERE lower(email) = lower($1)',
        [values.email],
      );
      account = rows[0];
    }
    // SECURITY: Always run bcrypt.compare so timing is the same for wrong passwords and
    // unknown emails, preventing user-enumeration via response time.
    const valid = await bcrypt.compare(
      ok ? values.password : '',
      account?.password_hash ?? dummyHash,
    );

    if (!ok || !account || !valid) {
      throttle.fail(key);
      // SECURITY: One generic message for unknown emails, wrong passwords and bad input.
      throw new HttpError(401, 'Invalid email or password.');
    }
    throttle.reset(key);
    res.json({
      ok:    true,
      token: signToken(account),
      user:  { id: account.id, name: account.name, role: account.role },
    });
  });

  // GET /api/auth/me  (any authenticated role)  ->  the user behind the token
  router.get('/me', requireAuth(), (req, res) => {
    const { id, name, role } = req.user;
    res.json({ ok: true, user: { id, name, role } });
  });

  return router;
}
