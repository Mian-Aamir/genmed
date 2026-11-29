// Bulk medicine import from a CSV price list (used by pharma companies and the admin).
// 1) choose a .csv file  2) the server checks every row and shows a preview (medicine + price,
// new / price change / no change / error)  3) press Import to save the valid rows.
// SECURITY: the file is read as plain text in the browser and sent as JSON; it is never run or
// rendered as HTML. Only .csv files up to 1 MB are accepted here, and the server checks the size,
// the columns and every row again (the preview is never trusted).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import { Feedback, StatusPill } from './Workspace';
import { formatReviewDate } from '../services/reviewHelpers';
import { IMPORT_STATUS_LABELS, formatRupees, priceListExample, validatePriceListFile } from '../services/companyValidation';

const STATUS_TONE = { new: 'approved', update: 'ready', same: 'cancelled', error: 'rejected' };

export default function MedicineImport({ endpoint, admin = false, onImported }) {
  const { api } = useAuth();
  const input = useRef(null);
  const [file, setFile] = useState(null); // { name, text }
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [historyVersion, setHistoryVersion] = useState(0); // reloads the upload list after an import

  function reset() {
    setFile(null); setPreview(null);
    if (input.current) input.current.value = '';
  }

  async function choose(event) {
    const chosen = event.target.files?.[0];
    setResult(null); setPreview(null); setFile(null);
    if (!chosen) return;
    const check = validatePriceListFile(chosen);
    if (!check.ok) { setResult({ ok: false, text: check.message }); event.target.value = ''; return; }
    const text = await chosen.text();
    setFile({ name: chosen.name, text });
    setBusy(true);
    const res = await api(`${endpoint}/import/preview`, { method: 'POST', body: { csv: text } });
    setBusy(false);
    if (!res.ok) { setResult({ ok: false, text: res.message || 'The file could not be read.' }); return; }
    setPreview(res.data);
  }

  async function runImport() {
    setBusy(true);
    const res = await api(`${endpoint}/import`, { method: 'POST', body: { csv: file.text, fileName: file.name } });
    setBusy(false);
    setResult({ ok: res.ok, text: res.message || 'The import failed.' });
    if (res.ok) { reset(); setHistoryVersion(v => v + 1); onImported?.(); }
  }

  const summary = preview?.summary;
  const saveable = summary ? summary.new + summary.update : 0;

  return <section className="ws-panel import-panel" aria-labelledby="import-title">
    <div className="ws-panel-head"><div>
      <h3 id="import-title">Import a price list (CSV file)</h3>
      <p>Upload many medicines at once. You will see every medicine and its price before anything is saved. Uploading an updated list changes the prices of medicines you already have. You can remove a whole uploaded file later under “Uploaded files”.</p>
    </div></div>
    <div className="import-row">
      <label className="ws-btn ghost import-choose">
        <Icon name="clipboard" size={16} />{file ? 'Choose another file' : 'Choose .csv file'}
        <input ref={input} className="sr-only" type="file" accept=".csv,text/csv" onChange={choose} disabled={busy} />
      </label>
      <span className="ws-dim">{busy ? 'Checking the file…' : file ? file.name : 'No file chosen'}</span>
    </div>
    <details className="import-help">
      <summary>File format</summary>
      <p>Save your sheet as CSV (Excel: File → Save As → CSV). The first row must contain the column titles{admin ? ', including Manufacturer' : ''}. Prices are whole rupees (Rs 1,250 is fine). Example:</p>
      <pre>{priceListExample({ admin })}</pre>
    </details>

    {summary && <>
      <div className="import-summary" role="status">
        <span><strong>{summary.total}</strong> rows</span>
        <span className="tone-new"><strong>{summary.new}</strong> new</span>
        <span className="tone-update"><strong>{summary.update}</strong> price changes</span>
        <span><strong>{summary.same}</strong> unchanged</span>
        <span className="tone-error"><strong>{summary.invalid}</strong> with errors (skipped)</span>
      </div>
      <div className="ws-table-wrap import-table"><table className="ws-table">
        <thead><tr><th>Line</th><th>Medicine</th><th>Formula</th><th>Strength · form · pack</th>{admin && <th>Manufacturer</th>}<th className="num">Price</th><th>Result</th></tr></thead>
        <tbody>{preview.rows.map(row => (
          <tr key={row.line} className={row.status === 'error' ? 'is-error' : ''}>
            <td className="ws-dim">{row.line}</td>
            <td><strong>{row.brand || '—'}</strong></td>
            <td>{row.formula || '—'}</td>
            <td>{[row.strength, row.form, row.pack].filter(Boolean).join(' · ') || '—'}</td>
            {admin && <td>{row.manufacturer || '—'}</td>}
            <td className="num">{row.price === null ? '—' : formatRupees(row.price)}{row.status === 'update' && <span className="ws-sub">was {formatRupees(row.oldPrice)}</span>}</td>
            <td>
              <StatusPill status={STATUS_TONE[row.status]} label={IMPORT_STATUS_LABELS[row.status]} />
              {row.status === 'error' && <span className="ws-sub import-error">{Object.values(row.errors).join(' ')}</span>}
            </td>
          </tr>
        ))}</tbody>
      </table></div>
      <div className="ws-actions">
        <button type="button" className="ws-btn primary" onClick={runImport} disabled={busy || !saveable}>
          {busy ? 'Importing…' : saveable ? `Import ${saveable} medicine${saveable === 1 ? '' : 's'}` : 'Nothing to import'}
        </button>
        <button type="button" className="ws-btn ghost" onClick={reset} disabled={busy}>Cancel</button>
      </div>
    </>}
    <Feedback result={result} />
    <UploadHistory key={historyVersion} endpoint={endpoint} onRemoved={() => onImported?.()} />
  </section>;
}

