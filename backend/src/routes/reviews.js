// Module 1 (Muhammad Aamir): medicine review requests.
import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { parseId, validateMedicineId, validateReviewDecision } from '../validation.js';
import { query } from '../db.js';

const MAX_REVIEWS_PER_PATIENT = 20;

function maskEmail(email) {
  const [local, domain] = email.split('@');
  return `${local[0]}***@${domain}`;
}

export function reviewRoutes() {
  const router = Router();
  router.use(requireAuth());

  const toCommon = row => ({
    id:         row.id,
    reference:  `REQ-${String(row.id).padStart(3, '0')}`,
    medicineId: row.medicine_id,
    status:     row.status,
    createdAt:  row.created_at,
  });

  // GET /api/reviews  (patient: own only, no internal notes; doctor: all with masked email)
  router.get('/', requireRole('patient', 'doctor'), async (req, res) => {
    if (req.user.role === 'doctor') {
      const { rows } = await query(
        `SELECT r.id, r.medicine_id, r.status, r.internal_note, r.created_at,
                r.patient_id, u.email
         FROM review_requests r
         JOIN users u ON u.id = r.patient_id
         ORDER BY r.id`,
      );
      res.json({
        ok: true,
        requests: rows.map(row => ({
          ...toCommon(row),
          patientReference: `patient-${row.patient_id}`,
          maskedEmail:      maskEmail(row.email),
          internalNote:     row.internal_note,
        })),
      });
    } else {
      const { rows } = await query(
        'SELECT id, medicine_id, status, created_at FROM review_requests WHERE patient_id = $1 ORDER BY id',
        [req.user.id],
      );
      res.json({ ok: true, requests: rows.map(toCommon) });
    }
  });

  // POST /api/reviews  { medicineId }  (patient only)
  router.post('/', requireRole('patient'), async (req, res) => {
    const { ok, errors, values } = validateMedicineId(req.body);
    let medicineExists = false;
    if (ok) {
      const { rows } = await query('SELECT 1 FROM medicines WHERE id = $1', [values.medicineId]);
      medicineExists = rows.length > 0;
    }
    if (!ok || !medicineExists) {
      throw new HttpError(400, 'Choose a medicine from the sample list.', ok ? undefined : errors);
    }

    // SECURITY: The owner is always the authenticated user, never a value from the request body.
    const { rows: dup } = await query(
      `SELECT 1 FROM review_requests WHERE patient_id = $1 AND medicine_id = $2 AND status = 'pending'`,
      [req.user.id, values.medicineId],
    );
    if (dup.length > 0) throw new HttpError(409, 'You already have a pending request for this medicine.');

    const { rows: cnt } = await query(
      'SELECT COUNT(*)::int AS n FROM review_requests WHERE patient_id = $1',
      [req.user.id],
    );
    if (cnt[0].n >= MAX_REVIEWS_PER_PATIENT) {
      throw new HttpError(409, `You can have at most ${MAX_REVIEWS_PER_PATIENT} review requests.`);
    }

    const { rows } = await query(
      'INSERT INTO review_requests (patient_id, medicine_id) VALUES ($1,$2) RETURNING id',
      [req.user.id, values.medicineId],
    );
    res.status(201).json({ ok: true, id: rows[0].id, message: 'Review request submitted.' });
  });

  // PATCH /api/reviews/:id  { decision, note }  (doctor only)
  router.patch('/:id', requireRole('doctor'), async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Request not found.');

    const { rows } = await query('SELECT id, status FROM review_requests WHERE id = $1', [id]);
    const existing = rows[0];
    if (!existing) throw new HttpError(404, 'Request not found.');

    const { ok, errors, values } = validateReviewDecision(req.body);
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);

    if (existing.status !== 'pending') throw new HttpError(409, 'This request has already been reviewed.');

    const { rowCount } = await query(
      `UPDATE review_requests
       SET status = $1, internal_note = $2, reviewed_by = $3, updated_at = now()
       WHERE id = $4 AND status = 'pending'`,
      [values.decision, values.note, req.user.id, id],
    );
    // Guard against a race where two doctors submit simultaneously.
    if (!rowCount) throw new HttpError(409, 'This request has already been reviewed.');

    res.json({ ok: true, message: 'Decision saved. This is not medical approval.' });
  });

  return router;
}
