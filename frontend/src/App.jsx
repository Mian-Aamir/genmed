import { useEffect, useRef } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import ProtectedRoute from './components/ProtectedRoute';
import Home from './pages/Home';
import Login from './pages/Login';
import Register from './pages/Register';
import Search from './pages/Search';
import NotFound from './pages/NotFound';
import Dashboard from './pages/Dashboard';
import PatientDashboard from './pages/PatientDashboard';
import DoctorDashboard from './pages/DoctorDashboard';
// Module 2 pages (RequestMedicine, TrackRequests) are kept in src/pages but no longer routed:
// patients now ask the doctor from Find medicine and see answers on one page.
import AskDoctor from './pages/AskDoctor';
import AdminDashboard from './pages/AdminDashboard';
import CompanyDashboard from './pages/CompanyDashboard';

export default function App() {
  const { pathname } = useLocation();
  const main = useRef(null);

  useEffect(() => {
    const titles = {
      '/': 'Medicine choices, made clearer',
      '/login': 'Your account',
      '/register': 'Create your account',
      '/search': 'Find medicine alternatives',
      '/dashboard': 'Your dashboard',
      '/patient': 'My doctor reviews',
      '/ask-doctor': 'Ask the doctor',
      '/doctor': 'Doctor dashboard',
      '/company': 'Pharma company dashboard',
      '/admin': 'Admin dashboard',
    };
    document.title = `${titles[pathname] || 'Page not found'} | GenMed`;
    main.current?.focus();
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <AuthProvider>
      <a className="skip-link" href="#main">Skip to content</a>
      <Navbar />
      <main id="main" ref={main} tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/dashboard" element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          } />
          <Route path="/patient" element={
            <ProtectedRoute role="patient">
              <PatientDashboard />
            </ProtectedRoute>
          } />
          <Route path="/doctor" element={
            <ProtectedRoute role="doctor">
              <DoctorDashboard />
            </ProtectedRoute>
          } />
          {/* Public: the one medicine search, usable without logging in. */}
          <Route path="/search" element={<Search />} />
          <Route path="/ask-doctor" element={
            <ProtectedRoute role="patient">
              <AskDoctor />
            </ProtectedRoute>
          } />
          <Route path="/company" element={
            <ProtectedRoute role="company">
              <CompanyDashboard />
            </ProtectedRoute>
          } />
          <Route path="/admin" element={
            <ProtectedRoute role="admin">
              <AdminDashboard />
            </ProtectedRoute>
          } />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <Footer />
    </AuthProvider>
  );
}
