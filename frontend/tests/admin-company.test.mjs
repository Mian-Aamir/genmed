// Admin + Pharma company modules: browser validation matches the server, the price-list file
// checks, role routing, the Register account types, and page safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  validateCompanyForm, validateMedicineForm, validatePriceListFile, priceListExample,
  companyActions, COMPANY_STATUS_FILTERS, PRICE_LIST_MAX_BYTES, IMPORT_STATUS_LABELS,
} from '../src/services/companyValidation.js';
import { dashboardPath, ROLES } from '../src/data/roles.js';
import { validateCompanyRegistration, validateMedicine, COMPANY_STATUSES } from '../../backend/src/validation.js';
import { IMPORT_MAX_BYTES, readPriceList } from '../../backend/src/medicineImport.js';

const company = {
  companyName: 'Sample Pharma Ltd', contactName: 'Usman Ali', email: 'contact@samplepharma.pk', phone: '0300-1234567',
  address: 'Plot 4, Industrial Estate', city: 'Lahore', licenseNumber: 'dml-2026-001', password: 'Medic1Store2026',
};

test('company sign-up: browser and server give identical results', () => {
  const cases = [
    company,
    { ...company, companyName: '<script>alert(1)</script>' },
    { ...company, phone: 'call me' },
    { ...company, licenseNumber: 'x' },
    { ...company, city: 'Lahore1' },
    { ...company, address: '' },
    { ...company, contactName: 'Al' },
    { ...company, password: 'weak' },
    {},
  ];
  for (const fields of cases) {
    const browser = validateCompanyForm({ ...fields, confirmPassword: fields.password });
    const server = validateCompanyRegistration(fields);
    assert.deepEqual(Object.keys(browser.errors).sort(), Object.keys(server.errors).sort(), JSON.stringify(fields).slice(0, 60));
  }
  assert.equal(validateCompanyForm({ ...company, confirmPassword: company.password }).values.licenseNumber, 'DML-2026-001');
  assert.equal(validateCompanyForm({ ...company, confirmPassword: 'different' }).errors.confirmPassword, 'Passwords do not match.');
});

test('medicine form matches the server; a company form never sends a manufacturer', () => {
  const med = { brand: 'Panadol', formula: 'Paracetamol', strength: '500 mg', form: 'Tablet', manufacturer: 'Haleon', pack: '10 tablets' };
  for (const [fields, serverFields] of [
    [{ ...med, price: '40' }, { ...med, price: 40 }],
    [{ ...med, brand: '<img src=x onerror=1>', price: '40' }, { ...med, brand: '<img src=x onerror=1>', price: 40 }],
    [{ ...med, brand: '=HYPERLINK("x")', price: '40' }, { ...med, brand: '=HYPERLINK("x")', price: 40 }],
    [{ ...med, price: '-5' }, { ...med, price: -5 }],
    [{ ...med, price: '4.5' }, { ...med, price: 4.5 }],
  ]) {
    assert.deepEqual(Object.keys(validateMedicineForm(fields).errors).sort(), Object.keys(validateMedicine(serverFields).errors).sort(), JSON.stringify(fields).slice(0, 50));
  }
  const asCompany = validateMedicineForm({ ...med, price: '40' }, { company: true });
  assert.equal(asCompany.ok, true);
  assert.equal('manufacturer' in asCompany.values, false);
  assert.equal(validateMedicineForm({ ...med, manufacturer: '', price: '40' }, { company: true }).ok, true);
});

test('price-list file: only .csv files up to the same 1 MB limit as the server', () => {
  assert.equal(PRICE_LIST_MAX_BYTES, IMPORT_MAX_BYTES);
  assert.equal(validatePriceListFile({ name: 'prices.csv', size: 2000 }).ok, true);
  assert.equal(validatePriceListFile({ name: 'PRICES.CSV', size: PRICE_LIST_MAX_BYTES }).ok, true);
  for (const file of [
    { name: 'prices.xlsx', size: 100 }, { name: 'prices.csv.exe', size: 100 }, { name: 'prices.csv', size: 0 },
    { name: 'prices.csv', size: PRICE_LIST_MAX_BYTES + 1 }, { name: 'noextension', size: 100 }, null, {},
  ]) {
    assert.equal(validatePriceListFile(file).ok, false, JSON.stringify(file));
  }
  assert.match(validatePriceListFile({ name: 'a.xlsx', size: 10 }).message, /Save As/);
});

test('the example file shown to users is accepted by the server parser', () => {
  const companyFile = readPriceList(priceListExample(), { manufacturer: 'Sample Pharma Ltd' });
  assert.equal(companyFile.ok, true);
  assert.deepEqual(companyFile.rows[0].errors, {});
  assert.equal(companyFile.rows[0].values.price, 40);
  const adminFile = readPriceList(priceListExample({ admin: true }));
  assert.equal(adminFile.ok, true);
  assert.equal(adminFile.rows[0].values.manufacturer, 'Haleon');
  assert.deepEqual(Object.keys(IMPORT_STATUS_LABELS).sort(), ['error', 'new', 'same', 'update']);
});

