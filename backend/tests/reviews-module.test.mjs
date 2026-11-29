// Module 1 (Muhammad Aamir), Activity 8 Part A: patient cancel, doctor status filter,
// newest-first ordering, decision date, and schema re-run safety.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DOCTOR, OTHER_PATIENT, PATIENT, startServer } from './helpers.mjs';
import { initSchema } from '../src/db.js';

let api; let patient; let other; let doctor;
before(async () => {
  api = await startServer();
  [patient, other, doctor] = await Promise.all([api.login(PATIENT), api.login(OTHER_PATIENT), api.login(DOCTOR)]);
});
after(() => api.close());

const idOf = async (token) => (await api.call('GET', '/api/auth/me', { token })).data.user.id;
async function newPending(token, medicineId) {
  const res = await api.call('POST', '/api/reviews', { token, body: { medicineId } });
  assert.equal(res.status, 201);
  return res.data.id;
}

test('CANCEL: a patient can cancel their own pending request; it is removed from the database', async () => {
  const id = await newPending(patient, 3);
  const res = await api.call('DELETE', `/api/reviews/${id}`, { token: patient });
  assert.equal(res.status, 200);
  assert.deepEqual({ ok: res.data.ok, id: res.data.id }, { ok: true, id });
  const { rows } = await api.query('SELECT 1 FROM review_requests WHERE id = $1', [id]);
  assert.equal(rows.length, 0);
  const list = await api.call('GET', '/api/reviews', { token: patient });
  assert.equal(list.data.requests.some(r => r.id === id), false);
  // Cancelling again: it no longer exists.
  assert.equal((await api.call('DELETE', `/api/reviews/${id}`, { token: patient })).status, 404);
});

test('CANCEL: another patient\'s request returns 404 and is not deleted', async () => {
  const othersId = await newPending(other, 5);
  const res = await api.call('DELETE', `/api/reviews/${othersId}`, { token: patient });
  assert.equal(res.status, 404);
  assert.equal(res.data.message, 'Request not found.', 'same message as a missing id (no existence leak)');
  const { rows } = await api.query('SELECT status FROM review_requests WHERE id = $1', [othersId]);
  assert.equal(rows[0].status, 'pending');
});

test('CANCEL: a reviewed or discussed request is refused with 409 and kept', async () => {
  for (const decision of ['reviewed', 'discussion']) {
    const id = await newPending(patient, decision === 'reviewed' ? 6 : 7);
    const decided = await api.call('PATCH', `/api/reviews/${id}`, { token: doctor, body: { decision, note: 'Checked.' } });
    assert.equal(decided.status, 200);
    const res = await api.call('DELETE', `/api/reviews/${id}`, { token: patient });
    assert.equal(res.status, 409, decision);
    const { rows } = await api.query('SELECT status FROM review_requests WHERE id = $1', [id]);
    assert.equal(rows[0].status, decision);
  }
});

test('CANCEL: a doctor cannot use the cancel endpoint (403) and nothing is deleted', async () => {
  const id = await newPending(patient, 9);
  const res = await api.call('DELETE', `/api/reviews/${id}`, { token: doctor });
  assert.equal(res.status, 403);
  const { rows } = await api.query('SELECT 1 FROM review_requests WHERE id = $1', [id]);
  assert.equal(rows.length, 1);
});

test('CANCEL: invalid ids return 404 and unauthenticated calls return 401', async () => {
  for (const id of ['abc', '0x1', '-1', '1.5', '1;DROP TABLE users', '99999']) {
    const res = await api.call('DELETE', `/api/reviews/${encodeURIComponent(id)}`, { token: patient });
    assert.equal(res.status, 404, id);
  }
  const { rows: [{ n: before }] } = await api.query('SELECT COUNT(*)::int AS n FROM review_requests');
  for (const token of [undefined, 'not.a.jwt']) {
    const res = await api.call('DELETE', '/api/reviews/1', { token });
    assert.equal(res.status, 401);
    assert.equal(res.data.ok, false);
  }
  const { rows: [{ n: afterCount }] } = await api.query('SELECT COUNT(*)::int AS n FROM review_requests');
  assert.equal(afterCount, before);
});

test('FILTER: doctor lists all requests without a filter and only matching ones with ?status=', async () => {
  const all = await api.call('GET', '/api/reviews', { token: doctor });
  assert.equal(all.status, 200);
  const { rows: [{ n }] } = await api.query('SELECT COUNT(*)::int AS n FROM review_requests');
  assert.equal(all.data.requests.length, n);
  assert.deepEqual((await api.call('GET', '/api/reviews?status=all', { token: doctor })).data.requests, all.data.requests);

  for (const status of ['pending', 'reviewed', 'discussion']) {
    const res = await api.call('GET', `/api/reviews?status=${status}`, { token: doctor });
    assert.equal(res.status, 200, status);
    const expected = all.data.requests.filter(r => r.status === status).map(r => r.id);
    assert.ok(expected.length > 0, `fixture has a ${status} request`);
    assert.deepEqual(res.data.requests.map(r => r.id), expected, status);
  }
});

test('FILTER: invalid status values are rejected with 400 and no SQL details', async () => {
  for (const status of ['approved', 'PENDING', "pending' OR '1'='1", '']) {
    const res = await api.call('GET', `/api/reviews?status=${encodeURIComponent(status)}`, { token: doctor });
    assert.equal(res.status, 400, status);
    assert.ok(res.data.errors.status);
    assert.doesNotMatch(JSON.stringify(res.data), /SELECT|review_requests|syntax/i);
  }
  const arrayParam = await api.call('GET', '/api/reviews?status=pending&status=reviewed', { token: doctor });
  assert.equal(arrayParam.status, 400);
});

