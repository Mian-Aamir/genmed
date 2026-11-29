// Bulk medicine import from a CSV price list (pharma companies and the admin).
//
// Flow: the browser reads the .csv file as text and sends it to /import/preview. The server parses
// and validates EVERY row and shows what will happen (new / price change / unchanged / error).
// Nothing is saved until the user presses Import, which sends the same text to /import; the
// server parses and validates it again (never trusting the preview) and saves the valid rows in
// one transaction.
//
// SECURITY:
//  - Text only, max 1 MB and 1000 rows; the file is never written to disk or executed.
//  - Own small CSV parser (no eval, no new dependency); every row goes through validateMedicine,
//    the same allowlist rules as the manual form (a value starting with = + - @ is rejected, so a
//    stored name can never act as a spreadsheet formula).
//  - A company's rows always get the company's own name as manufacturer and its own company_id;
//    a file can never change another company's medicines.
//  - All SQL is parameterised.
import { validateMedicine } from './validation.js';

export const IMPORT_MAX_BYTES = 1_000_000;
export const IMPORT_MAX_ROWS = 1000;

// Accepted column titles (case-insensitive, spaces/underscores ignored).
const COLUMNS = {
  brand: ['brand', 'brandname', 'name', 'medicine', 'medicinename', 'product', 'productname'],
  formula: ['formula', 'generic', 'genericname', 'activeingredient', 'ingredient', 'salt', 'composition'],
  strength: ['strength', 'dose', 'potency'],
  form: ['form', 'dosageform', 'type'],
  pack: ['pack', 'packsize', 'packing'],
  price: ['price', 'mrp', 'retailprice', 'maxretailprice', 'drapprice', 'pricers', 'pricepkr', 'rs'],
  manufacturer: ['manufacturer', 'company', 'companyname', 'manufacturedby'],
};
const normaliseHeader = value => value.toLowerCase().replace(/[^a-z]/g, '');

/** Minimal RFC 4180 CSV parser: commas, "quoted, fields", "" escapes, CRLF/LF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(cell => cell.trim() !== ''));
}

/** "Rs 1,250" / "1250.00" -> 1250; anything else -> NaN (reported as a row error). */
export function parsePrice(value) {
  const cleaned = String(value ?? '').trim().replace(/^(rs\.?|pkr)\s*/i, '').replace(/,/g, '');
  if (!/^\d{1,7}(\.0{1,2})?$/.test(cleaned)) return NaN;
  return Math.trunc(Number(cleaned));
}

/**
 * Parses and validates a CSV price list. Returns { ok, error?, rows }.
 * Each row: { line, values, errors }. options.manufacturer forces the company name.
 */
export function readPriceList(text, { manufacturer } = {}) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'The file is empty.' };
  if (Buffer.byteLength(text, 'utf8') > IMPORT_MAX_BYTES) return { ok: false, error: 'The file is larger than 1 MB.' };
  const table = parseCsv(text.replace(/^﻿/, ''));
  if (table.length < 2) return { ok: false, error: 'The file needs a header row and at least one medicine.' };
  if (table.length - 1 > IMPORT_MAX_ROWS) return { ok: false, error: `The file has more than ${IMPORT_MAX_ROWS} medicines. Split it into smaller files.` };

  const header = table[0].map(normaliseHeader);
  const index = {};
  for (const [key, aliases] of Object.entries(COLUMNS)) {
    const at = header.findIndex(h => aliases.includes(h));
    if (at >= 0) index[key] = at;
  }
  const required = ['brand', 'formula', 'strength', 'form', 'pack', 'price', ...(manufacturer ? [] : ['manufacturer'])];
  const missing = required.filter(key => index[key] === undefined);
  if (missing.length) {
    return { ok: false, error: `Missing column(s): ${missing.join(', ')}. The first row must contain the column titles.` };
  }

  const seen = new Set();
  const rows = table.slice(1).map((cells, i) => {
    const cell = key => (index[key] === undefined ? '' : String(cells[index[key]] ?? ''));
    const price = parsePrice(cell('price'));
    const check = validateMedicine({
      brand: cell('brand'), formula: cell('formula'), strength: cell('strength'), form: cell('form'),
      pack: cell('pack'), manufacturer: cell('manufacturer'), price,
    }, { manufacturer });
    const errors = { ...check.errors };
    const key = productKey(check.values);
    if (check.ok && seen.has(key)) errors.brand = 'This medicine appears more than once in the file.';
    seen.add(key);
    return { line: i + 2, values: check.values, errors };
  });
  return { ok: true, rows };
}

