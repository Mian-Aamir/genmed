// Admin module: company approvals, medicine catalogue, audit logs and overview.
// Medicines tab uses live search with debouncing for instant results.
// SECURITY: This page is only a view. Every call goes to /api/admin/*, which the server
// protects with requireAuth + requireRole('admin'). All values are rendered as escaped React
// text (no dangerouslySetInnerHTML), so stored names or reasons cannot run as script.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';
import MedicineImport from '../components/MedicineImport';
import { DetailList, Feedback, StateMessage, StatusPill, WorkspaceHeader, WorkspaceTabs } from '../components/Workspace';
import { formatReviewDate, listState } from '../services/reviewHelpers';
import { COMPANY_STATUS_FILTERS, formatRupees, companyActions, validateMedicineForm } from '../services/companyValidation';

const STATUS_LABEL = { all: 'All', pending: 'Pending', approved: 'Approved', rejected: 'Rejected', suspended: 'Suspended' };
const ACTION_LABEL = { approve: 'Approve', reject: 'Reject', suspend: 'Suspend', reactivate: 'Reactivate' };
const POSITIVE = new Set(['approve', 'reactivate']);

function useLoader(path) {
  const { api } = useAuth();
  const [state, setState] = useState({ status: 'loading', message: '', data: null });
  const apply = useCallback(result => setState({ ...listState(result, 'Could not load this section.'), data: result.ok ? result.data : null }), []);
  useEffect(() => {
    const controller = new AbortController();
    api(path, { signal: controller.signal }).then(result => { if (!result.aborted) apply(result); });
    return () => controller.abort();
  }, [api, path, apply]);
  const reload = async () => apply(await api(path));
  return [state, reload];
}

function Loaded({ state, onRetry, children }) {
  if (state.status === 'loading') return <StateMessage kind="loading" title="Loading…" />;
  if (state.status === 'error') return <StateMessage kind="error" title="Something went wrong" onRetry={onRetry}>{state.message}</StateMessage>;
  return children;
}

// ---------------------------------------------------------------- overview
function Overview({ onOpen }) {
  const [state, reload] = useLoader('/admin/overview');
  const o = state.data?.overview;
  const cards = o ? [
    { label: 'Patients', value: o.patients, icon: 'user', note: 'Registered patient accounts' },
    { label: 'Pending companies', value: o.companiesPending, icon: 'clock', note: 'Waiting for your approval', tone: o.companiesPending ? 'warning' : '' },
    { label: 'Approved companies', value: o.companiesApproved, icon: 'store', note: `${o.companiesInactive} rejected or suspended` },
    { label: 'Company medicines', value: o.companyMedicines, icon: 'box', note: 'Listed by approved pharma companies' },
    { label: 'Doctor confirmations', value: o.doctorConfirmations, icon: 'shield', note: 'Reviews completed by the doctor' },
    { label: 'Medicines in search', value: o.medicines, icon: 'pill', note: 'GenMed + company medicines' },
  ] : [];
  return <Loaded state={state} onRetry={reload}>
    <div className="ws-stats">{cards.map(card => (
      <div className={`ws-stat ${card.tone ? `tone-${card.tone}` : ''}`} key={card.label}>
        <span className="ws-stat-icon"><Icon name={card.icon} size={20} /></span>
        <span className="ws-stat-label">{card.label}</span>
        <span className="ws-stat-value">{card.value}</span>
        <span className="ws-stat-note">{card.note}</span>
      </div>
    ))}</div>
    {o?.companiesPending > 0 && <div className="ws-callout">
      <Icon name="clock" size={20} />
      <p><strong>{o.companiesPending} company {o.companiesPending === 1 ? 'registration is' : 'registrations are'} waiting for review.</strong> Check the licence number before approving.</p>
      <button type="button" className="ws-btn primary" onClick={() => onOpen('companies')}>Review now</button>
    </div>}
  </Loaded>;
}

