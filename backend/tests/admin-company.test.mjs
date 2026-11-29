// Admin + Pharma company modules: registration, approval, RBAC, IDOR, company medicines,
// CSV price-list import (company and admin), the single public search, audit logs.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DOCTOR, PATIENT, startServer } from './helpers.mjs';
import { ensureAdminAccount } from '../src/db.js';

const ADMIN = { email: 'admin@genmed.test', password: 'Secure2026Gm' };
const companyBody = (n, extra = {}) => ({
  companyName: `Sample Pharma ${n}`, contactName: ['Usman Ali', 'Sana Tariq', 'Imran Shah', 'Hina Akbar', 'Kamran Butt', 'Nadia Iqbal'][n - 1],
  email: `company${n}@example.com`, phone: '0300-1234567', address: `Plot ${n}, Industrial Estate`, city: 'Lahore',
  licenseNumber: `DML-2026-00${n}`, password: `Medic${n}Store2026`, ...extra,
});
const med = (extra = {}) => ({ brand: 'Fevrol', formula: 'Paracetamol', strength: '500 mg', form: 'Tablet', pack: '10 tablets', price: 25, ...extra });

let api; let admin; let patient; let doctor; let companyA; let companyB;
const ids = {};

async function approvedCompany(n) {
  const reg = await api.call('POST', '/api/auth/register/company', { body: companyBody(n) });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { rows: [c] } = await api.query(
    'SELECT c.id FROM companies c JOIN users u ON u.id = c.user_id WHERE u.email = $1', [`company${n}@example.com`],
  );
  assert.equal((await api.call('PATCH', `/api/admin/companies/${c.id}`, { token: admin, body: { action: 'approve' } })).status, 200);
  return { id: c.id, token: await api.login({ email: `company${n}@example.com`, password: `Medic${n}Store2026` }) };
}
const publicSearch = async () => (await api.call('GET', '/api/medicines')).data.medicines;

before(async () => {
  api = await startServer();
  await ensureAdminAccount({ ADMIN_NAME: 'Test Admin', ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password }, 4);
  [admin, patient, doctor] = await Promise.all([api.login(ADMIN), api.login(PATIENT), api.login(DOCTOR)]);
  const a = await approvedCompany(1); const b = await approvedCompany(2);
  [ids.companyA, companyA, ids.companyB, companyB] = [a.id, a.token, b.id, b.token];
});
after(() => api.close());

// ---------------------------------------------------------------- registration and login
test('REGISTER: company sign-up creates role company with status pending; role/status in the body are ignored', async () => {
  const res = await api.call('POST', '/api/auth/register/company', { body: companyBody(3, { role: 'admin', status: 'approved' }) });
  assert.equal(res.status, 201);
  assert.deepEqual({ status: res.data.status, token: res.data.token }, { status: 'pending', token: undefined });
  const { rows: [row] } = await api.query(
    `SELECT u.role, c.status, c.license_number, u.password_hash FROM users u JOIN companies c ON c.user_id = u.id
     WHERE u.email = 'company3@example.com'`);
  assert.deepEqual({ role: row.role, status: row.status, license: row.license_number }, { role: 'company', status: 'pending', license: 'DML-2026-003' });
  assert.match(row.password_hash, /^\$2[aby]\$/);
});

test('REGISTER: company fields are validated on the server and duplicates are refused', async () => {
  const bad = await api.call('POST', '/api/auth/register/company', {
    body: companyBody(4, { companyName: '<script>x</script>', phone: 'abc', city: '', licenseNumber: 'x', address: '1' }),
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.data.errors).sort(), ['address', 'city', 'companyName', 'licenseNumber', 'phone']);
  const dupLicense = await api.call('POST', '/api/auth/register/company', { body: companyBody(5, { licenseNumber: 'dml-2026-001' }) });
  assert.equal(dupLicense.status, 409);
  assert.ok(dupLicense.data.errors.licenseNumber);
  assert.equal((await api.call('POST', '/api/auth/register/company', { body: companyBody(6, { email: 'PATIENT@example.com' }) })).status, 409);
  assert.equal((await api.call('POST', '/api/auth/register/pharmacy', { body: companyBody(6) })).status, 404, 'old pharmacy sign-up is gone');
});