test('FILTER: a patient filter only ever returns their own requests and no internal notes', async () => {
  const myId = await idOf(patient);
  const res = await api.call('GET', '/api/reviews?status=reviewed', { token: patient });
  assert.equal(res.status, 200);
  assert.ok(res.data.requests.length > 0);
  const { rows } = await api.query("SELECT id FROM review_requests WHERE patient_id = $1 AND status = 'reviewed'", [myId]);
  assert.deepEqual(res.data.requests.map(r => r.id).sort(), rows.map(r => r.id).sort());
  for (const request of res.data.requests) {
    assert.equal('internalNote' in request, false);
    assert.equal('maskedEmail' in request, false);
    assert.equal('patientReference' in request, false);
  }
});

test('lists are newest first and include the decision date (reviewedAt)', async () => {
  for (const token of [patient, doctor]) {
    const { data } = await api.call('GET', '/api/reviews', { token });
    const times = data.requests.map(r => Date.parse(r.createdAt));
    assert.deepEqual(times, [...times].sort((a, b) => b - a), 'sorted newest first');
    for (const r of data.requests) {
      if (r.status === 'pending') assert.equal(r.reviewedAt, null);
      else assert.ok(!Number.isNaN(Date.parse(r.reviewedAt)), 'decided requests have a reviewedAt date');
    }
  }
});

test('response shape: patient and doctor fields match what the frontend reads', async () => {
  const patientView = await api.call('GET', '/api/reviews', { token: patient });
  assert.deepEqual(Object.keys(patientView.data.requests[0]).sort(),
    ['createdAt', 'id', 'medicineId', 'originalMedicineId', 'patientNote', 'reference', 'reviewedAt', 'status']);
  const doctorView = await api.call('GET', '/api/reviews', { token: doctor });
  assert.deepEqual(Object.keys(doctorView.data.requests[0]).sort(),
    ['createdAt', 'id', 'internalNote', 'maskedEmail', 'medicineId', 'originalMedicineId', 'patientNote', 'patientReference', 'reference', 'reviewedAt', 'status']);
});

test('SCHEMA: initSchema can run again on an existing database without losing data', async () => {
  const { rows: [{ n: users }] }   = await api.query('SELECT COUNT(*)::int AS n FROM users');
  const { rows: [{ n: reviews }] } = await api.query('SELECT COUNT(*)::int AS n FROM review_requests');
  await initSchema();
  await initSchema();
  const { rows: [{ n: usersAfter }] }   = await api.query('SELECT COUNT(*)::int AS n FROM users');
  const { rows: [{ n: reviewsAfter }] } = await api.query('SELECT COUNT(*)::int AS n FROM review_requests');
  assert.equal(usersAfter, users);
  assert.equal(reviewsAfter, reviews);
  assert.ok(reviews > 0);
});

// ---------------------------------------------------------------- "Ask the doctor" from Find medicine
test('ASK DOCTOR: a patient asks to switch from a prescribed medicine, with a note; both sides see the question', async () => {
  const note = '  Doctor gave me Panadol for a headache. Can I take Calpol instead?  ';
  const res = await api.call('POST', '/api/reviews', { token: patient, body: { medicineId: 2, originalMedicineId: 1, note } });
  assert.equal(res.status, 201);
  const { rows: [row] } = await api.query('SELECT medicine_id, original_medicine_id, patient_note FROM review_requests WHERE id = $1', [res.data.id]);
  assert.deepEqual({ m: row.medicine_id, o: row.original_medicine_id, n: row.patient_note }, { m: 2, o: 1, n: note.trim() });

  const mine = (await api.call('GET', '/api/reviews', { token: patient })).data.requests.find(r => r.id === res.data.id);
  assert.deepEqual({ o: mine.originalMedicineId, n: mine.patientNote }, { o: 1, n: note.trim() });
  assert.equal('internalNote' in mine, false, 'the doctor note is still hidden from the patient');
  const doctorSees = (await api.call('GET', '/api/reviews', { token: doctor })).data.requests.find(r => r.id === res.data.id);
  assert.equal(doctorSees.patientNote, note.trim());
  assert.equal(doctorSees.originalMedicineId, 1);
});

test('ASK DOCTOR: note and prescribed medicine are validated; script text is stored as plain text', async () => {
  const cases = [
    [{ medicineId: 5, note: 'x'.repeat(501) }, 'note'],
    [{ medicineId: 5, note: 123 }, 'note'],
    [{ medicineId: 5, originalMedicineId: 5 }, 'originalMedicineId'],
    [{ medicineId: 5, originalMedicineId: '4' }, 'originalMedicineId'],
    [{ medicineId: 5, originalMedicineId: 9999 }, 'originalMedicineId'],
  ];
  for (const [body, field] of cases) {
    const res = await api.call('POST', '/api/reviews', { token: patient, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    assert.ok(res.data.errors?.[field], field);
  }
  const script = '<script>alert(1)</script> can I switch?';
  const ok = await api.call('POST', '/api/reviews', { token: other, body: { medicineId: 10, note: script } });
  assert.equal(ok.status, 201);
  const { rows: [row] } = await api.query('SELECT patient_note, original_medicine_id FROM review_requests WHERE id = $1', [ok.data.id]);
  assert.deepEqual({ n: row.patient_note, o: row.original_medicine_id }, { n: script, o: null });
  // Only patients can ask; a doctor cannot.
  assert.equal((await api.call('POST', '/api/reviews', { token: doctor, body: { medicineId: 5, note: 'x' } })).status, 403);
});