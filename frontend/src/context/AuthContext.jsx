import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../services/api';
import { LOGGED_OUT_MESSAGE, SESSION_EXPIRED_MESSAGE } from '../services/reviewHelpers';

const AuthContext = createContext(null);

// Activity 5 Task 4: keys that look like credentials, sessions or GenMed data.
const SENSITIVE_KEY = /pass(word)?|pwd|token|secret|session|auth|credential|api[-_]?key|private|genmed/i;

function clearSensitiveBrowserStorage() {
  // SECURITY: GenMed never writes passwords, tokens or sessions to browser storage. This removes
  // anything sensitive left by an older build, a test or an extension. sessionStorage is
  // tab-scoped temporary state, so all of it is cleared. Storage access can throw (blocked
  // site data, privacy mode), and that must never break logout.
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (SENSITIVE_KEY.test(key)) window.localStorage.removeItem(key);
    }
  } catch { /* storage unavailable: nothing to clear */ }
  try {
    window.sessionStorage.clear();
  } catch { /* storage unavailable: nothing to clear */ }
}

const emptySession = { user: null, requests: [] };
// Custom header required by the server's cookie endpoints (a cross-site page cannot send it).
const CLIENT_HEADERS = Object.freeze({ 'X-GenMed-Client': 'web' });

export function AuthProvider({ children }) {
  // Activity 6: authentication is done by the backend (bcrypt + signed JWT).
  // SECURITY: The JWT used for API calls lives only in React memory (this ref). JavaScript never
  // writes it to localStorage, sessionStorage or a cookie. To survive a page refresh, the SERVER
  // also sets an HttpOnly cookie that JavaScript cannot read; on start-up we ask the server to
  // restore the session from it (POST /api/auth/session). See backend/src/session.js.
  const token = useRef(null);
  const userRole = useRef(null);
  const [session, setSession] = useState(emptySession);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [remaining, setRemaining] = useState(0);
  // Activity 5 Task 4: changing this key remounts the whole UI below the provider.
  const [uiSession, setUiSession] = useState(0);
  // Short message for the login page after logout or an expired/invalid token. It lives above
  // the remounted UI so it survives endSession(). Plain text only, rendered with React escaping.
  const [notice, setNotice] = useState('');
  // False until the start-up session check has finished, so protected pages wait instead of
  // sending a signed-in user to the login page on refresh.
  const [ready, setReady] = useState(false);

  useEffect(() => { clearSensitiveBrowserStorage(); }, []);
  useEffect(() => {
    const tick = () => setRemaining(Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);

  const endSession = useCallback((message = '') => {
    token.current = null;
    userRole.current = null;
    // Ask the server to delete the HttpOnly session cookie (JavaScript cannot touch it).
    apiRequest('/auth/logout', { method: 'POST', headers: CLIENT_HEADERS });
    setNotice(message);
    // SECURITY: Remove sensitive browser storage and discard ALL temporary UI state of the previous
    // user (form drafts, notes, search filters, open details, selected files, password feedback).
    clearSensitiveBrowserStorage();
    setSession(emptySession);
    setUiSession(previous => previous + 1);
  }, []);

  /** Authenticated API call. A 401 means the token is missing, invalid or expired: log out. */
  const api = useCallback(async (path, options = {}) => {
    const result = await apiRequest(path, { ...options, token: token.current });
    // The protected route then redirects to /login, where the notice explains why.
    if (result.status === 401 && token.current) endSession(SESSION_EXPIRED_MESSAGE);
    return result;
  }, [endSession]);

  // Module 1: the patient/doctor review queue shown on the dashboards.
  const loadReviews = useCallback(async () => {
    // Only patients and doctors have review requests; other roles skip the call.
    if (!['patient', 'doctor'].includes(userRole.current)) return { ok: true, status: 200, data: { requests: [] } };
    const result = await api('/reviews');
    if (result.ok) setSession(previous => (previous.user ? { ...previous, requests: result.data.requests } : previous));
    return result;
  }, [api]);

  const applySession = useCallback((data) => {
    token.current = data.token;
    userRole.current = data.user.role;
    setSession({ user: data.user, requests: [] });
    loadReviews();
  }, [loadReviews]);

  function startSession(data) {
    setNotice('');
    applySession(data);
  }

  // Page refresh: restore the signed-in user from the HttpOnly cookie, then show the page the
  // user was on. Each page loads its data from the server again, so it shows the latest updates.
  useEffect(() => {
    let active = true;
    apiRequest('/auth/session', { method: 'POST', headers: CLIENT_HEADERS }).then(result => {
      if (!active) return;
      if (result.ok && result.data?.token && result.data?.user) applySession(result.data);
      setReady(true);
    });
    return () => { active = false; };
  }, [applySession]);

  async function login(email, password) {
    if (token.current) return { ok: false, message: 'Log out before switching accounts.' };
    const result = await apiRequest('/auth/login', { method: 'POST', body: { email, password } });
    if (result.status === 429) setLockedUntil(Date.now() + (result.retryAfter || 30) * 1000);
    // A company that is pending/rejected/suspended gets 403 with accountStatus (+ reason).
    if (!result.ok) {
      return { ok: false, message: result.message || 'Invalid email or password.', accountStatus: result.data?.accountStatus, reason: result.data?.reason };
    }
    startSession(result.data);
    return { ok: true };
  }

  // POST /api/auth/register/company: creates a PENDING pharma company. No token is issued; the
  // company can log in only after the admin approves it.
  async function registerCompany(fields) {
    if (token.current) return { ok: false, message: 'Log out before creating another account.' };
    const result = await apiRequest('/auth/register/company', { method: 'POST', body: fields });
    return { ok: result.ok, message: result.message, errors: result.data?.errors };
  }

  // POST /api/auth/register: creates a patient account and signs the new user in.
  async function register(name, email, password) {
    if (token.current) return { ok: false, message: 'Log out before creating another account.' };
    const result = await apiRequest('/auth/register', { method: 'POST', body: { name, email, password } });
    if (!result.ok) return { ok: false, message: result.message, errors: result.data?.errors };
    startSession(result.data);
    return { ok: true };
  }

  function logout() {
    // Stateless JWT: discarding it on the client ends the session. It also expires after 1 hour.
    endSession();
    setNotice(LOGGED_OUT_MESSAGE);
  }

  // Module 1: DELETE /api/reviews/:id. The server allows only the owner, only while pending.
  async function cancelReview(id) {
    const result = await api(`/reviews/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (result.ok || result.status === 404 || result.status === 409) await loadReviews();
    return { ok: result.ok, message: result.message };
  }

  // "Ask the doctor": POST /api/reviews. The server sets the patient from the JWT.
  async function requestReview(medicineId, note = '', originalMedicineId = null) {
    const body = { medicineId, note, ...(originalMedicineId ? { originalMedicineId } : {}) };
    const result = await api('/reviews', { method: 'POST', body });
    if (result.ok) await loadReviews();
    return { ok: result.ok, message: result.message, errors: result.data?.errors };
  }

  async function decideReview(id, decision, note) {
    const result = await api(`/reviews/${encodeURIComponent(id)}`, { method: 'PATCH', body: { decision, note } });
    if (result.ok) await loadReviews();
    return { ok: result.ok, message: result.message, errors: result.data?.errors };
  }

  return <AuthContext.Provider value={{ ...session, login, register, logout, remaining, isLocked: () => remaining > 0,
    api, loadReviews, requestReview, decideReview, cancelReview, notice, registerCompany, ready }}>
    <Fragment key={uiSession}>{children}</Fragment>
  </AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() { return useContext(AuthContext); }
