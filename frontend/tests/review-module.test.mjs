// Module 1 (Muhammad Aamir), Activity 8 Part A: review-request helpers and page safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  REVIEW_FILTERS, reviewListPath, canCancel, listState, formatReviewDate, patientDecisionText,
  SESSION_EXPIRED_MESSAGE, LOGGED_OUT_MESSAGE,
} from '../src/services/reviewHelpers.js';
import { reviewLabels } from '../src/services/reviewLabels.js';
import { REVIEW_DECISIONS } from '../src/services/requestValidation.js';
// The browser filter must use exactly the statuses the server accepts.
import { REVIEW_STATUSES, validateReviewStatusFilter } from '../../backend/src/validation.js';

test('doctor filter options match the server allowlist and the status labels', () => {
  assert.deepEqual(REVIEW_FILTERS.map(f => f.value), ['all', ...REVIEW_STATUSES]);
  for (const status of REVIEW_STATUSES) {
    assert.equal(typeof reviewLabels[status], 'string', status);
    assert.equal(validateReviewStatusFilter(status).ok, true, status);
  }
  assert.deepEqual([...REVIEW_DECISIONS], REVIEW_STATUSES.filter(s => s !== 'pending'));
});

test('reviewListPath builds the server filter URL and falls back to all for anything unknown', () => {
  assert.equal(reviewListPath('all'), '/reviews');
  assert.equal(reviewListPath('pending'), '/reviews?status=pending');
  assert.equal(reviewListPath('reviewed'), '/reviews?status=reviewed');
  assert.equal(reviewListPath('discussion'), '/reviews?status=discussion');
  for (const bad of [undefined, '', 'approved', 'pending&status=reviewed', '../auth/me', null]) {
    assert.equal(reviewListPath(bad), '/reviews', String(bad));
  }
});

test('listState shows the server message on failure and a fallback when there is none', () => {
  assert.deepEqual(listState({ ok: true }, 'x'), { status: 'ready', message: '' });
  assert.deepEqual(listState({ ok: false, message: 'Cannot reach the GenMed server.' }, 'x'), { status: 'error', message: 'Cannot reach the GenMed server.' });
  assert.deepEqual(listState({ ok: false, message: '' }, 'Fallback'), { status: 'error', message: 'Fallback' });
  assert.deepEqual(listState(undefined, 'Fallback'), { status: 'error', message: 'Fallback' });
});

test('cancel is offered only for pending requests', () => {
  assert.equal(canCancel({ status: 'pending' }), true);
  for (const status of ['reviewed', 'discussion', 'Pending', '', undefined]) assert.equal(canCancel({ status }), false, String(status));
  assert.equal(canCancel(null), false);
});

test('dates are shown clearly in Pakistan time and bad values show nothing', () => {
  const text = formatReviewDate('2026-11-28T07:05:00Z');
  assert.match(text, /28/);
  assert.match(text, /Nov/);
  assert.match(text, /2026/);
  assert.match(text, /12:05/, 'converted from UTC to Asia/Karachi (UTC+5)');
  for (const bad of [null, undefined, '', 'not a date']) assert.equal(formatReviewDate(bad), '');
});

test('patient decision text explains each status and never contains internal-note wording', () => {
  const texts = REVIEW_STATUSES.map(patientDecisionText);
  assert.equal(new Set(texts).size, 3, 'a different message for each status');
  assert.match(patientDecisionText('pending'), /cancel/i);
  for (const text of texts) assert.doesNotMatch(text, /internal note/i);
  assert.ok(SESSION_EXPIRED_MESSAGE && LOGGED_OUT_MESSAGE);
});

test('Module 1 pages: no unsafe HTML sinks, browser storage, console logging, or internal note for patients', async () => {
  const files = [
    '../src/pages/PatientDashboard.jsx',
    '../src/pages/DoctorDashboard.jsx',
    '../src/components/ReviewSummary.jsx',
    '../src/services/reviewHelpers.js',
    '../src/context/AuthContext.jsx',
    '../src/pages/Login.jsx',
  ];
  const sources = await Promise.all(files.map(file => readFile(new URL(file, import.meta.url), 'utf8')));
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  sources.forEach((source, i) => {
    const code = strip(source);
    assert.doesNotMatch(code, /dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(/, files[i]);
    assert.doesNotMatch(code, /(localStorage|sessionStorage)\.(setItem|getItem)|document\.cookie/, files[i]);
    assert.doesNotMatch(code, /console\./, files[i]);
    assert.doesNotMatch(code, /window\.confirm|\bconfirm\(/, `${files[i]} uses an in-page confirmation`);
  });
  // The patient page and the shared summary never read the doctor's internal note.
  assert.doesNotMatch(strip(sources[0]), /internalNote/);
  assert.doesNotMatch(strip(sources[2]), /internalNote/);
});
