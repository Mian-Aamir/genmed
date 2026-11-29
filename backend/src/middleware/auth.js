import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { query } from '../db.js';

export function signToken(user) {
  return jwt.sign({ role: user.role }, config.jwtSecret, {
    algorithm:  'HS256',
    subject:    String(user.id),
    expiresIn:  config.jwtExpiresIn,
    issuer:     config.jwtIssuer,
    audience:   config.jwtAudience,
  });
}

/**
 * Activity 6 Task 4: verifies the JWT on every protected endpoint.
 * Missing, malformed, expired, re-signed or modified tokens all get 401.
 * Returns middleware (call as  router.use(requireAuth())).
 */
export function requireAuth() {
  return async (req, _res, next) => {
    const header = req.get('authorization') || '';
    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(header);
    if (!match) return next(new HttpError(401, 'Authentication required.'));

    const user = await userFromToken(match[1]);
    if (!user) return next(new HttpError(401, 'Your session is invalid or has expired. Please log in again.'));
    req.user = user;
    return next();
  };
}

/**
 * Verifies a JWT and re-loads its account. Returns { id, name, email, role } or null.
 * Shared by requireAuth (Bearer header) and the session-restore endpoint (HttpOnly cookie).
 */
export async function userFromToken(token) {
  let payload;
  try {
    // SECURITY: Pin algorithm so "alg: none" and algorithm-confusion tokens are refused.
    payload = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'],
      issuer:     config.jwtIssuer,
      audience:   config.jwtAudience,
    });
  } catch {
    return null;
  }
  const id = /^\d+$/.test(String(payload.sub)) ? Number(payload.sub) : null;
  if (!id) return null;
  // SECURITY: Re-load the account so a deleted user or changed role takes effect immediately.
  // Express 5 catches any rejected promise from async middleware automatically.
  const { rows } = await query('SELECT id, name, email, role FROM users WHERE id = $1', [id]);
  const user = rows[0];
  return user ? { id: user.id, name: user.name, email: user.email, role: user.role } : null;
}

/** Activity 6 Task 5: role-based authorization. Place after requireAuth(). */
export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new HttpError(403, 'You do not have permission to perform this action.'));
    }
    return next();
  };
}

export const COMPANY_STATUS_MESSAGES = Object.freeze({
  pending:   'Your account is waiting for admin approval.',
  rejected:  'Your company registration was rejected by the admin.',
  suspended: 'Your company account has been suspended by the admin.',
});

/**
 * Pharma company module: place after requireAuth(). Loads the caller's own company and refuses
 * anyone who is not an APPROVED company. SECURITY: The status is re-read from the database on
 * every request, so a company suspended by the admin is locked out immediately even if it still
 * holds an unexpired token. req.company.id is the only company id routes may use (ownership
 * checks never trust an id sent by the client).
 */
export function requireApprovedCompany() {
  return async (req, _res, next) => {
    if (req.user?.role !== 'company') return next(new HttpError(403, 'You do not have permission to perform this action.'));
    const { rows } = await query(
      'SELECT id, company_name, status FROM companies WHERE user_id = $1', [req.user.id],
    );
    const company = rows[0];
    if (!company || company.status !== 'approved') {
      return next(new HttpError(403, COMPANY_STATUS_MESSAGES[company?.status] || 'Your company account is not active.'));
    }
    req.company = { id: company.id, name: company.company_name };
    return next();
  };
}
