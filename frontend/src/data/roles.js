// Where each role lands after logging in. Roles come from the server (JWT + database),
// never from the browser.
export const ROLES = Object.freeze(['patient', 'doctor', 'company', 'admin']);
export const ROLE_LABELS = Object.freeze({ patient: 'Patient', doctor: 'Doctor', company: 'Pharma company', admin: 'Admin' });

const HOME = Object.freeze({ patient: '/patient', doctor: '/doctor', company: '/company', admin: '/admin' });

export function dashboardPath(role) {
  return Object.hasOwn(HOME, role) ? HOME[role] : '/login';
}
