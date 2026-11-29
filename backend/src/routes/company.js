// Pharma company module: an APPROVED company manages its own medicines in the GenMed catalogue:
// add one by one, edit, delete, or import a whole CSV price list (preview first, then import).
// Prices are the DRAP-approved prices the company enters; the public search shows the cheapest.
// SECURITY:
//  - requireAuth + requireApprovedCompany on the whole router: patients, the doctor, the admin
//    and pending/rejected/suspended companies get 401/403 on every endpoint.
//  - IDOR protection: every query is limited to "company_id = req.company.id" (from the database,
//    via the JWT user), never an id from the client. Another company's medicine looks exactly like
//    a missing one (404).
//  - The manufacturer is always the company's own name, so a company cannot pose as another.
//  - Companies never see patient data.
import { Router } from 'express';
import { HttpError } from '../errors.js';
import { requireApprovedCompany, requireAuth } from '../middleware/auth.js';
import { parseId, validateMedicine } from '../validation.js';
import { query } from '../db.js';
import { audit } from '../audit.js';
import { mountImportRoutes } from '../medicineImport.js';

const COLUMNS = 'id, brand, formula, strength, form, manufacturer, pack, price, updated_at';
export const toMedicine = r => ({
  id: r.id, brand: r.brand, formula: r.formula, strength: r.strength, form: r.form,
  manufacturer: r.manufacturer, pack: r.pack, price: r.price, updatedAt: r.updated_at ?? null,
});
const duplicate = () => new HttpError(409, 'You already have this medicine (same brand, strength, form and pack). Edit it instead.');

export function companyRoutes() {
  const router = Router();
  router.use(requireAuth(), requireApprovedCompany());

  // GET /api/company/me  ->  the caller's own company profile
  router.get('/me', async (req, res) => {
    const { rows: [c] } = await query(
      'SELECT id, company_name, phone, address, city, license_number, status FROM companies WHERE id = $1',
      [req.company.id],
    );
    res.json({ ok: true, company: { id: c.id, companyName: c.company_name, phone: c.phone, address: c.address, city: c.city, licenseNumber: c.license_number, status: c.status } });
  });

  // GET /api/company/medicines[?q=text]  ->  own medicines only, optional search by brand,
  // formula or strength. SECURITY: the search text is length-limited, bound as a parameter, and
  // LIKE wildcards in it are escaped (a search for "%" does not match everything).
  router.get('/medicines', async (req, res) => {
    if (req.query.q !== undefined && typeof req.query.q !== 'string') {
      throw new HttpError(400, 'Please check the highlighted fields.', { q: 'Search must be text.' });
    }
    const q = (req.query.q || '').trim();
    if (q.length > 80) throw new HttpError(400, 'Please check the highlighted fields.', { q: 'Search must be at most 80 characters.' });
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const { rows } = await query(
      `SELECT ${COLUMNS} FROM medicines
       WHERE company_id = $1 AND deleted_at IS NULL
         AND ($2 = '' OR brand ILIKE $3 ESCAPE '\\' OR formula ILIKE $3 ESCAPE '\\' OR strength ILIKE $3 ESCAPE '\\')
       ORDER BY brand, strength, id`,
      [req.company.id, q, like],
    );
    res.json({ ok: true, medicines: rows.map(toMedicine) });
  });

  // POST /api/company/medicines  { brand, formula, strength, form, pack, price }
  router.post('/medicines', async (req, res) => {
    const { ok, errors, values } = validateMedicine(req.body, { manufacturer: req.company.name });
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);
    let row;
    try {
      ({ rows: [row] } = await query(
        `INSERT INTO medicines (brand, formula, strength, form, manufacturer, pack, price, company_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${COLUMNS}`,
        [values.brand, values.formula, values.strength, values.form, values.manufacturer, values.pack, values.price, req.company.id],
      ));
    } catch (error) {
      if (error?.code === '23505') throw duplicate();
      throw error;
    }
    await audit(req, 'medicine.created', { targetType: 'medicine', targetId: row.id, details: { brand: row.brand, price: row.price } });
    res.status(201).json({ ok: true, medicine: toMedicine(row), message: 'Medicine added. Patients can now find it in the search.' });
  });

  // PUT /api/company/medicines/:id  (all fields)
  router.put('/medicines/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Medicine not found.');
    const { ok, errors, values } = validateMedicine(req.body, { manufacturer: req.company.name });
    if (!ok) throw new HttpError(400, 'Please check the highlighted fields.', errors);
    let rows;
    try {
      ({ rows } = await query(
        `UPDATE medicines SET brand=$1, formula=$2, strength=$3, form=$4, manufacturer=$5, pack=$6, price=$7, updated_at=now()
         WHERE id = $8 AND company_id = $9 AND deleted_at IS NULL RETURNING ${COLUMNS}`,
        [values.brand, values.formula, values.strength, values.form, values.manufacturer, values.pack, values.price, id, req.company.id],
      ));
    } catch (error) {
      if (error?.code === '23505') throw duplicate();
      throw error;
    }
    if (!rows.length) throw new HttpError(404, 'Medicine not found.');
    await audit(req, 'medicine.updated', { targetType: 'medicine', targetId: id, details: { brand: values.brand, price: values.price } });
    res.json({ ok: true, medicine: toMedicine(rows[0]), message: 'Medicine updated.' });
  });

  // DELETE /api/company/medicines/:id  ->  soft delete (doctor reviews that mention it still work)
  router.delete('/medicines/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw new HttpError(404, 'Medicine not found.');
    const { rowCount } = await query(
      'UPDATE medicines SET deleted_at = now(), updated_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL',
      [id, req.company.id],
    );
    if (!rowCount) throw new HttpError(404, 'Medicine not found.');
    await audit(req, 'medicine.deleted', { targetType: 'medicine', targetId: id });
    res.json({ ok: true, id, message: 'Medicine deleted. It no longer appears in the search.' });
  });

  // POST /api/company/medicines/import/preview  and  /import   { csv: "<file text>" }
  mountImportRoutes(router, '/medicines', req => ({ companyId: req.company.id, manufacturer: req.company.name }));

  return router;
}