export const productKey = v => [v.brand, v.strength, v.form, v.pack].map(s => String(s).toLowerCase()).join('|');

/**
 * Compares valid rows with the owner's existing medicines (companyId null = admin catalogue).
 * Adds status: 'new' | 'update' | 'same' | 'error', and oldPrice for updates.
 */
export async function planImport(db, rows, companyId) {
  const { rows: existing } = await db.query(
    `SELECT id, brand, strength, form, pack, price FROM medicines
     WHERE deleted_at IS NULL AND company_id IS NOT DISTINCT FROM $1`,
    [companyId],
  );
  const byKey = new Map(existing.map(m => [productKey(m), m]));
  return rows.map(row => {
    if (Object.keys(row.errors).length) return { ...row, status: 'error' };
    const match = byKey.get(productKey(row.values));
    if (!match) return { ...row, status: 'new' };
    return match.price === row.values.price
      ? { ...row, status: 'same', medicineId: match.id }
      : { ...row, status: 'update', medicineId: match.id, oldPrice: match.price };
  });
}

export function summarise(plan) {
  const count = status => plan.filter(r => r.status === status).length;
  return { total: plan.length, new: count('new'), update: count('update'), same: count('same'), invalid: count('error') };
}

/**
 * Saves new medicines and price changes (valid rows only) inside the caller's transaction and
 * records every change against the import, so the whole file can be removed later.
 */
