// Admin module: pharma company approval, the medicine catalogue (add/edit/delete/restore and
// CSV price-list import), audit logs and the overview.
// SECURITY: Every route below is behind requireAuth() + requireRole('admin'), set once on the
// router so no endpoint can be added without it. All SQL is parameterised ($1, $2, ...).
import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  COMPANY_STATUSES, parseId, validateLogFilters, validateMedicine, validateReason,
} from '../validation.js';
import { query } from '../db.js';
import { AUDIT_ACTIONS, audit } from '../audit.js';
import { mountImportRoutes } from '../medicineImport.js';

// Which admin action is allowed from which company status, and the status it leads to.
const COMPANY_ACTIONS = Object.freeze({
  approve:    { from: ['pending'],   to: 'approved',  log: 'company.approved' },
  reject:     { from: ['pending'],   to: 'rejected',  log: 'company.rejected' },
  suspend:    { from: ['approved'],  to: 'suspended', log: 'company.suspended' },
  reactivate: { from: ['suspended'], to: 'approved',  log: 'company.reactivated' },
});

const toMedicine = row => ({
  id: row.id, brand: row.brand, formula: row.formula, strength: row.strength, form: row.form,
  manufacturer: row.manufacturer, pack: row.pack, price: row.price,
  // Who added it: null = GenMed admin / sample data, otherwise the pharma company's name.
  companyName: row.company_name ?? null,
  deleted: Boolean(row.deleted_at), updatedAt: row.updated_at,
});
const MEDICINE_SELECT = `
  SELECT m.id, m.brand, m.formula, m.strength, m.form, m.manufacturer, m.pack, m.price,
         m.deleted_at, m.updated_at, c.company_name
  FROM medicines m LEFT JOIN companies c ON c.id = m.company_id`;
const duplicate = () => new HttpError(409, 'This medicine already exists (same brand, strength, form and pack).');

// Escape LIKE wildcards so a search for "50%" matches the text, not everything.
const likePattern = text => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

