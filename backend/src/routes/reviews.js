// Module 1 (Muhammad Aamir): medicine review requests.
import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { parseId, validateReviewDecision, validateReviewRequest, validateReviewStatusFilter } from '../validation.js';
import { query } from '../db.js';
import { audit } from '../audit.js';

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
    // "Ask the doctor": what the patient wrote and the medicine they were prescribed before.
    // (Both come from the patient, so the patient may see them; the doctor's internal note
    // is still never sent to a patient.)
    originalMedicineId: row.original_medicine_id ?? null,
    patientNote: row.patient_note ?? '',
    status:     row.status,
    createdAt:  row.created_at,
    reviewedAt: row.updated_at ?? null,
  });

  // GET /api/reviews[?status=pending|reviewed|discussion|all]
  // patient: own only, no internal notes; doctor: all with masked email. Newest first.
  router.get('/', requireRole('patient', 'doctor'), async (req, res) => {
    const filter = validateReviewStatusFilter(req.query.status);
    if (!filter.ok) throw new HttpError(400, 'Please check the highlighted fields.', filter.errors);
    const { status } = filter.values;

    if (req.user.role === 'doctor') {
      // SECURITY: the filter is bound as $1; NULL means "all statuses".
      const { rows } = await query(
        `SELECT r.id, r.medicine_id, r.original_medicine_id, r.patient_note, r.status, r.internal_note,
                r.created_at, r.updated_at, r.patient_id, u.email
         FROM review_requests r
         JOIN users u ON u.id = r.patient_id
         WHERE ($1::text IS NULL OR r.status = $1)
         ORDER BY r.created_at DESC, r.id DESC`,
        [status],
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
      // SECURITY: internal_note is never selected for a patient.
      const { rows } = await query(
        `SELECT id, medicine_id, original_medicine_id, patient_note, status, created_at, updated_at FROM review_requests
         WHERE patient_id = $1 AND ($2::text IS NULL OR status = $2)
         ORDER BY created_at DESC, id DESC`,
        [req.user.id, status],
      );
      res.json({ ok: true, requests: rows.map(toCommon) });
    }
  });

  // POST /api/reviews  { medicineId, note?, originalMedicineId? }  (patient only)
  // "Ask the doctor" from the Find medicine page: e.g. "I was prescribed Panadol, can I take Calpol?"
  router.post('/', requireRole('patient'), async (req, res) => {
    const { ok, errors, values } = validateReviewRequest(req.body);
    if (!ok) {
      const message = errors.medicineId ? 'Choose a medicine from the sample list.' : 'Please check the highlighted fields.';
      throw new HttpError(400, message, errors);
    }
    // Both medicines must exist and not be removed from the catalogue.
    const ids = values.originalMedicineId ? [values.medicineId, values.originalMedicineId] : [values.medicineId];
    const { rows: found } = await query('SELECT id FROM medicines WHERE id = ANY($1::int[]) AND deleted_at IS NULL', [ids]);
    if (!found.some(r => r.id === values.medicineId)) throw new HttpError(400, 'Choose a medicine from the sample list.');
    if (found.length !== ids.length) {
      throw new HttpError(400, 'Please check the highlighted fields.', { originalMedicineId: 'Choose the prescribed medicine from the sample list.' });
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
      `INSERT INTO review_requests (patient_id, medicine_id, original_medicine_id, patient_note)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      [req.user.id, values.medicineId, values.originalMedicineId, values.note],
    );
    res.status(201).json({ ok: true, id: rows[0].id, message: 'Your question was sent to the doctor.' });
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
    // Admin log: a doctor confirmation. The internal note itself is NOT logged.
    await audit(req, 'doctor.decision', { targetType: 'review', targetId: id, details: { decision: values.decision } });

    res.json({ ok: true, message: 'Decision saved. This is not medical approval.' });
  });

  // DELETE /api/reviews/:id  (patient only): cancel an OWN request while it is still pending.
  router.delete('/:id', requireRole('patient'), async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Request not found.');

    // SECURITY: owner and pending checks are part of the same DELETE, so a doctor decision
    // saved at the same moment can never be deleted (no check-then-act race).
    const { rowCount } = await query(
      "DELETE FROM review_requests WHERE id = $1 AND patient_id = $2 AND status = 'pending'",
      [id, req.user.id],
    );
    if (rowCount) return res.json({ ok: true, id, message: 'Review request cancelled.' });

    // Nothing deleted: tell the owner why; someone else's or a missing id gets the same 404.
    const { rows } = await query(
      'SELECT status FROM review_requests WHERE id = $1 AND patient_id = $2', [id, req.user.id],
    );
    if (rows.length) throw new HttpError(409, 'This request has already been reviewed and can no longer be cancelled.');
    throw new HttpError(404, 'Request not found.');
  });

  return router;
}