/**
 * The owner's uploaded files. "Remove file" removes the whole upload: the medicines it added
 * leave the catalogue and the prices it changed go back (the server re-checks ownership).
 */
function UploadHistory({ endpoint, onRemoved }) {
  const { api } = useAuth();
  const [state, setState] = useState({ status: 'loading', items: [] });
  const [confirming, setConfirming] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const apply = useCallback(r => setState({ status: r.ok ? 'ready' : 'error', items: r.ok ? r.data.imports : [], message: r.message }), []);
  useEffect(() => {
    const controller = new AbortController();
    api(`${endpoint}/imports`, { signal: controller.signal }).then(r => { if (!r.aborted) apply(r); });
    return () => controller.abort();
  }, [api, endpoint, apply]);

  async function remove(upload) {
    setBusy(true);
    const res = await api(`${endpoint}/imports/${upload.id}`, { method: 'DELETE' });
    setBusy(false);
    setConfirming(null);
    setResult({ ok: res.ok, text: res.message || 'The file could not be removed.' });
    apply(await api(`${endpoint}/imports`));
    if (res.ok) onRemoved();
  }

  if (state.status === 'loading') return null;
  if (state.status === 'error') return <p className="ws-feedback is-error" role="alert">{state.message || 'Upload history could not be loaded.'}</p>;
  return <div className="upload-history">
    <h4>Uploaded files</h4>
    <Feedback result={result} />
    {state.items.length ? <div className="ws-table-wrap"><table className="ws-table">
      <thead><tr><th>File</th><th>Uploaded</th><th className="num">Added</th><th className="num">Prices changed</th><th className="num">Skipped</th><th className="ws-col-actions"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{state.items.map(u => (
        <tr key={u.id} className={u.removedAt ? 'is-muted' : ''}>
          <td><strong>{u.fileName}</strong>{u.removedAt && <span className="ws-sub">Removed {formatReviewDate(u.removedAt)}</span>}</td>
          <td className="nowrap">{formatReviewDate(u.createdAt)}</td>
          <td className="num">{u.added}</td><td className="num">{u.updated}</td><td className="num">{u.skipped}</td>
          <td className="ws-col-actions">{u.removedAt
            ? <StatusPill status="removed" label="Removed" />
            : confirming === u.id
              ? <span className="upload-confirm">
                  <span>Remove {u.added} medicine{u.added === 1 ? '' : 's'}{u.updated ? ` and undo ${u.updated} price change${u.updated === 1 ? '' : 's'}` : ''}?</span>
                  <button type="button" className="ws-btn danger sm" onClick={() => remove(u)} disabled={busy}>{busy ? 'Removing…' : 'Yes, remove file'}</button>
                  <button type="button" className="ws-btn ghost sm" onClick={() => setConfirming(null)} disabled={busy}>Keep</button>
                </span>
              : <button type="button" className="ws-btn outline-danger sm" onClick={() => { setResult(null); setConfirming(u.id); }}><Icon name="trash" size={15} />Remove file</button>}
          </td>
        </tr>
      ))}</tbody>
    </table></div> : <p className="ws-dim">No files uploaded yet.</p>}
  </div>;
}