// ---------------------------------------------------------------- companies
function CompanyCard({ company, onChanged }) {
  const { api } = useAuth();
  const [pending, setPending] = useState(null);
  const [reason, setReason] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    const res = await api(`/admin/companies/${company.id}`, { method: 'PATCH', body: { action: pending, reason } });
    setBusy(false);
    setResult({ ok: res.ok, text: res.message || Object.values(res.data?.errors || {}).join(' ') });
    if (res.ok) { setPending(null); setReason(''); onChanged(); }
  }
  const actions = companyActions(company.status);
  return <article className="ws-card">
    <header className="ws-card-head">
      <span className="ws-avatar"><Icon name="store" size={20} /></span>
      <div className="ws-card-title">
        <h3>{company.companyName}</h3>
        <span>{company.city} · Registered {formatReviewDate(company.createdAt)}</span>
      </div>
      <StatusPill status={company.status} label={STATUS_LABEL[company.status]} />
    </header>
    <DetailList items={[
      ['DRAP licence', <code key="l">{company.licenseNumber}</code>],
      ['Medicines listed', company.medicines],
      ['Contact person', company.contactName],
      ['Email', company.email],
      ['Phone', company.phone],
      ['Address', `${company.address}, ${company.city}`],
      ['Admin note', company.rejectionReason],
      ['Last reviewed', company.reviewedAt && formatReviewDate(company.reviewedAt)],
    ]} />
    {pending ? (
      <div className="ws-confirm">
        <p><strong>{ACTION_LABEL[pending]} {company.companyName}?</strong> {POSITIVE.has(pending) ? 'The company will be able to log in and list its medicines in the patient search.' : 'The company will not be able to log in, and its medicines will be hidden from patients.'}</p>
        {!POSITIVE.has(pending) && <div className="field">
          <label htmlFor={`reason-${company.id}`}>Reason <span className="ws-optional">(optional, shown to the company)</span></label>
          <textarea id={`reason-${company.id}`} rows={2} maxLength={300} value={reason} onChange={event => setReason(event.target.value.slice(0, 300))} />
        </div>}
        <div className="ws-actions">
          <button type="button" className={`ws-btn ${POSITIVE.has(pending) ? 'primary' : 'danger'}`} onClick={run} disabled={busy}>{busy ? 'Saving…' : `Confirm ${ACTION_LABEL[pending].toLowerCase()}`}</button>
          <button type="button" className="ws-btn ghost" onClick={() => setPending(null)} disabled={busy}>Cancel</button>
        </div>
      </div>
    ) : actions.length > 0 && (
      <footer className="ws-actions">{actions.map(action => (
        <button key={action} type="button" className={`ws-btn ${POSITIVE.has(action) ? 'primary' : 'outline-danger'}`}
          onClick={() => { setResult(null); setPending(action); }}>
          <Icon name={POSITIVE.has(action) ? 'check' : 'close'} size={16} />{ACTION_LABEL[action]}
        </button>
      ))}</footer>
    )}
    <Feedback result={result} />
  </article>;
}

function Companies() {
  const [filter, setFilter] = useState('pending');
  const [state, reload] = useLoader(filter === 'all' ? '/admin/companies' : `/admin/companies?status=${filter}`);
  const list = state.data?.companies || [];
  return <>
    <div className="ws-toolbar">
      <div className="ws-segment" role="group" aria-label="Filter companies by status">
        {COMPANY_STATUS_FILTERS.map(s => (
          <button key={s} type="button" aria-pressed={filter === s} className={filter === s ? 'is-active' : ''} onClick={() => setFilter(s)}>{STATUS_LABEL[s]}</button>
        ))}
      </div>
      {state.status === 'ready' && <span className="ws-count">{list.length} {list.length === 1 ? 'company' : 'companies'}</span>}
    </div>
    <Loaded state={state} onRetry={reload}>
      {list.length ? <div className="ws-card-grid">{list.map(p => <CompanyCard key={`${p.id}-${p.status}`} company={p} onChanged={reload} />)}</div>
        : <StateMessage title={filter === 'pending' ? 'No pending registrations' : 'No companies here'}>
          {filter === 'pending' ? 'New company sign-ups will appear here for approval.' : 'Try another status filter.'}
        </StateMessage>}
    </Loaded>
  </>;
}

