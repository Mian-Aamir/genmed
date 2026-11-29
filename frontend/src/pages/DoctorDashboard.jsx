import { useCallback, useEffect, useState } from 'react';
import { listState, reviewListPath } from '../services/reviewHelpers';
import { useAuth } from '../context/AuthContext';
import ReviewSummary from '../components/ReviewSummary';
import Icon from '../components/Icon';
import { Feedback, StateMessage, WorkspaceHeader, WorkspaceTabs } from '../components/Workspace';

// The doctor's three sections. Only "Pending" questions need an answer; once the doctor saves a
// decision the question moves to "Needs discussion" or "Reviewed". Each section is loaded from
// the server with GET /api/reviews?status=... (the server checks the doctor role).
const SECTIONS = [
  { key: 'pending', label: 'Pending', icon: 'clock', empty: 'No questions are waiting. New questions from patients appear here.', note: 'Questions waiting for your answer, newest first.' },
  { key: 'discussion', label: 'Needs discussion', icon: 'user', empty: 'No questions are marked "Needs discussion".', note: 'Questions you marked for a discussion with the patient.' },
  { key: 'reviewed', label: 'Reviewed', icon: 'check', empty: 'No reviewed questions yet.', note: 'Questions you have reviewed.' },
];
import { REVIEW_NOTE_MAX, validateReview } from '../services/requestValidation';

function ReviewCard({ request, onSaved }) {
  const { decideReview } = useAuth();
  const [note, setNote] = useState('');
  const [result, setResult] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const status = String(new FormData(form).get('decision') || '');
    // Activity 5 Task 1: validate first and show an accessible message under each field.
    const validation = validateReview(status, note);
    setErrors(validation.errors);
    if (!validation.ok) {
      setResult(null);
      form.elements.namedItem(validation.errors.decision ? 'decision' : 'note')?.focus();
      return;
    }
    // Activity 6: PATCH /api/reviews/:id. The server checks the doctor role and validates again.
    setSaving(true);
    const outcome = await decideReview(request.id, status, note);
    setSaving(false);
    setResult(outcome);
    if (outcome.errors) setErrors(outcome.errors);
    if (outcome.ok) { setNote(''); onSaved(`${request.reference}: ${outcome.message}`); }
    else if (outcome.message && !outcome.errors) onSaved(''); // e.g. 409 already reviewed: reload the queue
  }
  return <article className="dashboard-panel">
    <ReviewSummary request={request} />
    <p className="fine-print">Patient reference: {request.patientReference}<br />Contact: {request.maskedEmail} (masked)</p>
    <div className="internal-note"><strong>Doctor-only internal note</strong>{/* SECURITY: Doctor notes are user input, rendered as escaped React text. */}<p>{request.internalNote || 'No internal note yet.'}</p></div>
    {request.status === 'pending' && <form onSubmit={submit} noValidate>
      <div className="field"><label htmlFor={`decision-${request.id}`}>Review decision</label>
        <select id={`decision-${request.id}`} name="decision" defaultValue="" required aria-invalid={Boolean(errors.decision)} aria-describedby={`decision-error-${request.id}`} onChange={() => setErrors(previous => ({ ...previous, decision: undefined }))}>
          <option value="" disabled>Choose a decision</option>
          <option value="reviewed">Mark reviewed</option>
          <option value="discussion">Needs discussion</option>
        </select>
        <span id={`decision-error-${request.id}`} className="field-error">{errors.decision}</span>
      </div>
      <div className="field"><label htmlFor={`note-${request.id}`}>Internal note</label>
        {/* SECURITY: autoComplete off so internal clinical notes are not kept in browser form history. */}
        <textarea id={`note-${request.id}`} name="note" value={note} onChange={event => { setNote(event.target.value.slice(0, REVIEW_NOTE_MAX)); setErrors(previous => ({ ...previous, note: undefined })); }} maxLength={REVIEW_NOTE_MAX} rows={3} required autoComplete="off" aria-invalid={Boolean(errors.note)} aria-describedby={`note-help-${request.id} note-error-${request.id}`} />
        <span id={`note-help-${request.id}`} className="field-hint">{note.length}/{REVIEW_NOTE_MAX} · Required, 1–300 characters. Visible to doctors only.</span>
        <span id={`note-error-${request.id}`} className="field-error">{errors.note}</span>
      </div>
      <button type="submit" className="button" disabled={saving}>{saving ? 'Saving…' : 'Save review'}</button>
    </form>}
    <p role="status" className={result?.ok ? 'success-message' : 'field-error'}>{result?.message}</p>
  </article>;
}