test('REGISTER: doctor and admin can never be created through sign-up', async () => {
  for (const role of ['doctor', 'admin']) {
    const res = await api.call('POST', '/api/auth/register', { body: { name: 'Mallory Role', email: `mallory.${role}@example.com`, password: 'Mallory2026Pass', role } });
    assert.equal(res.data.user.role, 'patient');
  }
  const { rows: [{ n }] } = await api.query("SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin'");
  assert.equal(n, 1, 'only the seeded admin exists');
});

test('LOGIN: a pending company gets 403 "waiting for admin approval" and no token', async () => {
  const res = await api.call('POST', '/api/auth/login', { body: { email: 'company3@example.com', password: 'Medic3Store2026' } });
  assert.equal(res.status, 403);
  assert.equal(res.data.message, 'Your account is waiting for admin approval.');
  assert.equal(res.data.accountStatus, 'pending');
  assert.equal(res.data.token, undefined);
  const wrong = await api.call('POST', '/api/auth/login', { body: { email: 'company3@example.com', password: 'WrongPass123' } });
  assert.equal(wrong.status, 401, 'a wrong password still gets the generic 401');
});

test('LOGIN: a rejected company sees the rejection and the admin\'s reason; states cannot be skipped', async () => {
  const { rows: [c] } = await api.query("SELECT c.id FROM companies c JOIN users u ON u.id = c.user_id WHERE u.email = 'company3@example.com'");
  assert.equal((await api.call('PATCH', `/api/admin/companies/${c.id}`, { token: admin, body: { action: 'reject', reason: 'Licence could not be verified with DRAP.' } })).status, 200);
  const res = await api.call('POST', '/api/auth/login', { body: { email: 'company3@example.com', password: 'Medic3Store2026' } });
  assert.equal(res.status, 403);
  assert.deepEqual({ s: res.data.accountStatus, r: res.data.reason }, { s: 'rejected', r: 'Licence could not be verified with DRAP.' });
  assert.equal((await api.call('PATCH', `/api/admin/companies/${c.id}`, { token: admin, body: { action: 'approve' } })).status, 409);
});

// ---------------------------------------------------------------- RBAC
test('RBAC: only the admin can call admin endpoints', async () => {
  for (const path of ['/api/admin/overview', '/api/admin/companies', '/api/admin/medicines', '/api/admin/logs']) {
    assert.equal((await api.call('GET', path)).status, 401, path);
    for (const token of [patient, doctor, companyA]) assert.equal((await api.call('GET', path, { token })).status, 403, path);
    assert.equal((await api.call('GET', path, { token: admin })).status, 200, path);
  }
  assert.equal((await api.call('PATCH', `/api/admin/companies/${ids.companyB}`, { token: companyA, body: { action: 'suspend' } })).status, 403);
  assert.equal((await api.call('POST', '/api/admin/medicines/import/preview', { token: companyA, body: { csv: 'a' } })).status, 403);
});

test('RBAC: patients, the doctor and the admin cannot use company endpoints', async () => {
  for (const token of [patient, doctor, admin]) {
    assert.equal((await api.call('GET', '/api/company/medicines', { token })).status, 403);
    assert.equal((await api.call('POST', '/api/company/medicines', { token, body: med() })).status, 403);
    assert.equal((await api.call('POST', '/api/company/medicines/import/preview', { token, body: { csv: 'x' } })).status, 403);
  }
  assert.equal((await api.call('GET', '/api/company/medicines')).status, 401);
  for (const path of ['/api/pharmacy/listings', '/api/availability?medicineId=2']) {
    assert.equal((await api.call('GET', path, { token: companyA })).status, 404, `${path} no longer exists`);
  }
});

