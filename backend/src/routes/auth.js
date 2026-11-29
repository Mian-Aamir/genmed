// Module 1 (Muhammad Aamir): registration, login, JWT, and /me.
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError } from '../errors.js';
import { COMPANY_STATUS_MESSAGES, requireAuth, signToken, userFromToken } from '../middleware/auth.js';
import { clearSessionCookie, hasClientHeader, readSessionCookie, setSessionCookie } from '../session.js';
import { config } from '../config.js';
import { validateCompanyRegistration, validateLogin, validateRegistration } from '../validation.js';
import { query, withTransaction } from '../db.js';
import { audit } from '../audit.js';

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

  // SECURITY: Limit account creation per client address (shared by both sign-up endpoints).
  function checkRegistrationLimit(req) {
    const recent = (registrations.get(req.ip) || [])
      .filter(time => now() - time < REGISTRATION_WINDOW_MS);
    if (recent.length >= MAX_REGISTRATIONS) {
      const err = new HttpError(429, 'Too many accounts created from this device. Please try again later.');
      err.retryAfter = Math.ceil((recent[0] + REGISTRATION_WINDOW_MS - now()) / 1000);
      throw err;
    }
    return recent;
  }
  const duplicateEmail = () => new HttpError(409, 'An account with this email already exists. Please log in instead.', {
    email: 'This email is already registered.',
  });

  // POST /api/auth/register/company  { companyName, contactName, email, phone, address, city,
  // licenseNumber, password }  ->  201 { ok, status: 'pending', message }   (no token)
  // SECURITY: The role is fixed to 'company' and the status to 'pending' in SQL. Doctor and
  // admin can never be created here; any role/status field in the body is never read.
  router.post('/register/company', async (req, res) => {
    const recent = checkRegistrationLimit(req);
    const { ok, errors, values } = validateCompanyRegistration(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);

    const hash = await bcrypt.hash(values.password, bcryptRounds);
    let userId;
    try {
      userId = await withTransaction(async (client) => {
        const { rows: [user] } = await client.query(
          "INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'company') RETURNING id",
          [values.contactName, values.email, hash],
        );
        await client.query(
          `INSERT INTO companies (user_id, company_name, phone, address, city, license_number, status)
           VALUES ($1,$2,$3,$4,$5,$6,'pending')`,
          [user.id, values.companyName, values.phone, values.address, values.city, values.licenseNumber],
        );
        return user.id;
      });
    } catch (error) {
      if (error?.code === '23505' && /license/.test(error.constraint || '')) {
        throw new HttpError(409, 'This licence number is already registered.', { licenseNumber: 'This licence number is already registered.' });
      }
      if (error?.code === '23505') throw duplicateEmail();
      throw error;
    }
    registrations.set(req.ip, [...recent, now()]);
    await audit(req, 'register.company', {
      actor: { id: userId, email: values.email, role: 'company' }, targetType: 'user', targetId: userId,
    });
    res.status(201).json({ ok: true, status: 'pending', message: COMPANY_STATUS_MESSAGES.pending });
  });

  // POST /api/auth/register  { name, email, password }  ->  201 { ok, token, user }
  router.post('/register', async (req, res) => {
    const recent = checkRegistrationLimit(req);

    const { ok, errors, values } = validateRegistration(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);

    // SECURITY: Case-insensitive check using the lower(email) index.
    const { rows: existing } = await query(
      'SELECT 1 FROM users WHERE lower(email) = lower($1)', [values.email],
    );
    if (existing.length > 0) throw duplicateEmail();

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
    await audit(req, 'register.patient', { actor: { id, email: values.email, role: 'patient' }, targetType: 'user', targetId: id });
    const user = { id, name: values.name, role: 'patient' };
    const token = signToken(user);
    setSessionCookie(res, token);
    res.status(201).json({ ok: true, token, user, message: 'Account created.' });
  });

  // POST /api/auth/login  { email, password }  ->  { ok, token, user }
  router.post('/login', async (req, res) => {
    const { ok, values } = validateLogin(req.body);
    // Throttle key: email + IP so a lockout is per-email, per-device.
    const key  = `${ok ? values.email : ''}|${req.ip}`;
    const wait = throttle.retryAfter(key);
    const attempted = { email: ok ? values.email : '' };
    if (wait) {
      await audit(req, 'login.locked', { actor: attempted });
      const err = new HttpError(429, `Too many attempts. Try again in ${wait} seconds.`);
      err.retryAfter = wait;
      throw err;
    }

    // SECURITY: Parameterised query; email is bound as data, never concatenated into SQL.
    let account;
    if (ok) {
      const { rows } = await query(
        `SELECT u.id, u.name, u.email, u.role, u.password_hash, c.status AS company_status, c.rejection_reason
         FROM users u LEFT JOIN companies c ON c.user_id = u.id
         WHERE lower(u.email) = lower($1)`,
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
      // SECURITY: The log records the attempted email only, never the password.
      await audit(req, 'login.failed', { actor: account ? { id: account.id, email: account.email, role: account.role } : attempted });
      // SECURITY: One generic message for unknown emails, wrong passwords and bad input.
      throw new HttpError(401, 'Invalid email or password.');
    }
    throttle.reset(key);

    // SECURITY: A pharma company gets a token only when the admin has approved it. The
    // status is revealed only AFTER the correct password, so it cannot be used to probe emails.
    if (account.role === 'company' && account.company_status !== 'approved') {
      const status = COMPANY_STATUS_MESSAGES[account.company_status] ? account.company_status : 'pending';
      await audit(req, 'login.blocked', { actor: account, details: { companyStatus: status } });
      const err = new HttpError(403, COMPANY_STATUS_MESSAGES[status]);
      err.details = undefined;
      err.extra = { accountStatus: status, ...(status === 'rejected' && account.rejection_reason ? { reason: account.rejection_reason } : {}) };
      throw err;
    }
    await audit(req, 'login.success', { actor: account });
    const token = signToken(account);
    setSessionCookie(res, token);
    res.json({
      ok:    true,
      token,
      user:  { id: account.id, name: account.name, role: account.role },
    });
  });

  // POST /api/auth/session  (header X-GenMed-Client: web)  ->  { ok, token, user } or 401
  // Restores the session after a page refresh from the HttpOnly cookie. The token is NOT
  // renewed, so a session still ends 1 hour after login.
  router.post('/session', async (req, res) => {
    if (!hasClientHeader(req)) throw new HttpError(403, 'You do not have permission to perform this action.');
    const token = readSessionCookie(req);
    const user = token ? await userFromToken(token) : null;
    if (user?.role === 'company') {
      // SECURITY: a company suspended or rejected after logging in cannot restore its session.
      const { rows } = await query('SELECT status FROM companies WHERE user_id = $1', [user.id]);
      if (rows[0]?.status !== 'approved') {
        clearSessionCookie(res);
        throw new HttpError(401, COMPANY_STATUS_MESSAGES[rows[0]?.status] || 'Please log in.');
      }
    }
    if (!user) {
      if (token) clearSessionCookie(res);
      throw new HttpError(401, 'Please log in.');
    }
    res.json({ ok: true, token, user: { id: user.id, name: user.name, role: user.role } });
  });

  // POST /api/auth/logout  (header X-GenMed-Client: web)  ->  clears the session cookie
  router.post('/logout', (req, res) => {
    if (!hasClientHeader(req)) throw new HttpError(403, 'You do not have permission to perform this action.');
    clearSessionCookie(res);
    res.json({ ok: true, message: 'Logged out.' });
  });

  // GET /api/auth/me  (any authenticated role)  ->  the user behind the token
  router.get('/me', requireAuth(), (req, res) => {
    const { id, name, role } = req.user;
    res.json({ ok: true, user: { id, name, role } });
  });

  return router;
}
