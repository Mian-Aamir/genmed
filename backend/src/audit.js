// Admin module: audit logging of security-relevant actions.
// SECURITY: Callers pass only non-secret facts. Any key that looks like a credential is
// dropped here as a second line of defence, so passwords and tokens never reach the log.
import { query } from './db.js';

export const AUDIT_ACTIONS = Object.freeze([
  'login.success', 'login.failed', 'login.locked', 'login.blocked',
  'register.patient', 'register.company',
  'company.approved', 'company.rejected', 'company.suspended', 'company.reactivated',
  'doctor.decision',
  'medicine.created', 'medicine.updated', 'medicine.deleted', 'medicine.restored', 'medicine.imported', 'medicine.import_removed',
]);

const SECRET_KEY = /pass(word)?|token|secret|hash|authorization|cookie/i;

function safeDetails(details = {}) {
  const out = {};
  for (const [key, value] of Object.entries(details)) {
    if (SECRET_KEY.test(key)) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      out[key] = typeof value === 'string' ? value.slice(0, 200) : value;
    }
  }
  return out;
}

/**
 * Writes one audit row. Never throws: a logging failure must not break the user's request
 * (it is reported on the server console without details).
 */
export async function audit(req, action, { actor, targetType = '', targetId = '', details } = {}) {
  const who = actor || req?.user || {};
  try {
    await query(
      `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, target_type, target_id, details, ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [who.id ?? null, String(who.email || '').slice(0, 254), String(who.role || ''), action,
        String(targetType), String(targetId), JSON.stringify(safeDetails(details)), String(req?.ip || '').slice(0, 64)],
    );
  } catch (error) {
    console.error('[genmed-api] Audit log write failed:', error?.code || 'unknown');
  }
}
