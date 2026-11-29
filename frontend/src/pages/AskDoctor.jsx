// Module 1 "Ask the doctor": opened from the Find medicine page. The patient asks the GenMed
// doctor whether they may take this medicine (e.g. Calpol) instead of the one they were
// prescribed (e.g. Panadol), and adds a note.
// SECURITY: patient-only route; POST /api/reviews is patient-only on the server, which takes the
// patient from the JWT and validates the medicine ids and the note again. The note is plain text
// rendered with React escaping. The ids in the URL are parsed as whole numbers only.
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';
import { StateMessage } from '../components/Workspace';
import { useMedicines } from '../services/medicineCatalog';
import { PATIENT_NOTE_MAX, parseAskDoctorQuery, validateAskDoctor } from '../services/reviewHelpers';
import { formatRupees } from '../services/companyValidation';

function MedicineSummary({ label, medicine }) {
  return <div className="ask-medicine">
    <span className="ask-medicine-label">{label}</span>
    <strong>{medicine.brand}</strong>
    <span>{medicine.formula} · {medicine.strength} · {medicine.form}</span>
    <span className="ask-medicine-price">{formatRupees(medicine.price)} · {medicine.pack}</span>
  </div>;
}

export default function AskDoctor() {
  const { requestReview } = useAuth();
  const navigate = useNavigate();
  const { medicineId, originalMedicineId } = parseAskDoctorQuery(useLocation().search);
  const catalog = useMedicines();
  const medicine = catalog.medicines.find(m => m.id === medicineId);
  const original = catalog.medicines.find(m => m.id === originalMedicineId);
  const suggestion = medicine && original
    ? `My doctor prescribed ${original.brand} for me. Can I take ${medicine.brand} instead?`
    : medicine ? `Is ${medicine.brand} suitable for me?` : '';
  const [note, setNote] = useState(null); // null = untouched, show the suggestion
  const [errors, setErrors] = useState({});
  const [result, setResult] = useState(null);
  const [sending, setSending] = useState(false);
  const text = note ?? suggestion;

  async function submit(event) {
    event.preventDefault();
    const v = validateAskDoctor({ medicineId: medicine?.id, originalMedicineId: original?.id, note: text });
    setErrors(v.errors);
    if (!v.ok) return;
    setSending(true);
    const res = await requestReview(v.values.medicineId, v.values.note, v.values.originalMedicineId);
    setSending(false);
    if (res.errors) setErrors(res.errors);
    if (!res.ok) { setResult({ ok: false, text: res.message || 'Your question could not be sent.' }); return; }
    // Go to "My doctor reviews", which shows the new request at the top.
    navigate('/patient', { replace: true, state: { sent: res.message || 'Your question was sent to the doctor.' } });
  }

  return <section className="container dashboard-page ws-page ask-page">
    <Link className="ask-back" to="/search"><Icon name="arrow" size={16} />Back to Find medicine</Link>
    <span className="eyebrow">ASK THE DOCTOR</span>
    <h1>Can I take this medicine?</h1>
    <p className="dashboard-intro">Send your question to the GenMed doctor. You will see the doctor's answer on your “My doctor reviews” page.</p>

    {catalog.status === 'loading' && <StateMessage kind="loading" title="Loading medicine…" />}
    {catalog.status === 'error' && <StateMessage kind="error" title="Something went wrong">{catalog.message}</StateMessage>}
    {catalog.status === 'ready' && !medicine && (
      <StateMessage title="Medicine not found">Go back to <Link to="/search">Find medicine</Link> and choose “Ask the doctor” on a medicine.</StateMessage>
    )}
    {catalog.status === 'ready' && medicine && <form className="ws-panel ws-body" noValidate onSubmit={submit}>
      <div className={`ask-compare ${original ? 'has-original' : ''}`}>
        {original && <><MedicineSummary label="Prescribed to me" medicine={original} /><span className="ask-arrow" aria-hidden="true"><Icon name="arrow" size={22} /></span></>}
        <MedicineSummary label={original ? 'I want to take instead' : 'Medicine to check'} medicine={medicine} />
      </div>
      <div className="field">
        <label htmlFor="ask-note">Your note for the doctor <span className="ws-optional">(optional)</span></label>
        {/* SECURITY: autoComplete off so health details are not kept in browser form history. */}
        <textarea id="ask-note" rows={5} maxLength={PATIENT_NOTE_MAX} autoComplete="off" value={text}
          aria-invalid={Boolean(errors.note)} aria-describedby="ask-note-help ask-note-error"
          onChange={e => { setNote(e.target.value.slice(0, PATIENT_NOTE_MAX)); setErrors(prev => ({ ...prev, note: undefined })); }} />
        <span id="ask-note-help" className="field-hint">{text.length}/{PATIENT_NOTE_MAX} · e.g. why you were given the medicine, how long you have been taking it.</span>
        <span id="ask-note-error" className="field-error">{errors.note || errors.medicineId || errors.originalMedicineId}</span>
      </div>
      <div className="ws-actions">
        <button className="ws-btn primary" type="submit" disabled={sending}>{sending ? 'Sending…' : 'Send to the doctor'}</button>
        <Link className="ws-btn ghost" to="/search">Cancel</Link>
      </div>
      {result && <p className="ws-feedback is-error" role="alert"><Icon name="alert" size={16} />{result.text}</p>}
    </form>}

    <aside className="ws-note"><Icon name="shield" size={18} /><p>The doctor's review is guidance, not a prescription. Do not stop or change a prescribed medicine until you have the doctor's answer.</p></aside>
  </section>;
}