// ---------------------------------------------------------------- company medicines + IDOR
test('COMPANY: adds a medicine one by one; the manufacturer is always the company\'s own name', async () => {
  const res = await api.call('POST', '/api/company/medicines', { token: companyA, body: med({ manufacturer: 'Sample Pharma 2' }) });
  assert.equal(res.status, 201);
  ids.medA = res.data.medicine.id;
  assert.equal(res.data.medicine.manufacturer, 'Sample Pharma 1', 'cannot pose as another company');
  const { rows: [row] } = await api.query('SELECT company_id FROM medicines WHERE id = $1', [ids.medA]);
  assert.equal(row.company_id, ids.companyA);
  assert.equal((await api.call('POST', '/api/company/medicines', { token: companyA, body: med() })).status, 409, 'duplicate product');
  for (const body of [med({ brand: '<img src=x>' }), med({ price: -1 }), med({ price: 4.5 }), med({ price: '25' }), med({ formula: '' }), med({ brand: '=HYPERLINK("x")' })]) {
    assert.equal((await api.call('POST', '/api/company/medicines', { token: companyA, body })).status, 400, JSON.stringify(body).slice(0, 50));
  }
  const mine = await api.call('GET', '/api/company/medicines', { token: companyA });
  assert.deepEqual(mine.data.medicines.map(m => m.id), [ids.medA]);
  // Another company may sell the same brand name: rows are per company.
  const b = await api.call('POST', '/api/company/medicines', { token: companyB, body: med({ price: 22 }) });
  assert.equal(b.status, 201);
  ids.medB = b.data.medicine.id;
});

test('IDOR: a company cannot edit or delete another company\'s or the admin\'s medicines (404, unchanged)', async () => {
  for (const id of [ids.medB, 1]) {
    assert.equal((await api.call('PUT', `/api/company/medicines/${id}`, { token: companyA, body: med({ price: 1 }) })).status, 404, `id ${id}`);
    assert.equal((await api.call('DELETE', `/api/company/medicines/${id}`, { token: companyA })).status, 404, `id ${id}`);
  }
  const { rows } = await api.query('SELECT id, price, deleted_at FROM medicines WHERE id = ANY($1::int[]) ORDER BY id', [[1, ids.medB]]);
  assert.ok(rows.every(r => r.deleted_at === null));
  assert.equal(rows.find(r => r.id === ids.medB).price, 22);
});

test('COMPANY: edits a price, and deleting hides the medicine from the public search', async () => {
  const edit = await api.call('PUT', `/api/company/medicines/${ids.medA}`, { token: companyA, body: med({ price: 21 }) });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.medicine.price, 21);
  assert.equal((await publicSearch()).find(m => m.id === ids.medA).price, 21);
  const extra = await api.call('POST', '/api/company/medicines', { token: companyA, body: med({ strength: '650 mg', price: 30 }) });
  assert.equal((await api.call('DELETE', `/api/company/medicines/${extra.data.medicine.id}`, { token: companyA })).status, 200);
  assert.equal((await publicSearch()).some(m => m.id === extra.data.medicine.id), false);
  assert.equal((await api.call('DELETE', `/api/company/medicines/${extra.data.medicine.id}`, { token: companyA })).status, 404);
});

// ---------------------------------------------------------------- CSV import
const CSV = [
  'Brand Name,Generic Name,Strength,Dosage Form,Pack Size,MRP',
  'Fevrol,Paracetamol,500 mg,Tablet,10 tablets,Rs 19',        // existing -> price update 21 -> 19
  '"Fevrol Extra","Paracetamol, Caffeine",500 mg,Tablet,20 tablets,"1,250"', // new, quoted comma
  'Cofix,Dextromethorphan,15 mg,Syrup,120 ml,95.00',          // new
  'Bad<script>,Paracetamol,500 mg,Tablet,10 tablets,10',      // invalid brand
  'Cofix,Dextromethorphan,15 mg,Syrup,120 ml,90',             // duplicate in file
  'Nopricex,Ibuprofen,200 mg,Tablet,10 tablets,free',         // invalid price
].join('\r\n');