export async function applyImport(client, plan, companyId, importId) {
  for (const row of plan) {
    const v = row.values;
    if (row.status === 'new') {
      const { rows: [m] } = await client.query(
        `INSERT INTO medicines (brand, formula, strength, form, manufacturer, pack, price, company_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [v.brand, v.formula, v.strength, v.form, v.manufacturer, v.pack, v.price, companyId],
      );
      await client.query(
        "INSERT INTO medicine_import_items (import_id, medicine_id, action, old_price, new_price) VALUES ($1,$2,'new',NULL,$3)",
        [importId, m.id, v.price],
      );
    } else if (row.status === 'update') {
      await client.query(
        `UPDATE medicines SET price = $1, formula = $2, manufacturer = $3, updated_at = now()
         WHERE id = $4 AND deleted_at IS NULL AND company_id IS NOT DISTINCT FROM $5`,
        [v.price, v.formula, v.manufacturer, row.medicineId, companyId],
      );
      await client.query(
        "INSERT INTO medicine_import_items (import_id, medicine_id, action, old_price, new_price) VALUES ($1,$2,'update',$3,$4)",
        [importId, row.medicineId, row.oldPrice, v.price],
      );
    }
  }
}

/** Shape sent to the browser for the preview / result table. */
export const previewRow = r => ({
  line: r.line, status: r.status, oldPrice: r.oldPrice ?? null, errors: r.errors,
  brand: r.values.brand, formula: r.values.formula, strength: r.values.strength, form: r.values.form,
  pack: r.values.pack, manufacturer: r.values.manufacturer, price: Number.isInteger(r.values.price) ? r.values.price : null,
});

/** File name shown in the upload history: base name only, safe characters, max 120. */
export function cleanFileName(value) {
  const base = typeof value === 'string' ? value.split(/[\\/]/).pop().trim() : '';
  const safe = base.replace(/[^\w .()-]/g, '_').slice(0, 120);
  return safe || 'price-list.csv';
}

// ---------------------------------------------------------------- routes (company + admin)
import { HttpError } from './errors.js';
import { query, withTransaction } from './db.js';
import { audit } from './audit.js';
import { parseId } from './validation.js';

/**
 * Adds to a router:
 *   POST   <base>/import/preview   check a CSV and show what would happen (saves nothing)
 *   POST   <base>/import           import a CSV (checked again) and record the upload
 *   GET    <base>/imports          this owner's upload history
 *   DELETE <base>/imports/:id      remove a whole uploaded file
 * owner(req) -> { companyId, manufacturer } decides whose catalogue is changed; it comes from the
 * authenticated user on the server (req.company for a company, null for the admin).
 * SECURITY: every query is limited to the owner (company_id IS NOT DISTINCT FROM owner), so a
 * company can never see or remove another company's or the admin's uploads (404).
 */
export function mountImportRoutes(router, base, owner) {
  const read = (req) => {
    const text = req.body && typeof req.body.csv === 'string' ? req.body.csv : '';
    const parsed = readPriceList(text, { manufacturer: owner(req).manufacturer });
    if (!parsed.ok) throw new HttpError(400, parsed.error, { file: parsed.error });
    return parsed.rows;
  };

  router.post(`${base}/import/preview`, async (req, res) => {
    const plan = await planImport({ query }, read(req), owner(req).companyId);
    res.json({ ok: true, summary: summarise(plan), rows: plan.map(previewRow) });
  });

  router.post(`${base}/import`, async (req, res) => {
    const rows = read(req); // parsed and validated again: the preview is never trusted
    const { companyId } = owner(req);
    const fileName = cleanFileName(req.body?.fileName);
    const { plan, importId } = await withTransaction(async (client) => {
      const planned = await planImport(client, rows, companyId);
      const s = summarise(planned);
      const { rows: [imp] } = await client.query(
        `INSERT INTO medicine_imports (company_id, uploaded_by, file_name, added, updated, skipped)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [companyId, req.user.id, fileName, s.new, s.update, s.invalid],
      );
      await applyImport(client, planned, companyId, imp.id);
      return { plan: planned, importId: imp.id };
    });
    const summary = summarise(plan);
    await audit(req, 'medicine.imported', { targetType: 'import', targetId: importId, details: { ...summary, fileName } });
    res.json({
      ok: true, importId, summary, rows: plan.map(previewRow),
      message: `Import finished: ${summary.new} added, ${summary.update} price${summary.update === 1 ? '' : 's'} updated, ${summary.same} unchanged, ${summary.invalid} skipped.`,
    });
  });

  router.get(`${base}/imports`, async (req, res) => {
    const { rows } = await query(
      `SELECT id, file_name, added, updated, skipped, created_at, removed_at FROM medicine_imports
       WHERE company_id IS NOT DISTINCT FROM $1 ORDER BY created_at DESC, id DESC LIMIT 100`,
      [owner(req).companyId],
    );
    res.json({
      ok: true,
      imports: rows.map(r => ({
        id: r.id, fileName: r.file_name, added: r.added, updated: r.updated, skipped: r.skipped,
        createdAt: r.created_at, removedAt: r.removed_at,
      })),
    });
  });

  router.delete(`${base}/imports/:id`, async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Upload not found.');
    const { companyId } = owner(req);
    const outcome = await withTransaction(async (client) => {
      // FOR UPDATE: two clicks at the same time cannot both remove the file.
      const { rows: [imp] } = await client.query(
        `SELECT id, file_name FROM medicine_imports
         WHERE id = $1 AND company_id IS NOT DISTINCT FROM $2 AND removed_at IS NULL FOR UPDATE`,
        [id, companyId],
      );
      if (!imp) throw new HttpError(404, 'Upload not found.');
      // Medicines this file ADDED are removed from the catalogue (soft delete, so old doctor
      // reviews that mention them still work).
      const removed = await client.query(
        `UPDATE medicines m SET deleted_at = now(), updated_at = now()
         FROM medicine_import_items i
         WHERE i.import_id = $1 AND i.action = 'new' AND m.id = i.medicine_id
           AND m.deleted_at IS NULL AND m.company_id IS NOT DISTINCT FROM $2`,
        [id, companyId],
      );
      // Prices this file CHANGED go back to the old price, unless the price was changed again
      // after the upload (then the newer price is kept).
      const restored = await client.query(
        `UPDATE medicines m SET price = i.old_price, updated_at = now()
         FROM medicine_import_items i
         WHERE i.import_id = $1 AND i.action = 'update' AND m.id = i.medicine_id
           AND m.price = i.new_price AND m.deleted_at IS NULL AND m.company_id IS NOT DISTINCT FROM $2`,
        [id, companyId],
      );
      await client.query('UPDATE medicine_imports SET removed_at = now() WHERE id = $1', [id]);
      return { fileName: imp.file_name, removed: removed.rowCount, restored: restored.rowCount };
    });
    await audit(req, 'medicine.import_removed', { targetType: 'import', targetId: id, details: outcome });
    res.json({
      ok: true, id, removed: outcome.removed, restored: outcome.restored,
      message: `"${outcome.fileName}" was removed: ${outcome.removed} medicine${outcome.removed === 1 ? '' : 's'} removed, ${outcome.restored} price${outcome.restored === 1 ? '' : 's'} restored.`,
    });
  });
}