// ---------------------------------------------------------------- medicines
const EMPTY_MEDICINE = { brand: '', formula: '', strength: '', form: '', manufacturer: '', pack: '', price: '' };
const MEDICINE_FIELDS = [
  ['brand', 'Brand name', 'e.g. Panadol'], ['formula', 'Formula / active ingredient', 'e.g. Paracetamol'],
  ['strength', 'Strength', 'e.g. 500 mg'], ['form', 'Form', 'e.g. Tablet'],
  ['manufacturer', 'Company', 'e.g. Haleon'], ['pack', 'Pack size', 'e.g. 10 tablets'], ['price', 'Approx. price (Rs)', 'e.g. 40'],
];

function MedicineForm({ initial, onSaved, onCancel }) {
  const { api } = useAuth();
  const [values, setValues] = useState(initial ? { ...initial, price: String(initial.price) } : EMPTY_MEDICINE);
  const [errors, setErrors] = useState({});
  const [result, setResult] = useState(null);
  async function submit(event) {
    event.preventDefault();
    const validation = validateMedicineForm(values);
    setErrors(validation.errors);
    if (!validation.ok) return;
    const res = initial
      ? await api(`/admin/medicines/${initial.id}`, { method: 'PUT', body: validation.values })
      : await api('/admin/medicines', { method: 'POST', body: validation.values });
    if (!res.ok) { setErrors(res.data?.errors || {}); setResult({ ok: false, text: res.message }); return; }
    onSaved(res.message);
  }
  return <form className="ws-panel" noValidate onSubmit={submit}>
    <div className="ws-panel-head"><h3>{initial ? `Edit ${initial.brand}` : 'Add a medicine'}</h3>
      <button type="button" className="ws-icon-btn" onClick={onCancel} aria-label="Close form"><Icon name="close" size={18} /></button></div>
    <div className="ws-form-grid">{MEDICINE_FIELDS.map(([name, label, placeholder]) => (
      <div className="field" key={name}>
        <label htmlFor={`med-${name}`}>{label}</label>
        <input id={`med-${name}`} value={values[name]} placeholder={placeholder} inputMode={name === 'price' ? 'numeric' : undefined}
          maxLength={name === 'formula' ? 120 : 80} aria-invalid={Boolean(errors[name])}
          onChange={event => { setValues(v => ({ ...v, [name]: event.target.value })); setErrors(e => ({ ...e, [name]: undefined })); }} />
        <span className="field-error">{errors[name]}</span>
      </div>
    ))}</div>
    <div className="ws-actions"><button className="ws-btn primary" type="submit">{initial ? 'Save changes' : 'Add medicine'}</button>
      <button className="ws-btn ghost" type="button" onClick={onCancel}>Cancel</button></div>
    <Feedback result={result} />
  </form>;
}