export function adminRoutes() {
  const router = Router();
  router.use(requireAuth(), requireRole('admin'));

  // GET /api/admin/overview  ->  counts for the dashboard
  router.get('/overview', async (_req, res) => {
    const { rows: [c] } = await query(`
      SELECT
        (SELECT COUNT(*)::int FROM users WHERE role = 'patient')                          AS patients,
        (SELECT COUNT(*)::int FROM companies WHERE status = 'pending')                    AS companies_pending,
        (SELECT COUNT(*)::int FROM companies WHERE status = 'approved')                   AS companies_approved,
        (SELECT COUNT(*)::int FROM companies WHERE status IN ('rejected','suspended'))    AS companies_inactive,
        (SELECT COUNT(*)::int FROM medicines m JOIN companies c ON c.id = m.company_id
          WHERE m.deleted_at IS NULL AND c.status = 'approved')                           AS company_medicines,
        (SELECT COUNT(*)::int FROM review_requests WHERE status <> 'pending')             AS doctor_confirmations,
        (SELECT COUNT(*)::int FROM medicines WHERE deleted_at IS NULL)                    AS medicines`);
    res.json({
      ok: true,
      overview: {
        patients: c.patients, companiesPending: c.companies_pending, companiesApproved: c.companies_approved,
        companiesInactive: c.companies_inactive, companyMedicines: c.company_medicines,
        doctorConfirmations: c.doctor_confirmations, medicines: c.medicines,
      },
    });
  });

  // GET /api/admin/companies[?status=pending|approved|rejected|suspended]
  router.get('/companies', async (req, res) => {
    const status = req.query.status === undefined || req.query.status === 'all' ? null : req.query.status;
    if (status !== null && !COMPANY_STATUSES.includes(status)) {
      throw new HttpError(400, 'Please check the highlighted fields.', { status: 'Choose a valid status.' });
    }
    const { rows } = await query(
      `SELECT c.id, c.company_name, c.phone, c.address, c.city, c.license_number, c.status,
              c.rejection_reason, c.reviewed_at, c.created_at, u.name AS contact_name, u.email,
              (SELECT COUNT(*)::int FROM medicines m WHERE m.company_id = c.id AND m.deleted_at IS NULL) AS medicines
       FROM companies c JOIN users u ON u.id = c.user_id
       WHERE ($1::text IS NULL OR c.status = $1)
       ORDER BY (c.status = 'pending') DESC, c.created_at DESC`,
      [status],
    );
    res.json({
      ok: true,
      companies: rows.map(r => ({
        id: r.id, companyName: r.company_name, contactName: r.contact_name, email: r.email, phone: r.phone,
        address: r.address, city: r.city, licenseNumber: r.license_number, status: r.status, medicines: r.medicines,
        rejectionReason: r.rejection_reason, reviewedAt: r.reviewed_at, createdAt: r.created_at,
      })),
    });
  });

  // PATCH /api/admin/companies/:id  { action: approve|reject|suspend|reactivate, reason? }
  router.patch('/companies/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Company not found.');
    const actionName = typeof req.body?.action === 'string' ? req.body.action : '';
    const action = Object.hasOwn(COMPANY_ACTIONS, actionName) ? COMPANY_ACTIONS[actionName] : null;
    const { ok, errors, values } = validateReason(req.body);
    if (!action || !ok) {
      throw new HttpError(400, 'Please check the highlighted fields.', { ...(action ? {} : { action: 'Choose approve, reject, suspend or reactivate.' }), ...errors });
    }
    // SECURITY: The transition is checked inside the UPDATE (status = ANY($from)), so two admins
    // clicking at once cannot both succeed or skip a state.
    const { rows } = await query(
      `UPDATE companies
       SET status = $1, rejection_reason = $2, reviewed_by = $3, reviewed_at = now()
       WHERE id = $4 AND status = ANY($5::text[])
       RETURNING id, status`,
      [action.to, action.to === 'rejected' || action.to === 'suspended' ? values.reason : '', req.user.id, id, action.from],
    );
    if (!rows.length) {
      const { rows: exists } = await query('SELECT status FROM companies WHERE id = $1', [id]);
      if (!exists.length) throw new HttpError(404, 'Company not found.');
      throw new HttpError(409, `This company is ${exists[0].status}; it cannot be changed with "${actionName}".`);
    }
    await audit(req, action.log, { targetType: 'company', targetId: id, details: { status: action.to, hasReason: Boolean(values.reason) } });
    res.json({ ok: true, id, status: rows[0].status, message: `Company ${action.to}.` });
  });

  // GET /api/admin/medicines[?q=text&include=deleted]
  router.get('/medicines', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length > 80 || (req.query.q !== undefined && typeof req.query.q !== 'string')) {
      throw new HttpError(400, 'Please check the highlighted fields.', { q: 'Search must be at most 80 characters.' });
    }
    const includeDeleted = req.query.include === 'deleted';
    const { rows } = await query(
      `${MEDICINE_SELECT}
       WHERE ($1::boolean OR m.deleted_at IS NULL)
         AND ($2 = '' OR m.brand ILIKE $3 ESCAPE '\\' OR m.formula ILIKE $3 ESCAPE '\\' OR m.manufacturer ILIKE $3 ESCAPE '\\')
       ORDER BY m.brand, m.strength, m.id`,
      [includeDeleted, q, likePattern(q)],
    );
    res.json({ ok: true, medicines: rows.map(toMedicine) });
  });

  // POST /api/admin/medicines  { brand, formula, strength, form, manufacturer, pack, price }
  router.post('/medicines', async (req, res) => {
    const { ok, errors, values } = validateMedicine(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);
    let row;
    try {
      ({ rows: [row] } = await query(
        `INSERT INTO medicines (brand, formula, strength, form, manufacturer, pack, price)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, brand, formula, strength, form, manufacturer, pack, price, deleted_at, updated_at`,
        [values.brand, values.formula, values.strength, values.form, values.manufacturer, values.pack, values.price],
      ));
    } catch (error) {
      if (error?.code === '23505') throw duplicate();
      throw error;
    }
    await audit(req, 'medicine.created', { targetType: 'medicine', targetId: row.id, details: { brand: row.brand } });
    res.status(201).json({ ok: true, medicine: toMedicine(row), message: 'Medicine added.' });
  });

  // PUT /api/admin/medicines/:id  (all fields)
  router.put('/medicines/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Medicine not found.');
    const { ok, errors, values } = validateMedicine(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);
    let rows;
    try {
      ({ rows } = await query(
        `UPDATE medicines SET brand=$1, formula=$2, strength=$3, form=$4, manufacturer=$5, pack=$6, price=$7, updated_at=now()
         WHERE id = $8 AND deleted_at IS NULL
         RETURNING id, brand, formula, strength, form, manufacturer, pack, price, deleted_at, updated_at`,
        [values.brand, values.formula, values.strength, values.form, values.manufacturer, values.pack, values.price, id],
      ));
    } catch (error) {
      if (error?.code === '23505') throw duplicate();
      throw error;
    }
    if (!rows.length) throw new HttpError(404, 'Medicine not found.');
    await audit(req, 'medicine.updated', { targetType: 'medicine', targetId: id, details: { brand: values.brand } });
    res.json({ ok: true, medicine: toMedicine(rows[0]), message: 'Medicine updated.' });
  });

  // POST /api/admin/medicines/import/preview  and  /import   { csv: "<file text>" }
  // Admin price lists go into the GenMed catalogue (company_id NULL); the file must include a
  // manufacturer column. Registered here, BEFORE the "/medicines/:id/..." routes.
  mountImportRoutes(router, '/medicines', () => ({ companyId: null, manufacturer: undefined }));

  // DELETE /api/admin/medicines/:id  ->  soft delete (hidden from search; old reviews still resolve)
  router.delete('/medicines/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Medicine not found.');
    const { rowCount } = await query(
      'UPDATE medicines SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL', [id],
    );
    if (!rowCount) throw new HttpError(404, 'Medicine not found.');
    await audit(req, 'medicine.deleted', { targetType: 'medicine', targetId: id });
    res.json({ ok: true, id, message: 'Medicine removed from the catalogue. It can be restored.' });
  });

  // POST /api/admin/medicines/:id/restore
  router.post('/medicines/:id/restore', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Medicine not found.');
    const { rowCount } = await query(
      'UPDATE medicines SET deleted_at = NULL, updated_at = now() WHERE id = $1 AND deleted_at IS NOT NULL', [id],
    );
    if (!rowCount) throw new HttpError(404, 'Medicine not found.');
    await audit(req, 'medicine.restored', { targetType: 'medicine', targetId: id });
    res.json({ ok: true, id, message: 'Medicine restored.' });
  });

  // GET /api/admin/logs?action=&user=&from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&pageSize=20
  router.get('/logs', async (req, res) => {
    const { ok, errors, values } = validateLogFilters(req.query, AUDIT_ACTIONS);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);
    const params = [values.action, values.user ? likePattern(values.user) : null, values.from, values.to];
    const where = `($1::text IS NULL OR action = $1)
      AND ($2::text IS NULL OR actor_email ILIKE $2 ESCAPE '\\')
      AND ($3::date IS NULL OR created_at >= $3::date)
      AND ($4::date IS NULL OR created_at <  $4::date + 1)`;
    const { rows: [{ n }] } = await query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE ${where}`, params);
    const { rows } = await query(
      `SELECT id, actor_email, actor_role, action, target_type, target_id, details, ip, created_at
       FROM audit_logs WHERE ${where}
       ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6`,
      [...params, values.pageSize, (values.page - 1) * values.pageSize],
    );
    res.json({
      ok: true, total: n, page: values.page, pageSize: values.pageSize, actions: AUDIT_ACTIONS,
      logs: rows.map(r => ({
        id: Number(r.id), actorEmail: r.actor_email, actorRole: r.actor_role, action: r.action,
        targetType: r.target_type, targetId: r.target_id, details: r.details, ip: r.ip, createdAt: r.created_at,
      })),
    });
  });

  return router;
}
