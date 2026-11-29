import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { dashboardPath } from '../data/roles';
import PasswordInput from '../components/PasswordInput';
import PasswordStrengthMeter from '../components/PasswordStrengthMeter';
import Icon from '../components/Icon';
import { PASSWORD_RULES, validateRegistration } from '../services/authValidation';
import { validateCompanyForm } from '../services/companyValidation';
import { safeReturnPath } from '../services/reviewHelpers';

// Activity 5 Task 5: call the instructor-provided browser global loaded by index.html.
function evaluatePasswordStrength(password) {
  // SECURITY: The helper is a plain <script> global, not an imported module. Fail safely if it is missing.
  if (typeof window.checkPasswordStrength !== 'function') return null;
  return window.checkPasswordStrength(password);
}

// SECURITY: Only these two account types exist in public sign-up. Doctor and Admin are never
// offered, and the server decides the role from the endpoint, not from anything in the form.
const ACCOUNT_TYPES = [
  { value: 'patient', label: 'Patient', icon: 'user', hint: 'Find cheaper alternatives and ask the doctor' },
  { value: 'company', label: 'Pharma company', icon: 'store', hint: 'List your medicines after admin approval' },
];

const COMPANY_FIELDS = [
  { name: 'companyName', label: 'Company name', autoComplete: 'organization', max: 100 },
  { name: 'contactName', label: 'Contact person', autoComplete: 'name', max: 80 },
  { name: 'email', label: 'Email address', type: 'email', autoComplete: 'email', max: 254 },
  { name: 'phone', label: 'Phone', type: 'tel', autoComplete: 'tel', max: 20 },
  { name: 'address', label: 'Address', autoComplete: 'street-address', max: 200 },
  { name: 'city', label: 'City', autoComplete: 'address-level2', max: 60 },
  { name: 'licenseNumber', label: 'DRAP drug manufacturing licence number', autoComplete: 'off', max: 40 },
];

