// Patient home: "My doctor reviews". Questions are sent from the Find medicine page
// ("Ask the doctor"); this page shows each question and the doctor's decision.
// SECURITY: GET /api/reviews returns only the patient's own requests and never the doctor's
// internal note. Cancelling is checked again on the server (own request, still pending).
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useMedicines } from '../services/medicineCatalog';
import Icon from '../components/Icon';
import { Feedback, StateMessage, StatusPill } from '../components/Workspace';
import { reviewLabels } from '../services/reviewLabels';
import { canCancel, formatReviewDate, listState, patientDecisionText } from '../services/reviewHelpers';

const ANSWER_TONE = { pending: 'waiting', reviewed: 'ok', discussion: 'talk' };

function ReviewCard({ request, medicines, onCancelled }) {
  const { cancelReview } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const medicine = medicines.find(m => m.id === request.medicineId);
  const original = medicines.find(m => m.id === request.originalMedicineId);
  const name = m => (m ? `${m.brand} ${m.strength}` : 'Medicine');

  async function confirmCancel() {
    setBusy(true);
    // DELETE /api/reviews/:id. The server re-checks owner and pending status.
    const result = await cancelReview(request.id);
    setBusy(false);
    if (result.ok) onCancelled(`${request.reference} was cancelled.`);
    else { setConfirming(false); setError(result.message || 'The request could not be cancelled.'); }
  }

  return <article className="ws-card">
    <header className="ws-card-head">
      <span className="ws-avatar"><Icon name="pill" size={20} /></span>
      <div className="ws-card-title">
        <h3>{original ? <>{name(original)} <span className="ws-qty">→</span> {name(medicine)}</> : name(medicine)}</h3>
        <span>{request.reference} · Asked {formatReviewDate(request.createdAt)}</span>
      </div>
      <StatusPill status={request.status === 'reviewed' ? 'approved' : request.status === 'discussion' ? 'ready' : 'pending'} label={reviewLabels[request.status]} />
    </header>
    {request.patientNote && <div className="review-question"><span>Your question</span><p>{request.patientNote}</p></div>}
    <div className={`review-answer is-${ANSWER_TONE[request.status] || 'waiting'}`}>
      <span>Doctor's answer{request.reviewedAt ? ` · ${formatReviewDate(request.reviewedAt)}` : ''}</span>
      <p>{patientDecisionText(request.status)}</p>
    </div>
    {canCancel(request) && (confirming ? (
      <div className="ws-confirm">
        <p><strong>Cancel this question?</strong> The doctor will no longer see it.</p>
        <div className="ws-actions">
          <button type="button" className="ws-btn danger" onClick={confirmCancel} disabled={busy}>{busy ? 'Cancelling…' : 'Yes, cancel'}</button>
          <button type="button" className="ws-btn ghost" onClick={() => setConfirming(false)} disabled={busy}>Keep it</button>
        </div>
      </div>
    ) : (
      <footer className="ws-actions"><button type="button" className="ws-btn outline-danger" onClick={() => { setError(''); setConfirming(true); }}>Cancel question</button></footer>
    ))}
    {error && <p className="ws-feedback is-error" role="alert"><Icon name="alert" size={16} />{error}</p>}
  </article>;
}

export default function PatientDashboard() {
  const { user, requests, loadReviews } = useAuth();
  const { medicines } = useMedicines();
  const sent = useLocation().state?.sent;
  // Loading / ready / error state for GET /api/reviews (refreshed every time the page opens).
  const [list, setList] = useState({ status: 'loading', message: '' });
  const LOAD_ERROR = 'Your doctor reviews could not be loaded.';
  useEffect(() => {
    let active = true;
    loadReviews().then(result => { if (active) setList(listState(result, LOAD_ERROR)); });
    return () => { active = false; };
  }, [loadReviews]);
  async function refresh() {
    setList({ status: 'loading', message: '' });
    setList(listState(await loadReviews(), LOAD_ERROR));
  }
  const [feedback, setFeedback] = useState(typeof sent === 'string' ? { ok: true, text: sent.slice(0, 120) } : null);
  const count = status => requests.filter(r => r.status === status).length;
  const stats = [
    { label: 'Waiting for the doctor', value: count('pending'), icon: 'clock', tone: count('pending') ? 'warning' : '' },
    { label: 'Reviewed', value: count('reviewed'), icon: 'check' },
    { label: 'Needs discussion', value: count('discussion'), icon: 'user' },
  ];

  return <section className="container dashboard-page ws-page">
    <header className="ws-header">
      <div>
        <span className="eyebrow">MY DOCTOR REVIEWS</span>
        <h1>Welcome, {user.name}</h1>
        <p className="dashboard-intro">Your questions to the GenMed doctor and the doctor's answers, newest first.</p>
      </div>
      <Link className="ws-btn primary" to="/search"><Icon name="search" size={16} />Find medicine &amp; ask the doctor</Link>
    </header>

    {list.status === 'ready' && requests.length > 0 && <div className="ws-stats ws-body">{stats.map(card => (
      <div className={`ws-stat ${card.tone ? `tone-${card.tone}` : ''}`} key={card.label}>
        <span className="ws-stat-icon"><Icon name={card.icon} size={20} /></span>
        <span className="ws-stat-label">{card.label}</span>
        <span className="ws-stat-value">{card.value}</span>
      </div>
    ))}</div>}

    <div className="ws-body"><Feedback result={feedback} /></div>
    <div className="ws-body">
      {list.status === 'loading' && <StateMessage kind="loading" title="Loading your doctor reviews…" />}
      {list.status === 'error' && <StateMessage kind="error" title="Something went wrong" onRetry={refresh}>{list.message}</StateMessage>}
      {list.status === 'ready' && (requests.length
        ? <div className="ws-card-grid">{requests.map(r => <ReviewCard key={`${r.id}-${r.status}`} request={r} medicines={medicines} onCancelled={text => setFeedback({ ok: true, text })} />)}</div>
        : <StateMessage title="You have not asked the doctor yet">Open <Link to="/search">Find medicine</Link>, search for your medicine and press “Ask the doctor” on it or on a cheaper alternative.</StateMessage>)}
    </div>

    <aside className="ws-note"><Icon name="shield" size={18} /><p>Only you and the GenMed doctor can see your questions. A review is guidance, not a prescription. Always confirm with your doctor or pharmacist before switching medicines.</p></aside>
  </section>;
}