function Medicines() {
  const { api } = useAuth();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [editing, setEditing] = useState(null);
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [result, setResult] = useState(null);
  // Live search: debounce the query so we don't fire on every keystroke
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q.trim().slice(0, 80)), 400);
    return () => window.clearTimeout(timer);
  }, [q]);
  const [state, reload] = useLoader(`/admin/medicines?q=${encodeURIComponent(debounced)}${showDeleted ? '&include=deleted' : ''}`);
  const medicines = state.data?.medicines || [];
  async function act(medicine, kind) {
    const res = kind === 'delete'
      ? await api(`/admin/medicines/${medicine.id}`, { method: 'DELETE' })
      : await api(`/admin/medicines/${medicine.id}/restore`, { method: 'POST' });
    setConfirmDelete(null);
    setResult({ ok: res.ok, text: res.message });
    reload();
  }
  return <>
    <div className="ws-toolbar" role="search">
      <label className="ws-search">
        <Icon name="search" size={17} />
        <span className="sr-only">Search medicines</span>
        <input value={q} maxLength={80} placeholder="Search brand, formula or company" onChange={event => setQ(event.target.value)} />
      </label>
      {q && <button className="ws-btn ghost" type="button" onClick={() => setQ('')}>Clear</button>}
      <label className="ws-switch"><input type="checkbox" checked={showDeleted} onChange={event => setShowDeleted(event.target.checked)} /><span>Show removed</span></label>
      <button className="ws-btn ghost ws-push" type="button" onClick={() => { setResult(null); setEditing(null); setImporting(v => !v); }}><Icon name="clipboard" size={16} />Import price list</button>
      <button className="ws-btn primary" type="button" onClick={() => { setResult(null); setImporting(false); setEditing('new'); }}><Icon name="plus" size={16} />Add medicine</button>
    </div>
    {importing && <MedicineImport endpoint="/admin/medicines" admin onImported={reload} />}
    {editing && <MedicineForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing}
      onCancel={() => setEditing(null)} onSaved={text => { setEditing(null); setResult({ ok: true, text }); reload(); }} />}
    <Feedback result={result} />
    <Loaded state={state} onRetry={reload}>
      {medicines.length ? <div className="ws-table-wrap"><table className="ws-table">
        <thead><tr><th>Brand</th><th>Formula</th><th>Strength · form · pack</th><th>Manufacturer</th><th>Added by</th><th className="num">Price</th><th className="ws-col-actions"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{medicines.map(m => (
          <tr key={m.id} className={m.deleted ? 'is-muted' : ''}>
            <td><strong>{m.brand}</strong>{m.deleted && <> <StatusPill status="removed" label="Removed" /></>}</td>
            <td>{m.formula}</td><td>{m.strength} · {m.form} · {m.pack}</td><td>{m.manufacturer}</td>
            <td>{m.companyName ? <StatusPill status="ready" label={m.companyName} /> : <span className="ws-dim">GenMed admin</span>}</td>
            <td className="num">{formatRupees(m.price)}</td>
            <td className="ws-col-actions">{m.deleted
              ? <button type="button" className="ws-btn ghost sm" onClick={() => act(m, 'restore')}>Restore</button>
              : confirmDelete === m.id
                ? <><button type="button" className="ws-btn danger sm" onClick={() => act(m, 'delete')}>Remove</button><button type="button" className="ws-btn ghost sm" onClick={() => setConfirmDelete(null)}>Keep</button></>
                : <><button type="button" className="ws-icon-btn" aria-label={`Edit ${m.brand}`} title="Edit" onClick={() => { setResult(null); setEditing(m); }}><Icon name="edit" size={17} /></button>
                  <button type="button" className="ws-icon-btn danger" aria-label={`Remove ${m.brand}`} title="Remove" onClick={() => setConfirmDelete(m.id)}><Icon name="trash" size={17} /></button></>}
            </td>
          </tr>))}</tbody>
      </table></div> : <StateMessage title="No medicines found">Try a different search or add a new medicine.</StateMessage>}
    </Loaded>
  </>;
}

