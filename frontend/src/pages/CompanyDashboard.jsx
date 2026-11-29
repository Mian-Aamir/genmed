// Pharma company module: an approved company lists its medicines at their DRAP prices, one by one
// or from a CSV price list, and keeps them up to date (edit, delete).
// Medicine table uses live search with debouncing for instant results.
// SECURITY: The server only answers an APPROVED company and only with its own medicines (ownership
// is checked on every request); the manufacturer is always the company's own name. No patient data
// is ever sent to a company. All text is rendered with normal React escaping.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';
import MedicineImport from '../components/MedicineImport';
import { Feedback, StateMessage, WorkspaceHeader, WorkspaceTabs } from '../components/Workspace';
import { listState } from '../services/reviewHelpers';
import { formatRupees, validateMedicineForm } from '../services/companyValidation';

const EMPTY = { brand: '', formula: '', strength: '', form: '', pack: '', price: '' };
const FIELDS = [
  ['brand', 'Brand name', 'e.g. Panadol'], ['formula', 'Formula / active ingredient', 'e.g. Paracetamol'],
  ['strength', 'Strength', 'e.g. 500 mg'], ['form', 'Form', 'e.g. Tablet'],
  ['pack', 'Pack size', 'e.g. 10 tablets'], ['price', 'DRAP price (Rs)', 'e.g. 40'],
];

/** The company's own medicines, optionally filtered on the server by a search text. */
function useMyMedicines(search = '') {
  const { api } = useAuth();
  const path = search ? `/company/medicines?q=${encodeURIComponent(search)}` : '/company/medicines';
  const [state, setState] = useState({ status: 'loading', message: '', items: [] });
  const apply = useCallback(r => setState({ ...listState(r, 'Your medicines could not be loaded.'), items: r.ok ? r.data.medicines : [] }), []);
  useEffect(() => {
    const controller = new AbortController();
    api(path, { signal: controller.signal }).then(r => { if (!r.aborted) apply(r); });
    return () => controller.abort();
  }, [api, apply, path]);
  return [state, async () => apply(await api(path))];
}

function MedicineForm({ initial, onSaved, onCancel }) {
  const { api } = useAuth();
  const [values, setValues] = useState(initial ? { ...initial, price: String(initial.price) } : EMPTY);
  const [errors, setErrors] = useState({});
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const v = validateMedicineForm(values, { company: true });
    setErrors(v.errors);
    if (!v.ok) return;
    setBusy(true);
    const res = initial
      ? await api(`/company/medicines/${initial.id}`, { method: 'PUT', body: v.values })
      : await api('/company/medicines', { method: 'POST', body: v.values });
    setBusy(false);
    if (!res.ok) { setErrors(res.data?.errors || {}); setResult({ ok: false, text: res.message }); return; }
    if (!initial) setValues(EMPTY);
    onSaved(res.message);
  }
  return <form className="ws-panel" noValidate onSubmit={submit}>
    <div className="ws-panel-head"><div>
      <h3>{initial ? `Edit ${initial.brand}` : 'Add a medicine'}</h3>
      <p>Enter the DRAP-approved price. Your company name is added as the manufacturer automatically.</p>
    </div>
    {onCancel && <button type="button" className="ws-icon-btn" onClick={onCancel} aria-label="Close form"><Icon name="close" size={18} /></button>}</div>
    <div className="ws-form-grid">{FIELDS.map(([name, label, placeholder]) => (
      <div className="field" key={name}>
        <label htmlFor={`${initial ? 'edit' : 'new'}-${name}`}>{label}</label>
        <input id={`${initial ? 'edit' : 'new'}-${name}`} value={values[name]} placeholder={placeholder}
          inputMode={name === 'price' ? 'numeric' : undefined} maxLength={name === 'formula' ? 120 : 80} aria-invalid={Boolean(errors[name])}
          onChange={e => { setValues(v => ({ ...v, [name]: e.target.value })); setErrors(x => ({ ...x, [name]: undefined })); }} />
        <span className="field-error">{errors[name]}</span>
      </div>
    ))}</div>
    <div className="ws-actions">
      <button className="ws-btn primary" type="submit" disabled={busy}><Icon name={initial ? 'check' : 'plus'} size={16} />{busy ? 'Saving\u2026' : initial ? 'Save changes' : 'Add medicine'}</button>
      {onCancel && <button className="ws-btn ghost" type="button" onClick={onCancel}>Cancel</button>}
    </div>
    <Feedback result={result} />
  </form>;
}

