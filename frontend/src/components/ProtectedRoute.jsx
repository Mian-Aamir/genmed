import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import AccessDenied from '../pages/AccessDenied';
import { ROLES } from '../data/roles';

export default function ProtectedRoute({ children, role }) {
  const { user, ready } = useAuth();
  const location = useLocation();
  // After a page refresh the session is restored from the server first; wait for that instead of
  // sending a signed-in user to the login page.
  if (!ready) return <p className="container route-loading" role="status">Loading your session…</p>;
  // SECURITY: This is only a UI-level guard. Real access control is enforced by the backend
  // (requireRole / requireApprovedPharmacy on every endpoint).
  // The page the visitor wanted is remembered, so they come back to it after logging in.
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  // SECURITY: Fail closed for unknown roles and check every protected route, including direct URLs.
  if (!ROLES.includes(user.role) || (role && user.role !== role)) return <AccessDenied />;
  return children;
}