test('status filters and actions use exactly the server statuses', () => {
  assert.deepEqual(COMPANY_STATUS_FILTERS.slice(1), [...COMPANY_STATUSES]);
  assert.deepEqual(companyActions('pending'), ['approve', 'reject']);
  assert.deepEqual(companyActions('approved'), ['suspend']);
  assert.deepEqual(companyActions('suspended'), ['reactivate']);
  assert.deepEqual(companyActions('rejected'), []);
  assert.deepEqual(companyActions('anything'), []);
});

test('role routing: each role has its own dashboard and unknown roles fail closed', () => {
  assert.deepEqual([...ROLES], ['patient', 'doctor', 'company', 'admin']);
  assert.equal(dashboardPath('company'), '/company');
  assert.equal(dashboardPath('admin'), '/admin');
  for (const bad of ['pharmacy', 'superuser', '', undefined, 'constructor', '__proto__']) assert.equal(dashboardPath(bad), '/login', String(bad));
});

test('the Register page offers only Patient and Pharma company; Doctor and Admin are never selectable', async () => {
  const source = await readFile(new URL('../src/pages/Register.jsx', import.meta.url), 'utf8');
  const types = source.slice(source.indexOf('const ACCOUNT_TYPES'), source.indexOf('];', source.indexOf('const ACCOUNT_TYPES')));
  assert.deepEqual([...types.matchAll(/value: '(\w+)'/g)].map(m => m[1]), ['patient', 'company']);
  assert.doesNotMatch(source, /value=["']?(doctor|admin)|role:\s*['"](doctor|admin)/);
  assert.doesNotMatch(source, /\brole\b\s*:/, 'the form never sends a role field');
  assert.doesNotMatch(source, /pharmac/i, 'no pharmacist sign-up any more');
});

test('one search only: no pharmacy pages or routes are left', async () => {
  const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /pharmac/i);
  const navbar = await readFile(new URL('../src/components/Navbar.jsx', import.meta.url), 'utf8');
  assert.equal([...navbar.matchAll(/<NavLink to="\/search"/g)].length, 1, 'exactly one search link');
  assert.doesNotMatch(navbar, /pharmac/i);
});

test('new pages: no unsafe HTML sinks, browser storage, console logging or blocking dialogs', async () => {
  const files = ['../src/pages/AdminDashboard.jsx', '../src/pages/CompanyDashboard.jsx', '../src/components/MedicineImport.jsx', '../src/pages/Register.jsx', '../src/services/companyValidation.js'];
  for (const file of files) {
    const code = (await readFile(new URL(file, import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(|new Function/, file);
    assert.doesNotMatch(code, /localStorage|sessionStorage|document\.cookie/, file);
    assert.doesNotMatch(code, /console\./, file);
    assert.doesNotMatch(code, /window\.(confirm|alert|prompt)|\b(confirm|alert)\(/, file);
  }
  const companyPage = await readFile(new URL('../src/pages/CompanyDashboard.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(companyPage.replace(/^\s*\/\/.*$/gm, ''), /internalNote|\/reviews|\/requests/, 'companies never load patient data');
});

test('search groups ignore letter case and spaces, so "500mg" and "500 mg" are alternatives', async () => {
  const { comparisonKey } = await import('../src/services/medicineCatalog.js');
  const a = { formula: 'Paracetamol', strength: '500mg', form: 'Tablet', pack: '10 tablets' };
  const b = { formula: 'paracetamol', strength: '500 mg', form: 'tablet', pack: '10  Tablets' };
  assert.equal(comparisonKey(a), comparisonKey(b));
  assert.notEqual(comparisonKey(a), comparisonKey({ ...b, strength: '650 mg' }));
  assert.notEqual(comparisonKey(a), comparisonKey({ ...b, pack: '20 tablets' }));
});
test('uploaded files can be removed (with a confirmation step) and companies can search their medicines', async () => {
  const importer = await readFile(new URL('../src/components/MedicineImport.jsx', import.meta.url), 'utf8');
  assert.match(importer, /body: \{ csv: file\.text, fileName: file\.name \}/, 'the file name is sent for the upload history');
  assert.match(importer, /api\(`\$\{endpoint\}\/imports`/, 'loads the upload history');
  assert.match(importer, /api\(`\$\{endpoint\}\/imports\/\$\{upload\.id\}`, \{ method: 'DELETE' \}\)/, 'removes a whole upload');
  assert.match(importer, /Yes, remove file/, 'in-page confirmation before removing');
  const company = await readFile(new URL('../src/pages/CompanyDashboard.jsx', import.meta.url), 'utf8');
  assert.match(company, /\/company\/medicines\?q=\$\{encodeURIComponent\(search\)\}/, 'server-side search, encoded');
  assert.match(company, /role="search"/);
  const { cleanFileName } = await import('../../backend/src/medicineImport.js');
  assert.equal(cleanFileName('C:\\fakepath\\prices <2026>.csv'), 'prices _2026_.csv');
  assert.equal(cleanFileName('../../etc/passwd'), 'passwd');
  assert.equal(cleanFileName(''), 'price-list.csv');
  assert.equal(cleanFileName(42), 'price-list.csv');
  assert.equal(cleanFileName('a'.repeat(300)).length, 120);
});