export default function Register() {
  const { user, register, registerCompany } = useAuth();
  const [accountType, setAccountType] = useState('patient');
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [pendingMessage, setPendingMessage] = useState('');
  // SECURITY: Only the helper's result (level/score/message) is kept in state, never the password.
  const [strength, setStrength] = useState(null);
  const helperLoaded = typeof window.checkPasswordStrength === 'function';
  // After a patient sign-up started from "Ask the doctor", go back to that question (internal paths only).
  const returnTo = safeReturnPath(useLocation().state?.from);
  if (user) return <Navigate to={returnTo || dashboardPath(user.role)} replace />;
  const isCompany = accountType === 'company';

  function onPasswordChange(event) {
    // Activity 5 Task 5: evaluate on every entry or modification of the password.
    const value = event.target.value;
    setStrength(value ? evaluatePasswordStrength(value) : null);
    setErrors(previous => ({ ...previous, password: undefined }));
  }

  function chooseType(value) {
    setAccountType(value);
    setErrors({});
    setPendingMessage('');
  }

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    const form = event.currentTarget;
    const fields = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value)]));
    const validation = isCompany ? validateCompanyForm(fields) : validateRegistration({
      name: fields.name || '', email: fields.email || '', password: fields.password || '', confirmPassword: fields.confirmPassword || '',
    });
    const focusFirst = fieldErrors => form.elements.namedItem(Object.keys(fieldErrors)[0])?.focus();
    if (!validation.ok) {
      setErrors({ ...validation.errors, form: 'Please check the highlighted fields.' });
      focusFirst(validation.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    // Patient: POST /api/auth/register (signs in). Company: POST /api/auth/register/company
    // (status "pending", no sign-in). The server validates again and hashes the password.
    const result = isCompany
      ? await registerCompany(validation.values)
      : await register(validation.values.name, validation.values.email, validation.values.password);
    setSubmitting(false);
    if (!result.ok) {
      setErrors({ ...(result.errors || {}), form: result.message });
      if (result.errors) focusFirst(result.errors);
      return;
    }
    // SECURITY: Clear the password fields once they are no longer needed.
    form.reset();
    setStrength(null);
    if (isCompany) setPendingMessage(result.message || 'Your account is waiting for admin approval.');
  }

  const field = ({ name, label, type = 'text', autoComplete, max }) => (
    <div className="field" key={name}>
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} type={type} autoComplete={autoComplete} maxLength={max} required
        aria-invalid={Boolean(errors[name])} aria-describedby={`${name}-error`}
        onChange={() => setErrors(previous => ({ ...previous, [name]: undefined }))} />
      <span id={`${name}-error`} className="field-error">{errors[name]}</span>
    </div>
  );

  return <section className="container auth-layout">
    <aside className="auth-story">
      <span className="eyebrow">GENMED · CREATE YOUR ACCOUNT</span>
      <h1>Affordable medicine,<br /><em>clearer choices.</em></h1>
      <p>Patients search one list of medicines from GenMed and approved pharma companies, see the cheapest option first and ask the GenMed doctor before switching. Pharma companies list their medicines at DRAP prices.</p>
      <div className="auth-illustration"><Icon name="shield" size={56} /><div>
        <strong>Your password stays protected.</strong>
        <p>It is sent only to the GenMed server, where it is stored as a one-way bcrypt hash, never as plain text.</p>
      </div></div>
      <p className="fine-print">Doctor and Admin accounts are never created here. GenMed has one doctor who reviews every request, and pharma companies start working only after the admin approves them.</p>
    </aside>
    <div className="auth-card">
      <span className="eyebrow">{isCompany ? 'NEW PHARMA COMPANY' : 'NEW PATIENT'}</span>
      <h2>Create your account</h2>
      <p>Already registered? <Link to="/login">Log in</Link></p>
      <fieldset className="role-picker" disabled={submitting}>
        <legend>Account type</legend>
        <div className="role-picker-options">
          {ACCOUNT_TYPES.map(type => (
            <label key={type.value} className={`role-option ${accountType === type.value ? 'is-selected' : ''}`}>
              {/* Real radio inputs (keyboard + screen reader friendly), visually replaced by the card. */}
              <input className="sr-only" type="radio" name="accountType" value={type.value} checked={accountType === type.value} onChange={() => chooseType(type.value)} />
              <span className="role-option-icon"><Icon name={type.icon} size={20} /></span>
              <span className="role-option-text"><strong>{type.label}</strong><small>{type.hint}</small></span>
              <span className="role-option-check" aria-hidden="true"><Icon name="check" size={14} /></span>
            </label>
          ))}
        </div>
      </fieldset>
      {isCompany && !pendingMessage && <p className="role-picker-note"><Icon name="shield" size={15} /> Company accounts are activated after the GenMed admin verifies your DRAP licence.</p>}
      {pendingMessage ? (
        <div className="pending-card" role="status">
          <span className="pending-card-icon"><Icon name="check" size={22} /></span>
          <h3>Registration received</h3>
          <p><strong>{pendingMessage}</strong></p>
          <p>The GenMed admin will verify your DRAP licence. You can log in as soon as your company is approved.</p>
          <Link className="button secondary small" to="/login">Go to login</Link>
        </div>
      ) : (
        <form noValidate onSubmit={submit} key={accountType}>
          <fieldset disabled={submitting}>
            <legend className="sr-only">{isCompany ? 'Company details' : 'Account details'}</legend>
            {isCompany
              ? COMPANY_FIELDS.map(field)
              : [field({ name: 'name', label: 'Full name', autoComplete: 'name', max: 80 }),
                field({ name: 'email', label: 'Email address', type: 'email', autoComplete: 'email', max: 254 })]}
            <PasswordInput id="password" label="Password" newPassword error={errors.password} hint={PASSWORD_RULES}
              onChange={onPasswordChange} describedBy="password-strength" />
            <PasswordStrengthMeter id="password-strength" result={strength} unavailable={!helperLoaded} />
            <PasswordInput id="confirmPassword" label="Confirm password" newPassword error={errors.confirmPassword}
              hint="Type the same password again." onChange={() => setErrors(previous => ({ ...previous, confirmPassword: undefined }))} />
            <button type="submit" className="button full-width">{submitting ? 'Creating account…' : isCompany ? 'Register company' : 'Create account'} <Icon name="arrow" size={18} /></button>
          </fieldset>
          <div className="form-status" role="status" aria-live="polite">
            {errors.form && <p className="field-error">{errors.form}</p>}
          </div>
        </form>
      )}
      <p className="privacy-note"><Icon name="shield" size={16} /> {isCompany ? 'Only the GenMed admin sees your contact and licence details. Patients see your company name on your medicines.' : 'We collect only your name and email to run your account.'}</p>
    </div>
  </section>;
}