export default function DoctorDashboard() {
  const { user, requests, loadReviews, api } = useAuth();
  // Activity 6: always show the latest totals from GET /api/reviews when the page opens.
  useEffect(() => { loadReviews(); }, [loadReviews]);
  const [filter, setFilter] = useState('pending');
  // Module 1: the visible section is filtered by the server (GET /api/reviews?status=...).
  const [queue, setQueue] = useState({ status: 'loading', items: [], message: '' });
  const [saved, setSaved] = useState(null);
  const fetchQueue = useCallback(signal => api(reviewListPath(filter), { signal }), [api, filter]);
  const applyQueue = result => {
    if (result.aborted) return;
    setQueue({ ...listState(result, 'The review queue could not be loaded.'), items: result.ok ? result.data.requests : [] });
  };
  useEffect(() => {
    const controller = new AbortController();
    fetchQueue(controller.signal).then(applyQueue);
    return () => controller.abort();
  }, [fetchQueue]);
  async function loadQueue() {
    setQueue(previous => ({ ...previous, status: previous.status === 'ready' ? 'ready' : 'loading' }));
    applyQueue(await fetchQueue());
  }
  function changeFilter(value) {
    setQueue(previous => ({ ...previous, status: 'loading' }));
    setSaved(null);
    setFilter(value);
  }
  // After a decision the question leaves "Pending" and is saved in its new section.
  function onSaved(text) {
    if (text) setSaved({ ok: true, text });
    loadQueue();
    loadReviews();
  }
  const visible = queue.items;
  const count = status => requests.filter(request => request.status === status).length;
  const tabs = SECTIONS.map(s => ({ key: s.key, label: s.label, icon: s.icon, count: count(s.key) }));
  const section = SECTIONS.find(s => s.key === filter);

  return <section className="container dashboard-page ws-page">
    {/* The doctor workspace is only the review queue: patients' "Ask the doctor" questions.
        (The Module 2 medicine-request status panel, RequestStatusManager, is no longer shown here.) */}
    <WorkspaceHeader eyebrow="DOCTOR WORKSPACE" title={`Welcome, ${user.name}`} roleLabel="GenMed doctor" icon="shield"
      intro="Answer patients' questions about switching medicines, record your decision, and keep internal notes within your role’s view." />
    <h2 className="sr-only">Review queue</h2>
    <WorkspaceTabs tabs={tabs} active={filter} onChange={changeFilter} label="Review queue sections" />
    <div className="ws-body">
      <Feedback result={saved} />
      <p className="fine-print doctor-section-note">{section.note} Patient contact details are masked.</p>
      {queue.status === 'loading' && <StateMessage kind="loading" title="Loading questions…" />}
      {queue.status === 'error' && <StateMessage kind="error" title="Something went wrong" onRetry={() => loadQueue()}>{queue.message}</StateMessage>}
      {queue.status === 'ready' && (visible.length
        ? <div className="review-grid">{visible.map(request => <ReviewCard key={`${request.id}-${request.status}`} request={request} onSaved={onSaved} />)}</div>
        : <StateMessage title={`Nothing in “${section.label}”`}>{section.empty}</StateMessage>)}
    </div>
    <aside className="ws-note"><Icon name="shield" size={18} /><p>A review here is guidance for the patient, not a prescription. Confirm treatment changes through a proper clinical consultation.</p></aside>
  </section>;
}
