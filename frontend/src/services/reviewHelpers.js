// Module 1 (Muhammad Aamir): pure helpers for the review-request pages. No React here so
// the rules can be tested with node:test (frontend/tests/review-module.test.mjs).

/** Doctor dashboard filter options. Values match GET /api/reviews?status= on the server. */
export const REVIEW_FILTERS = Object.freeze([
  { value: 'all',        label: 'All requests' },
  { value: 'pending',    label: 'Pending review' },
  { value: 'reviewed',   label: 'Reviewed' },
  { value: 'discussion', label: 'Needs discussion' },
]);

/** API path for the review list; anything not in the allowlist falls back to "all". */
export function reviewListPath(filter) {
  const known = REVIEW_FILTERS.some(option => option.value === filter);
  return !known || filter === 'all' ? '/reviews' : `/reviews?status=${encodeURIComponent(filter)}`;
}

/** Turns an API result into the list state used for loading / ready / error views. */
export function listState(result, fallbackMessage) {
  if (result?.ok) return { status: 'ready', message: '' };
  return { status: 'error', message: result?.message || fallbackMessage };
}

/** A patient may cancel a request only while it is pending (the server enforces this too). */
export function canCancel(request) {
  return request?.status === 'pending';
}

/** Readable date and time in Pakistan time, or '' for a missing or invalid value. */
export function formatReviewDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-PK', {
    timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** What the patient sees about the doctor's decision. Never includes the internal note. */
export function patientDecisionText(status) {
  if (status === 'reviewed')   return 'The doctor has reviewed this medicine. Consult your doctor or pharmacist before making any treatment change.';
  if (status === 'discussion') return 'The doctor would like to discuss this medicine with you. Please book a consultation before making any change.';
  return 'Awaiting review by a doctor. You can cancel this request while it is pending.';
}

/** Message shown on the login page after the session ended. */
export const SESSION_EXPIRED_MESSAGE = 'Your session has expired or is no longer valid. Please log in again.';
export const LOGGED_OUT_MESSAGE = 'You have been logged out.';

// ---------------------------------------------------------------- "Ask the doctor"
/** Same limit as the server (backend/src/validation.js PATIENT_NOTE_MAX). */
export const PATIENT_NOTE_MAX = 500;

/** Link from the Find medicine page to the Ask-the-doctor page. */
export function askDoctorPath(medicineId, originalMedicineId) {
  const params = new URLSearchParams({ medicine: String(medicineId) });
  if (originalMedicineId && originalMedicineId !== medicineId) params.set('from', String(originalMedicineId));
  return `/ask-doctor?${params}`;
}

/** Reads ?medicine= and ?from= safely (positive whole numbers only, otherwise null). */
export function parseAskDoctorQuery(search) {
  const params = new URLSearchParams(search);
  const id = value => (/^\d{1,9}$/.test(value || '') && Number(value) > 0 ? Number(value) : null);
  const medicineId = id(params.get('medicine'));
  const originalMedicineId = id(params.get('from'));
  return { medicineId, originalMedicineId: originalMedicineId === medicineId ? null : originalMedicineId };
}

/** Browser check of the note (the server checks again). */
export function validateAskDoctor({ medicineId, originalMedicineId, note }) {
  const text = typeof note === 'string' ? note.trim() : '';
  const errors = {};
  if (!Number.isInteger(medicineId) || medicineId < 1) errors.medicineId = 'Choose a medicine from the Find medicine page.';
  if (text.length > PATIENT_NOTE_MAX) errors.note = `Your note must be ${PATIENT_NOTE_MAX} characters or fewer.`;
  return { ok: Object.keys(errors).length === 0, errors, values: { medicineId, originalMedicineId: originalMedicineId || null, note: text } };
}

/**
 * Where to go after logging in. SECURITY: only an internal path of this app is accepted
 * ("/something", not "//evil.com" or "https://..."), so the login page cannot be used as an
 * open redirect.
 */
export function safeReturnPath(from) {
  const path = typeof from === 'string' ? from : (from && typeof from === 'object' ? `${from.pathname || ''}${from.search || ''}` : '');
  return /^\/(?![/\\])[\w\-/?=&%.]*$/.test(path) && path.length <= 200 ? path : null;
}