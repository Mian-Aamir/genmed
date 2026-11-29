// "Ask the doctor" from the Find medicine page, and the simplified patient area.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  PATIENT_NOTE_MAX, askDoctorPath, parseAskDoctorQuery, safeReturnPath, validateAskDoctor,
} from '../src/services/reviewHelpers.js';
import { PATIENT_NOTE_MAX as SERVER_NOTE_MAX, validateReviewRequest } from '../../backend/src/validation.js';

const read = file => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');

test('the ask-doctor link carries the medicine and the prescribed (searched) medicine', () => {
  assert.equal(askDoctorPath(2, 1), '/ask-doctor?medicine=2&from=1');
  assert.equal(askDoctorPath(2, null), '/ask-doctor?medicine=2');
  assert.equal(askDoctorPath(2, 2), '/ask-doctor?medicine=2', 'same medicine is not a switch');
  assert.deepEqual(parseAskDoctorQuery('?medicine=2&from=1'), { medicineId: 2, originalMedicineId: 1 });
  for (const bad of ['?medicine=abc', '?medicine=-1', '?medicine=0', '?medicine=1e3', '?medicine=<script>', '']) {
    assert.equal(parseAskDoctorQuery(bad).medicineId, null, bad);
  }
  assert.equal(parseAskDoctorQuery('?medicine=3&from=3').originalMedicineId, null);
});

test('the note uses the same 500-character limit and rules as the server', () => {
  assert.equal(PATIENT_NOTE_MAX, SERVER_NOTE_MAX);
  for (const note of ['', '  Can I take Calpol instead of Panadol?  ', 'x'.repeat(500), 'x'.repeat(501)]) {
    const browser = validateAskDoctor({ medicineId: 2, originalMedicineId: 1, note });
    const server = validateReviewRequest({ medicineId: 2, originalMedicineId: 1, note });
    assert.equal(browser.ok, server.ok, `length ${note.length}`);
    if (browser.ok) assert.equal(browser.values.note, server.values.note, 'both trim the note');
  }
  assert.equal(validateAskDoctor({ medicineId: null, note: '' }).ok, false);
});

test('SECURITY: after login the app only returns to internal pages (no open redirect)', () => {
  assert.equal(safeReturnPath('/ask-doctor?medicine=2&from=1'), '/ask-doctor?medicine=2&from=1');
  assert.equal(safeReturnPath({ pathname: '/ask-doctor', search: '?medicine=2' }), '/ask-doctor?medicine=2');
  assert.equal(safeReturnPath('/patient'), '/patient');
  for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/a"><script>', '', null, undefined, 42, `/${'a'.repeat(250)}`]) {
    assert.equal(safeReturnPath(bad), null, String(bad));
  }
});

test('Find medicine shows "Ask the doctor" to visitors and patients only; the page is patient-protected', async () => {
  const search = await read('pages/Search.jsx');
  assert.match(search, /const canAsk = !user \|\| user\.role === "patient";/);
  assert.match(search, /askDoctorPath\(/);
  const app = await read('App.jsx');
  const block = app.slice(app.indexOf('path="/ask-doctor"'), app.indexOf('path="/ask-doctor"') + 160);
  assert.match(block, /<ProtectedRoute role="patient">/);
  const guard = await read('components/ProtectedRoute.jsx');
  assert.match(guard, /<Navigate to="\/login" replace state=\{\{ from: location \}\} \/>/);
  const login = await read('pages/Login.jsx');
  assert.match(login, /safeReturnPath\(useLocation\(\)\.state\?\.from\)/);
});

test('the patient area is one page: no Submit Request / Track Requests routes or links', async () => {
  const app = await read('App.jsx');
  assert.doesNotMatch(app, /path="\/request"|path="\/track"/);
  const navbar = await read('components/Navbar.jsx');
  assert.doesNotMatch(navbar, /to="\/request"|to="\/track"/);
  const patient = await read('pages/PatientDashboard.jsx');
  assert.doesNotMatch(patient, /to="\/request"|to="\/track"|<select/, 'no request form or Module 2 links');
  assert.doesNotMatch(patient.replace(/^\s*\/\/.*$/gm, ''), /internalNote/, 'the doctor internal note is never shown to the patient');
  for (const file of ['pages/AskDoctor.jsx', 'pages/PatientDashboard.jsx']) {
    const code = (await read(file)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
    assert.doesNotMatch(code, /dangerouslySetInnerHTML|innerHTML|eval\(|localStorage|sessionStorage|document\.cookie|console\./, file);
  }
});

test('the doctor dashboard shows only the review queue (no medicine-request panel)', async () => {
  const doctor = await read('pages/DoctorDashboard.jsx');
  const code = doctor.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /RequestStatusManager|\/requests/);
  assert.match(code, />Review queue<\/h2>/);
});

test('the doctor sees Pending first; discussed and reviewed questions are kept in their own sections', async () => {
  const doctor = await read('pages/DoctorDashboard.jsx');
  const sections = [...doctor.slice(doctor.indexOf('const SECTIONS'), doctor.indexOf('];', doctor.indexOf('const SECTIONS'))).matchAll(/key: '(\w+)'/g)].map(m => m[1]);
  assert.deepEqual(sections, ['pending', 'discussion', 'reviewed']);
  assert.match(doctor, /useState\('pending'\)/, 'Pending is the default section');
  assert.doesNotMatch(doctor, /key: 'all'/, 'no mixed "All" list');
  // Each section is loaded from the server with the matching ?status= filter.
  const { reviewListPath } = await import('../src/services/reviewHelpers.js');
  assert.deepEqual(sections.map(reviewListPath), ['/reviews?status=pending', '/reviews?status=discussion', '/reviews?status=reviewed']);
});