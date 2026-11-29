// Admin + Pharma company modules: browser-side checks that mirror backend/src/validation.js, so
// the user gets instant feedback. SECURITY: the server validates everything again; these checks
// are only for usability and can never grant access.
import { validateRegistration } from './authValidation.js';

const PHONE_PATTERN = /^\+?[0-9][0-9 -]{6,18}$/;
const LICENSE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/-]{3,39}$/;
const BUSINESS_TEXT = /^[\p{L}0-9][\p{L}0-9 .,'&()/#-]*$/u;
const CITY_PATTERN = /^\p{L}[\p{L} .'-]*$/u;
const MEDICINE_TEXT = /^[\p{L}0-9][\p{L}0-9 .,'()/%+&-]*$/u;
const str = value => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
const done = (errors, values) => ({ ok: Object.keys(errors).length === 0, errors, values });
function textField(errors, key, value, min, max, pattern, label) {
  if (!value) errors[key] = `${label} is required.`;
  else if (value.length < min || value.length > max) errors[key] = `${label} must be between ${min} and ${max} characters.`;
  else if (pattern && !pattern.test(value)) errors[key] = `${label} contains characters that are not allowed.`;
}
const wholeNumber = value => (typeof value === 'number' ? value : (/^\d+$/.test(String(value ?? '').trim()) ? Number(String(value).trim()) : NaN));

/** Pharma company sign-up form. */
export function validateCompanyForm(fields) {
  const input = fields && typeof fields === 'object' ? fields : {};
  const base = validateRegistration({ name: input.contactName, email: input.email, password: input.password, confirmPassword: input.confirmPassword });
  const errors = {};
  if (base.errors.name) errors.contactName = base.errors.name.replace('Full name', 'Contact person');
  for (const key of ['email', 'password', 'confirmPassword']) if (base.errors[key]) errors[key] = base.errors[key];
  const values = {
    companyName: str(input.companyName), contactName: base.values.name, email: base.values.email,
    phone: str(input.phone), address: str(input.address), city: str(input.city),
    licenseNumber: str(input.licenseNumber).toUpperCase(), password: base.values.password,
  };
  textField(errors, 'companyName', values.companyName, 3, 100, BUSINESS_TEXT, 'Company name');
  if (!PHONE_PATTERN.test(values.phone)) errors.phone = 'Enter a valid phone number (7-20 digits, spaces or dashes).';
  textField(errors, 'address', values.address, 5, 200, BUSINESS_TEXT, 'Address');
  textField(errors, 'city', values.city, 2, 60, CITY_PATTERN, 'City');
  if (!LICENSE_PATTERN.test(values.licenseNumber)) errors.licenseNumber = 'Enter a valid licence number (4-40 letters, numbers, / or -).';
  return done(errors, values);
}

/**
 * Medicine form. With { company: true } there is no manufacturer field: the server always uses
 * the company's own name.
 */
export function validateMedicineForm(fields, { company = false } = {}) {
  const input = fields && typeof fields === 'object' ? fields : {};
  const values = {
    brand: str(input.brand), formula: str(input.formula), strength: str(input.strength), form: str(input.form),
    pack: str(input.pack), price: wholeNumber(input.price),
    ...(company ? {} : { manufacturer: str(input.manufacturer) }),
  };
  const errors = {};
  textField(errors, 'brand', values.brand, 2, 80, MEDICINE_TEXT, 'Brand name');
  textField(errors, 'formula', values.formula, 2, 120, MEDICINE_TEXT, 'Formula');
  textField(errors, 'strength', values.strength, 1, 40, MEDICINE_TEXT, 'Strength');
  textField(errors, 'form', values.form, 2, 40, MEDICINE_TEXT, 'Form');
  if (!company) textField(errors, 'manufacturer', values.manufacturer, 2, 80, MEDICINE_TEXT, 'Company');
  textField(errors, 'pack', values.pack, 1, 40, MEDICINE_TEXT, 'Pack size');
  if (!Number.isInteger(values.price) || values.price < 0 || values.price > 1_000_000) errors.price = 'Price must be a whole number of rupees between 0 and 1,000,000.';
  return done(errors, values);
}

// ---------------------------------------------------------------- price-list file
export const PRICE_LIST_MAX_BYTES = 1_000_000;
export const PRICE_LIST_COLUMNS = Object.freeze(['Brand', 'Formula', 'Strength', 'Form', 'Pack', 'Price']);
/** Example first lines shown to the user (the admin's file also needs a Manufacturer column). */
export function priceListExample({ admin = false } = {}) {
  const header = [...PRICE_LIST_COLUMNS, ...(admin ? ['Manufacturer'] : [])].join(',');
  const row = ['Panadol', 'Paracetamol', '500 mg', 'Tablet', '10 tablets', '40', ...(admin ? ['Haleon'] : [])].join(',');
  return `${header}\n${row}`;
}

/** Browser check before reading a file: a .csv text file of at most 1 MB. */
export function validatePriceListFile(file) {
  if (!file || typeof file.name !== 'string') return { ok: false, message: 'Choose a .csv file.' };
  if (!/\.csv$/i.test(file.name)) return { ok: false, message: 'Only .csv files are accepted. In Excel use File → Save As → CSV.' };
  if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, message: 'The file is empty.' };
  if (file.size > PRICE_LIST_MAX_BYTES) return { ok: false, message: 'The file is larger than 1 MB. Split it into smaller files.' };
  return { ok: true, message: '' };
}

export const IMPORT_STATUS_LABELS = Object.freeze({ new: 'New', update: 'Price change', same: 'No change', error: 'Error' });

export const COMPANY_STATUS_FILTERS = Object.freeze(['all', 'pending', 'approved', 'rejected', 'suspended']);
/** Admin actions available for each company status (the server enforces the same rules). */
export function companyActions(status) {
  if (status === 'pending') return ['approve', 'reject'];
  if (status === 'approved') return ['suspend'];
  if (status === 'suspended') return ['reactivate'];
  return [];
}
export const formatRupees = value => `Rs ${Number(value).toLocaleString('en-PK')}`;