// ---------------------------------------------------------------- logs
const ACTION_TONE = { failed: 'danger', locked: 'danger', blocked: 'warning', rejected: 'danger', suspended: 'danger', deleted: 'danger', removed: 'neutral', cancelled: 'neutral' };
function Logs() {
  const [filters, setFilters] = useState({ action: '', user: '', from: '', to: '' });
  const [applied, setApplied] = useState(filters);
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), pageSize: '20' });
  for (const [key, value] of Object.entries(applied)) if (value) params.set(key, value);
  const [state, reload] = useLoader(`/admin/logs?${params}`);
  const data = state.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const first = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const update = key => event => setFilters(f => ({ ...f, [key]: event.target.value }));
  const reset = () => { const empty = { action: '', user: '', from: '', to: '' }; setFilters(empty); setApplied(empty); setPage(1); };
  return <>
    <form className="ws-filters" onSubmit={event => { event.preventDefault(); setPage(1); setApplied({ ...filters, user: filters.user.trim().slice(0, 254) }); }}>
      <div className="field"><label htmlFor="log-action">Action</label>
        <select id="log-action" value={filters.action} onChange={update('action')}><option value="">All actions</option>{(data?.actions || []).map(a => <option key={a} value={a}>{a}</option>)}</select></div>
      <div className="field"><label htmlFor="log-user">User email</label><input id="log-user" value={filters.user} maxLength={254} placeholder="Contains…" onChange={update('user')} /></div>
      <div className="field"><label htmlFor="log-from">From</label><input id="log-from" type="date" value={filters.from} onChange={update('from')} /></div>
      <div className="field"><label htmlFor="log-to">To</label><input id="log-to" type="date" value={filters.to} onChange={update('to')} /></div>
      <div className="ws-filter-buttons"><button className="ws-btn primary" type="submit">Apply</button><button className="ws-btn ghost" type="button" onClick={reset}>Reset</button></div>
    </form>
    <Loaded state={state} onRetry={reload}>
      {data?.logs?.length ? <>
        <div className="ws-table-wrap"><table className="ws-table">
          <thead><tr><th>Time</th><th>Action</th><th>User</th><th>Target</th><th>Details</th><th>IP address</th></tr></thead>
          <tbody>{data.logs.map(log => {
            const tone = ACTION_TONE[log.action.split('.')[1]] || (log.action.endsWith('success') || log.action.endsWith('approved') ? 'success' : 'neutral');
            return <tr key={log.id}>
              <td className="nowrap">{formatReviewDate(log.createdAt)}</td>
              <td><span className={`ws-code tone-${tone}`}>{log.action}</span></td>
              <td>{log.actorEmail || <span className="ws-dim">Unknown</span>}{log.actorRole && <span className="ws-dim"> · {log.actorRole}</span>}</td>
              <td>{log.targetType ? `${log.targetType} #${log.targetId}` : <span className="ws-dim">—</span>}</td>
              <td>{Object.entries(log.details || {}).map(([k, v]) => `${k}: ${v}`).join(', ') || <span className="ws-dim">—</span>}</td>
              <td className="nowrap ws-dim">{log.ip}</td>
            </tr>;
          })}</tbody>
        </table></div>
        <div className="ws-pagination">
          <span>Showing {first}–{last} of {data.total} · passwords and tokens are never logged</span>
          <div className="ws-actions">
            <button type="button" className="ws-btn ghost sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
            <span className="ws-page-label">Page {data.page} of {pages}</span>
            <button type="button" className="ws-btn ghost sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</button>
          </div>
        </div>
      </> : <StateMessage title="No activity found">No log entries match these filters.</StateMessage>}
    </Loaded>
  </>;
}

const TABS = [
  { key: 'overview', label: 'Overview', icon: 'grid' },
  { key: 'companies', label: 'Companies', icon: 'store' },
  { key: 'medicines', label: 'Medicine database', icon: 'pill' },
  { key: 'logs', label: 'Activity logs', icon: 'activity' },
];

export default function AdminDashboard() {
  const { user } = useAuth();
  const [tab, setTab] = useState('overview');
  return <section className="container dashboard-page ws-page">
    <WorkspaceHeader eyebrow="ADMIN WORKSPACE" title={`Welcome, ${user.name}`} roleLabel="Administrator" icon="shield"
      intro="Approve pharma companies, keep the medicine database accurate (one by one or from a price list), and review system activity." />
    <WorkspaceTabs tabs={TABS} active={tab} onChange={setTab} label="Admin sections" />
    <div className="ws-body">
      {tab === 'overview' && <Overview onOpen={setTab} />}
      {tab === 'companies' && <Companies />}
      {tab === 'medicines' && <Medicines />}
      {tab === 'logs' && <Logs />}
    </div>
  </section>;
}