test('IMPORT: preview shows each medicine and its price, flags errors, and saves nothing', async () => {
  const res = await api.call('POST', '/api/company/medicines/import/preview', { token: companyA, body: { csv: CSV } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(res.data.summary, { total: 6, new: 2, update: 1, same: 0, invalid: 3 });
  const [r1, r2, r3, r4, r5, r6] = res.data.rows;
  assert.deepEqual({ s: r1.status, p: r1.price, old: r1.oldPrice }, { s: 'update', p: 19, old: 21 });
  assert.deepEqual({ s: r2.status, b: r2.brand, f: r2.formula, p: r2.price, m: r2.manufacturer }, { s: 'new', b: 'Fevrol Extra', f: 'Paracetamol, Caffeine', p: 1250, m: 'Sample Pharma 1' });
  assert.deepEqual({ s: r3.status, p: r3.price, line: r3.line }, { s: 'new', p: 95, line: 4 });
  assert.equal(r4.status, 'error'); assert.ok(r4.errors.brand);
  assert.equal(r5.status, 'error'); assert.match(r5.errors.brand, /more than once/);
  assert.equal(r6.status, 'error'); assert.ok(r6.errors.price);
  const { rows: [{ n }] } = await api.query('SELECT COUNT(*)::int AS n FROM medicines WHERE company_id = $1 AND deleted_at IS NULL', [ids.companyA]);
  assert.equal(n, 1, 'preview did not save anything');
});

test('IMPORT: importing saves valid rows only, updates prices, and re-importing changes nothing', async () => {
  const res = await api.call('POST', '/api/company/medicines/import', { token: companyA, body: { csv: CSV } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.summary, { total: 6, new: 2, update: 1, same: 0, invalid: 3 });
  const mine = (await api.call('GET', '/api/company/medicines', { token: companyA })).data.medicines;
  assert.deepEqual(mine.map(m => `${m.brand}:${m.price}`).sort(), ['Cofix:95', 'Fevrol Extra:1250', 'Fevrol:19']);
  assert.ok(mine.every(m => m.manufacturer === 'Sample Pharma 1'));
  const again = await api.call('POST', '/api/company/medicines/import', { token: companyA, body: { csv: CSV } });
  assert.deepEqual(again.data.summary, { total: 6, new: 0, update: 0, same: 3, invalid: 3 });
  // Company B's own "Fevrol" (Rs 22) was not touched by company A's file.
  const { rows: [b] } = await api.query('SELECT price, company_id FROM medicines WHERE id = $1', [ids.medB]);
  assert.deepEqual({ p: b.price, c: b.company_id }, { p: 22, c: ids.companyB });
});

test('IMPORT: bad files are refused with a clear message', async () => {
  const cases = [
    [{ csv: '' }, /empty/],
    [{ csv: 'Brand,Price\nFevrol,10' }, /Missing column/],
    [{ csv: 'Brand,Formula,Strength,Form,Pack,Price' }, /at least one medicine/],
    [{ csv: 42 }, /empty/],
    [{}, /empty/],
  ];
  for (const [body, message] of cases) {
    const res = await api.call('POST', '/api/company/medicines/import/preview', { token: companyA, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
    assert.match(res.data.message, message);
  }
  const rows = ['Brand,Formula,Strength,Form,Pack,Price', ...Array.from({ length: 1001 }, (_, i) => `Brand${i},Paracetamol,500 mg,Tablet,10 tablets,10`)];
  assert.match((await api.call('POST', '/api/company/medicines/import/preview', { token: companyA, body: { csv: rows.join('\n') } })).data.message, /more than 1000/);
  const huge = await api.call('POST', '/api/company/medicines/import/preview', { token: companyA, body: { csv: 'x'.repeat(1_100_000) } });
  assert.equal(huge.status, 413, 'body larger than 1 MB');
  assert.equal((await api.call('POST', '/api/company/medicines', { token: companyA, body: { ...med(), padding: 'x'.repeat(20_000) } })).status, 413, 'other endpoints keep the 10 KB limit');
});

test('IMPORT (admin): needs a manufacturer column and adds to the GenMed catalogue', async () => {
  const noMaker = await api.call('POST', '/api/admin/medicines/import/preview', { token: admin, body: { csv: 'Brand,Formula,Strength,Form,Pack,Price\nZentra,Cetirizine,10 mg,Tablet,10 tablets,60' } });
  assert.equal(noMaker.status, 400);
  assert.match(noMaker.data.message, /manufacturer/);
  const csv = 'Brand,Formula,Strength,Form,Pack,Price,Manufacturer\nZentra,Cetirizine,10 mg,Tablet,10 tablets,60,Sample Labs';
  const res = await api.call('POST', '/api/admin/medicines/import', { token: admin, body: { csv } });
  assert.equal(res.status, 200);
  assert.equal(res.data.summary.new, 1);
  const { rows: [row] } = await api.query("SELECT company_id, manufacturer FROM medicines WHERE brand = 'Zentra'");
  assert.deepEqual({ c: row.company_id, m: row.manufacturer }, { c: null, m: 'Sample Labs' });
});

// ---------------------------------------------------------------- the one public search
test('SEARCH: one public search lists admin and approved-company medicines, cheapest first, without login', async () => {
  const res = await api.call('GET', '/api/medicines');
  assert.equal(res.status, 200);
  const list = res.data.medicines;
  const prices = list.map(m => m.price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b), 'cheapest first');
  assert.ok(list.some(m => m.manufacturer === 'Sample Pharma 1'), 'company medicines are included');
  assert.ok(list.some(m => m.id === 1), 'admin / sample medicines are included');
  assert.doesNotMatch(JSON.stringify(res.data), /company_id|deleted|@example\.com|license/i, 'no internal fields');
  // The same product (brand + strength + form + pack) from two companies: only the cheaper one.
  const fevrols = list.filter(m => m.brand === 'Fevrol');
  assert.deepEqual(fevrols.map(m => [m.id, m.price]), [[ids.medA, 19]]);
});

test('SEARCH: the same medicine from the admin and a company is shown once, at the lower price', async () => {
  // Sample data: Panadol 500 mg Tablet 10 tablets at Rs 40 (admin). Company B lists it at Rs 35,
  // written with different letter case and spacing ("500mg" without a space).
  const res = await api.call('POST', '/api/company/medicines', { token: companyB, body: { brand: 'PANADOL', formula: 'Paracetamol', strength: '500mg', form: 'tablet', pack: '10 Tablets', price: 35 } });
  assert.equal(res.status, 201);
  let panadol = (await publicSearch()).filter(m => m.brand.toLowerCase() === 'panadol');
  assert.deepEqual(panadol.map(m => [m.price, m.manufacturer]), [[35, 'Sample Pharma 2']]);
  // If the company's price goes above the admin's, the admin's (cheaper) Panadol is shown instead.
  await api.call('PUT', `/api/company/medicines/${res.data.medicine.id}`, { token: companyB, body: { brand: 'Panadol', formula: 'Paracetamol', strength: '500 mg', form: 'Tablet', pack: '10 tablets', price: 45 } });
  panadol = (await publicSearch()).filter(m => m.brand.toLowerCase() === 'panadol');
  assert.deepEqual(panadol.map(m => m.price), [40]);
  await api.call('DELETE', `/api/company/medicines/${res.data.medicine.id}`, { token: companyB });
  // Different products (another pack or strength) are still listed separately.
  const ids2 = new Set((await publicSearch()).map(m => `${m.brand}|${m.strength}|${m.form}|${m.pack}`.toLowerCase().replace(/\s+/g, '')));
  assert.equal(ids2.size, (await publicSearch()).length, 'every search row is a different product');
});

test('SUSPEND: a suspended company is locked out at once; its medicines leave the search and the next cheapest is shown', async () => {
  // Company A has the cheapest Fevrol (Rs 19); company B's costs Rs 22.
  assert.equal((await api.call('PATCH', `/api/admin/companies/${ids.companyA}`, { token: admin, body: { action: 'suspend', reason: 'Inspection pending.' } })).status, 200);
  const res = await api.call('GET', '/api/company/medicines', { token: companyA }); // old token still valid
  assert.equal(res.status, 403);
  assert.match(res.data.message, /suspended/);
  let fevrol = (await publicSearch()).filter(m => m.brand === 'Fevrol');
  assert.deepEqual(fevrol.map(m => [m.id, m.price]), [[ids.medB, 22]], 'B is shown while A is suspended');
  assert.equal((await api.call('PATCH', `/api/admin/companies/${ids.companyA}`, { token: admin, body: { action: 'reactivate' } })).status, 200);
  fevrol = (await publicSearch()).filter(m => m.brand === 'Fevrol');
  assert.deepEqual(fevrol.map(m => [m.id, m.price]), [[ids.medA, 19]], 'A is the cheapest again');
});

test('PRIVACY: company responses never contain patient data, review requests or doctor notes', async () => {
  for (const path of ['/api/company/me', '/api/company/medicines']) {
    const res = await api.call('GET', path, { token: companyA });
    assert.equal(res.status, 200);
    assert.doesNotMatch(JSON.stringify(res.data), /patient|internalNote|review|@example\.com/i, path);
  }
});

// ---------------------------------------------------------------- admin medicines, overview, logs
test('ADMIN MEDICINES: add, search, edit, soft delete and restore; company medicines show their company', async () => {
  const body = { brand: 'Test Brand', formula: 'Cetirizine', strength: '10 mg', form: 'Tablet', manufacturer: 'Sample Labs', pack: '10 tablets', price: 120 };
  const created = await api.call('POST', '/api/admin/medicines', { token: admin, body });
  assert.equal(created.status, 201);
  const id = created.data.medicine.id;
  assert.equal((await api.call('POST', '/api/admin/medicines', { token: admin, body })).status, 409, 'duplicate');
  assert.ok((await api.call('POST', '/api/admin/medicines', { token: admin, body: { ...body, brand: '<img src=x>', price: -5 } })).data.errors.brand);
  assert.deepEqual((await api.call('GET', '/api/admin/medicines?q=test%20bra', { token: admin })).data.medicines.map(m => m.id), [id]);
  assert.equal((await api.call('GET', `/api/admin/medicines?q=${encodeURIComponent('%')}`, { token: admin })).data.medicines.length, 0, 'LIKE wildcards are escaped');
  assert.equal((await api.call('PUT', `/api/admin/medicines/${id}`, { token: admin, body: { ...body, price: 99 } })).data.medicine.price, 99);
  const all = (await api.call('GET', '/api/admin/medicines', { token: admin })).data.medicines;
  assert.equal(all.find(m => m.id === ids.medA).companyName, 'Sample Pharma 1');
  assert.equal(all.find(m => m.id === id).companyName, null);

  assert.equal((await api.call('DELETE', `/api/admin/medicines/${id}`, { token: admin })).status, 200);
  assert.equal((await publicSearch()).some(m => m.id === id), false, 'hidden from the public search');
  const { rows } = await api.query('SELECT deleted_at FROM medicines WHERE id = $1', [id]);
  assert.ok(rows[0].deleted_at, 'row kept (soft delete)');
  assert.equal((await api.call('POST', `/api/admin/medicines/${id}/restore`, { token: admin })).status, 200);
  assert.equal((await publicSearch()).some(m => m.id === id), true);
});

test('ADMIN OVERVIEW: counts of patients, companies, company medicines and doctor confirmations', async () => {
  const res = await api.call('GET', '/api/admin/overview', { token: admin });
  assert.equal(res.status, 200);
  const { rows: [{ n: patients }] } = await api.query("SELECT COUNT(*)::int AS n FROM users WHERE role = 'patient'");
  const { rows: [{ n: companyMeds }] } = await api.query('SELECT COUNT(*)::int AS n FROM medicines WHERE company_id IS NOT NULL AND deleted_at IS NULL');
  assert.equal(res.data.overview.patients, patients);
  assert.equal(res.data.overview.companiesApproved, 2);
  assert.equal(res.data.overview.companiesInactive, 1, 'the rejected one');
  assert.equal(res.data.overview.companyMedicines, companyMeds);
  assert.equal(typeof res.data.overview.doctorConfirmations, 'number');
  const companies = (await api.call('GET', '/api/admin/companies?status=approved', { token: admin })).data.companies;
  assert.equal(companies.find(c => c.id === ids.companyA).medicines, 3);
});

test('AUDIT LOGS: key actions are logged with filters and pagination, and no secrets are stored', async () => {
  await api.call('POST', '/api/auth/login', { body: { email: 'patient@example.com', password: 'WrongPass999' } });
  const failed = await api.call('GET', '/api/admin/logs?action=login.failed&user=patient%40example', { token: admin });
  assert.equal(failed.status, 200);
  assert.ok(failed.data.logs.length >= 1);
  assert.ok(failed.data.logs.every(l => l.action === 'login.failed' && l.actorEmail.includes('patient@example')));
  for (const action of ['login.success', 'company.approved', 'company.rejected', 'company.suspended', 'medicine.created', 'medicine.imported', 'medicine.deleted', 'register.company']) {
    assert.ok((await api.call('GET', `/api/admin/logs?action=${action}`, { token: admin })).data.total > 0, action);
  }
  const imported = (await api.call('GET', '/api/admin/logs?action=medicine.imported', { token: admin })).data.logs[0];
  assert.equal(typeof imported.details.new, 'number', 'import summary is logged');
  const page = await api.call('GET', '/api/admin/logs?pageSize=2&page=2', { token: admin });
  assert.equal(page.data.logs.length, 2);
  const today = new Date().toISOString().slice(0, 10);
  assert.ok((await api.call('GET', `/api/admin/logs?from=${today}&to=${today}`, { token: admin })).data.total > 0);
  assert.equal((await api.call('GET', '/api/admin/logs?from=1900-01-01&to=1900-01-02', { token: admin })).data.total, 0);
  for (const q of ['action=drop', 'action=pharmacy.approved', 'from=yesterday', 'pageSize=500', 'page=0']) {
    assert.equal((await api.call('GET', `/api/admin/logs?${q}`, { token: admin })).status, 400, q);
  }
  const { rows: [{ dump }] } = await api.query("SELECT COALESCE(string_agg(details::text || actor_email, ' '), '') AS dump FROM audit_logs");
  for (const secret of ['WrongPass999', 'Medic1Store2026', ADMIN.password, 'PatientPass1', 'eyJ']) {
    assert.equal(dump.includes(secret), false, `audit log must not contain ${secret.slice(0, 3)}…`);
  }
});

// ---------------------------------------------------------------- company search + removing an uploaded file
test('COMPANY SEARCH: a company searches its own medicines by brand, formula or strength', async () => {
  const find = async q => (await api.call('GET', `/api/company/medicines?q=${encodeURIComponent(q)}`, { token: companyA })).data.medicines.map(m => m.brand).sort();
  assert.deepEqual(await find('cofix'), ['Cofix']);
  assert.deepEqual(await find('Dextro'), ['Cofix'], 'by formula');
  assert.deepEqual(await find('500 mg'), ['Fevrol', 'Fevrol Extra'], 'by strength');
  assert.deepEqual(await find(''), ['Cofix', 'Fevrol', 'Fevrol Extra'], 'empty search = all own medicines');
  assert.deepEqual(await find('%'), [], 'LIKE wildcards are escaped');
  assert.deepEqual(await find('Panadol'), [], 'other owners\' medicines are never searched');
  assert.equal((await api.call('GET', `/api/company/medicines?q=${'x'.repeat(81)}`, { token: companyA })).status, 400);
  assert.equal((await api.call('GET', '/api/company/medicines?q=a&q=b', { token: companyA })).status, 400);
});

test('REMOVE UPLOAD: removing a whole file deletes the medicines it added and restores the prices it changed', async () => {
  const csv = 'Brand,Formula,Strength,Form,Pack,Price\nRemova One,Cetirizine,10 mg,Tablet,10 tablets,55\nRemova Two,Loratadine,10 mg,Tablet,10 tablets,65\nCofix,Dextromethorphan,15 mg,Syrup,120 ml,99';
  const imp = await api.call('POST', '/api/company/medicines/import', { token: companyA, body: { csv, fileName: 'C:\\fakepath\\allergy <list>.csv' } });
  assert.equal(imp.status, 200);
  assert.deepEqual(imp.data.summary, { total: 3, new: 2, update: 1, same: 0, invalid: 0 });
  let search = await publicSearch();
  assert.ok(search.some(m => m.brand === 'Remova One'), 'added to the search');

  const history = (await api.call('GET', '/api/company/medicines/imports', { token: companyA })).data.imports;
  const entry = history.find(h => h.id === imp.data.importId);
  assert.deepEqual({ name: entry.fileName, added: entry.added, updated: entry.updated, removed: entry.removedAt },
    { name: 'allergy _list_.csv', added: 2, updated: 1, removed: null }, 'safe base file name is stored');
  assert.ok(history.length >= 3, 'earlier uploads are listed too');

  // Another company and the admin cannot remove it (404) and do not see it in their history.
  assert.equal((await api.call('DELETE', `/api/company/medicines/imports/${imp.data.importId}`, { token: companyB })).status, 404);
  assert.equal((await api.call('DELETE', `/api/admin/medicines/imports/${imp.data.importId}`, { token: admin })).status, 404);
  assert.equal((await api.call('GET', '/api/company/medicines/imports', { token: companyB })).data.imports.some(h => h.id === imp.data.importId), false);
  for (const token of [patient, doctor]) assert.equal((await api.call('DELETE', `/api/company/medicines/imports/${imp.data.importId}`, { token })).status, 403);

  const del = await api.call('DELETE', `/api/company/medicines/imports/${imp.data.importId}`, { token: companyA });
  assert.equal(del.status, 200);
  assert.deepEqual({ removed: del.data.removed, restored: del.data.restored }, { removed: 2, restored: 1 });
  const mine = (await api.call('GET', '/api/company/medicines', { token: companyA })).data.medicines;
  assert.equal(mine.some(m => m.brand.startsWith('Remova')), false, 'added medicines are gone');
  assert.equal(mine.find(m => m.brand === 'Cofix').price, 95, 'changed price is back to the old one');
  search = await publicSearch();
  assert.equal(search.some(m => m.brand.startsWith('Remova')), false, 'gone from the public search');
  assert.equal((await api.call('DELETE', `/api/company/medicines/imports/${imp.data.importId}`, { token: companyA })).status, 404, 'cannot remove twice');
  const after = (await api.call('GET', '/api/company/medicines/imports', { token: companyA })).data.imports.find(h => h.id === imp.data.importId);
  assert.ok(after.removedAt, 'history shows it as removed');
  for (const bad of ['abc', '0', '-1', '99999']) {
    assert.equal((await api.call('DELETE', `/api/company/medicines/imports/${bad}`, { token: companyA })).status, 404, bad);
  }
});

test('REMOVE UPLOAD: a price changed again after the upload is kept; the admin removes its own uploads', async () => {
  const up = await api.call('POST', '/api/company/medicines/import', { token: companyA, body: { csv: 'Brand,Formula,Strength,Form,Pack,Price\nCofix,Dextromethorphan,15 mg,Syrup,120 ml,90', fileName: 'cofix.csv' } });
  assert.equal(up.data.summary.update, 1);
  const cofix = (await api.call('GET', '/api/company/medicines?q=cofix', { token: companyA })).data.medicines[0];
  await api.call('PUT', `/api/company/medicines/${cofix.id}`, { token: companyA, body: { brand: 'Cofix', formula: 'Dextromethorphan', strength: '15 mg', form: 'Syrup', pack: '120 ml', price: 88 } });
  const del = await api.call('DELETE', `/api/company/medicines/imports/${up.data.importId}`, { token: companyA });
  assert.deepEqual({ removed: del.data.removed, restored: del.data.restored }, { removed: 0, restored: 0 });
  assert.equal((await api.call('GET', '/api/company/medicines?q=cofix', { token: companyA })).data.medicines[0].price, 88, 'the newer manual price is kept');

  const adminUp = await api.call('POST', '/api/admin/medicines/import', { token: admin, body: { csv: 'Brand,Formula,Strength,Form,Pack,Price,Manufacturer\nAdminRemova,Cetirizine,10 mg,Tablet,10 tablets,70,Sample Labs', fileName: 'admin.csv' } });
  assert.equal(adminUp.status, 200);
  assert.ok((await api.call('GET', '/api/admin/medicines/imports', { token: admin })).data.imports.some(h => h.id === adminUp.data.importId));
  assert.equal((await api.call('GET', '/api/admin/medicines/imports', { token: admin })).data.imports.some(h => h.fileName === 'cofix.csv'), false, 'admin history lists admin uploads only');
  assert.equal((await api.call('DELETE', `/api/company/medicines/imports/${adminUp.data.importId}`, { token: companyA })).status, 404);
  assert.equal((await api.call('DELETE', `/api/admin/medicines/imports/${adminUp.data.importId}`, { token: admin })).status, 200);
  assert.equal((await publicSearch()).some(m => m.brand === 'AdminRemova'), false);
  const logs = await api.call('GET', '/api/admin/logs?action=medicine.import_removed', { token: admin });
  assert.ok(logs.data.total >= 3, 'removals are in the audit log');
});