function MedicineTable({ onChanged, onMessage }) {
  const { api } = useAuth();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  // Live search: debounce the query so we don't fire on every keystroke
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q.trim().slice(0, 80)), 400);
    return () => window.clearTimeout(timer);
  }, [q]);
  const [state, reloadList] = useMyMedicines(debounced);
  const [editing, setEditing] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const reload = () => { reloadList(); onChanged(); };
  async function remove(m) {
    const res = await api(`/company/medicines/${m.id}`, { method: 'DELETE' });
    setConfirmDelete(null);
    onMessage({ ok: res.ok, text: res.ok ? `${m.brand}: ${res.message}` : res.message });
    reload();
  }
  const toolbar = <div className="ws-toolbar" role="search">
    <label className="ws-search">
      <Icon name="search" size={17} />
      <span className="sr-only">Search my medicines</span>
      <input value={q} maxLength={80} placeholder="Search my medicines by brand, formula or strength" onChange={e => setQ(e.target.value)} />
    </label>
    {q && <button className="ws-btn ghost" type="button" onClick={() => setQ('')}>Clear</button>}
    {state.status === 'ready' && <span className="ws-count">{state.items.length} {state.items.length === 1 ? 'medicine' : 'medicines'}{debounced ? ` matching “${debounced}”` : ''}</span>}
  </div>;
  if (state.status === 'loading') return <>{toolbar}<StateMessage kind="loading" title="Loading your medicines…" /></>;
  if (state.status === 'error') return <>{toolbar}<StateMessage kind="error" title="Something went wrong" onRetry={reload}>{state.message}</StateMessage></>;
  if (!state.items.length) {
    return <>{toolbar}{debounced
      ? <StateMessage title="No medicines found">None of your medicines match “{debounced}”. Try another brand or formula.</StateMessage>
      : <StateMessage title="No medicines yet">Add your first medicine or import a price list. Patients will see it in the GenMed search.</StateMessage>}</>;
  }
  return <>
    {toolbar}
    {editing && <MedicineForm key={editing.id} initial={editing} onCancel={() => setEditing(null)}
      onSaved={text => { setEditing(null); onMessage({ ok: true, text }); reload(); }} />}
    <div className="ws-table-wrap"><table className="ws-table">
      <thead><tr><th>Brand</th><th>Formula</th><th>Strength · form · pack</th><th className="num">DRAP price</th><th className="ws-col-actions"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{state.items.map(m => (
        <tr key={m.id}>
          <td><strong>{m.brand}</strong></td><td>{m.formula}</td><td>{m.strength} · {m.form} · {m.pack}</td>
          <td className="num">{formatRupees(m.price)}</td>
          <td className="ws-col-actions">{confirmDelete === m.id
            ? <><button type="button" className="ws-btn danger sm" onClick={() => remove(m)}>Delete</button><button type="button" className="ws-btn ghost sm" onClick={() => setConfirmDelete(null)}>Keep</button></>
            : <><button type="button" className="ws-icon-btn" aria-label={`Edit ${m.brand}`} title="Edit" onClick={() => { onMessage(null); setEditing(m); }}><Icon name="edit" size={17} /></button>
              <button type="button" className="ws-icon-btn danger" aria-label={`Delete ${m.brand}`} title="Delete" onClick={() => setConfirmDelete(m.id)}><Icon name="trash" size={17} /></button></>}
          </td>
        </tr>
      ))}</tbody>
    </table></div>
  </>;
}

export default function CompanyDashboard() {
  const { user } = useAuth();
  const [tab, setTab] = useState('medicines');
  const [state, reload] = useMyMedicines();
  const [message, setMessage] = useState(null);
  const formulas = new Set(state.items.map(m => m.formula.toLowerCase())).size;
  const tabs = [
    { key: 'medicines', label: 'My medicines', icon: 'pill', count: state.items.length },
    { key: 'add', label: 'Add one medicine', icon: 'plus' },
    { key: 'import', label: 'Import price list', icon: 'clipboard' },
  ];
  const done = text => { setMessage({ ok: true, text }); setTab('medicines'); reload(); };

  return <section className="container dashboard-page ws-page">
    <WorkspaceHeader eyebrow="PHARMA COMPANY WORKSPACE" title={`Welcome, ${user.name}`} roleLabel="Approved company" icon="store"
      intro="List your medicines at their DRAP prices. Patients search all GenMed medicines in one place and see the cheapest option for the same formula first." />
    {state.status === 'ready' && <div className="ws-stats ws-body">
      <div className="ws-stat"><span className="ws-stat-icon"><Icon name="pill" size={20} /></span><span className="ws-stat-label">Medicines listed</span><span className="ws-stat-value">{state.items.length}</span><span className="ws-stat-note">Visible in the patient search</span></div>
      <div className="ws-stat"><span className="ws-stat-icon"><Icon name="activity" size={20} /></span><span className="ws-stat-label">Active ingredients</span><span className="ws-stat-value">{formulas}</span><span className="ws-stat-note">Different formulas</span></div>
      <div className="ws-stat"><span className="ws-stat-icon"><Icon name="clipboard" size={20} /></span><span className="ws-stat-label">Bulk upload</span><span className="ws-stat-value ws-stat-text">CSV</span><span className="ws-stat-note">Up to 1000 medicines per file</span></div>
    </div>}
    <WorkspaceTabs tabs={tabs} active={tab} onChange={t => { setMessage(null); setTab(t); }} label="Company sections" />
    <div className="ws-body">
      <Feedback result={message} />
      {tab === 'medicines' && <MedicineTable onChanged={reload} onMessage={setMessage} />}
      {tab === 'add' && <MedicineForm onSaved={done} />}
      {tab === 'import' && <MedicineImport endpoint="/company/medicines" onImported={reload} />}
    </div>
    <aside className="ws-note"><Icon name="shield" size={18} /><p>You can see and change only your own medicines. Patients' details, prescriptions and doctor notes are never shared with companies.</p></aside>
  </section>;
}
