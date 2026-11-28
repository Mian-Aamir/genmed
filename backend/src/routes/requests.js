// Module 2 (Ammar Ahmad): submit, view and track medicine requests.
import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  formatReference, parseReference,
  validateMedicineRequest, validateRequestStatus,
} from '../validation.js';
import { query } from '../db.js';

const MAX_REQUESTS_PER_PATIENT = 20;

function todayInPakistan() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

export function requestRoutes() {
  const router = Router();
  router.use(requireAuth());

  // Columns used by every SELECT; kept in one place to avoid drift.
  const cols = `r.id, r.medicine, r.category, r.quantity, r.notes,
                r.status, r.request_date, u.name AS patient_name`;

  const toDto = row => ({
    id:          formatReference(row.id),
    patientName: row.patient_name,
    medicine:    row.medicine,
    category:    row.category,
    quantity:    row.quantity,
    notes:       row.notes,
    date:        row.request_date,
    status:      row.status,
  });

  // GET /api/requests  (patient: own requests newest-first; doctor: all)
  router.get('/', requireRole('patient', 'doctor'), async (req, res) => {
    if (req.user.role === 'doctor') {
      const { rows } = await query(
        `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id ORDER BY r.id DESC`,
      );
      res.json({ ok: true, requests: rows.map(toDto) });
    } else {
      const { rows } = await query(
        `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id
         WHERE r.owner_id = $1 ORDER BY r.id DESC`,
        [req.user.id],
      );
      res.json({ ok: true, requests: rows.map(toDto) });
    }
  });

  // GET /api/requests/:reference  e.g. /api/requests/gm-1002
  router.get('/:reference', requireRole('patient', 'doctor'), async (req, res) => {
    const id = parseReference(req.params.reference);
    if (!id) throw new HttpError(404, 'Request not found');

    let row;
    if (req.user.role === 'doctor') {
      const { rows } = await query(
        `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id WHERE r.id = $1`,
        [id],
      );
      row = rows[0];
    } else {
      // SECURITY: Ownership enforced in the query so another patient's reference returns 404,
      // the same as a missing one — no information leak.
      const { rows } = await query(
        `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id
         WHERE r.id = $1 AND r.owner_id = $2`,
        [id, req.user.id],
      );
      row = rows[0];
    }
    if (!row) throw new HttpError(404, 'Request not found');
    res.json({ ok: true, request: toDto(row) });
  });

  // POST /api/requests  { medicine, category, quantity, notes }  (patient only)
  router.post('/', requireRole('patient'), async (req, res) => {
    const { ok, errors, values } = validateMedicineRequest(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields', errors);

    const { rows: cnt } = await query(
      'SELECT COUNT(*)::int AS n FROM medicine_requests WHERE owner_id = $1', [req.user.id],
    );
    if (cnt[0].n >= MAX_REQUESTS_PER_PATIENT) {
      throw new HttpError(409, `You can have at most ${MAX_REQUESTS_PER_PATIENT} requests`);
    }

    // SECURITY: owner_id, patient_name, request_date and status are set by the server.
    const { rows: ins } = await query(
      `INSERT INTO medicine_requests
         (owner_id, medicine, category, quantity, notes, request_date)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [req.user.id, values.medicine, values.category, values.quantity, values.notes, todayInPakistan()],
    );
    const newId = ins[0].id;

    const { rows: full } = await query(
      `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id
       WHERE r.id = $1 AND r.owner_id = $2`,
      [newId, req.user.id],
    );
    const request = toDto(full[0]);
    res.status(201).json({ ok: true, request, message: `Request ${request.id} submitted successfully` });
  });

  // PATCH /api/requests/:reference/status  { status }  (doctor only)
  router.patch('/:reference/status', requireRole('doctor'), async (req, res) => {
    const id = parseReference(req.params.reference);
    if (!id) throw new HttpError(404, 'Request not found');

    const { rows: existing } = await query(
      `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id WHERE r.id = $1`,
      [id],
    );
    if (!existing.length) throw new HttpError(404, 'Request not found');

    const { ok, errors, values } = validateRequestStatus(req.body);
    if (!ok) throw new HttpError(400, 'Choose a valid status.', errors);

    await query('UPDATE medicine_requests SET status = $1 WHERE id = $2', [values.status, id]);

    const { rows: updated } = await query(
      `SELECT ${cols} FROM medicine_requests r JOIN users u ON u.id = r.owner_id WHERE r.id = $1`,
      [id],
    );
    res.json({ ok: true, request: toDto(updated[0]), message: `Status updated to ${values.status}` });
  });

  return router;
}
