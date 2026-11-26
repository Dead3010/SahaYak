import * as Sentry from '@sentry/react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthContext, useAuthProvider, useAuth } from './hooks/useAuth';
import Layout from './components/Layout';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Leads from './pages/Leads';
import Reports from './pages/Reports';
import TicketDetail from './pages/TicketDetail';
import Users from './pages/Users';
import Teams from './pages/Teams';
import KnowledgeBase from './pages/KnowledgeBase';
import Meetings from './pages/Meetings';
import MeetingDetail from './pages/MeetingDetail';
import EmailSetup from './pages/EmailSetup';
import Forbidden from './pages/Forbidden';

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: '#f8fafc' }}>
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 rounded-full border-[2.5px] border-t-transparent animate-spin" style={{ borderColor: '#1e3a8a', borderTopColor: 'transparent' }} />
          <p className="text-xs font-medium tracking-wide" style={{ color: '#94a3b8' }}>Loading…</p>
        </div>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== 'ADMIN') return <Forbidden />;
  return <>{children}</>;
}

export default function App() {
  const auth = useAuthProvider();

  return (
    <Sentry.ErrorBoundary
      fallback={({ error }) => (
        <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6">
          <p className="text-sm text-slate-500">Something went wrong. Our team has been notified.</p>
          {import.meta.env.DEV && (
            <pre className="max-w-3xl w-full overflow-auto text-left text-xs rounded-lg p-4"
                 style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
              {error instanceof Error ? (error.stack || error.message) : String(error)}
            </pre>
          )}
        </div>
      )}
    >
    <AuthContext.Provider value={auth}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route
            element={
              <RequireAuth>
                <Layout />
              </RequireAuth>
            }
          >
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/leads" element={<Leads />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/tickets/:id" element={<TicketDetail />} />
            <Route path="/meetings/:id" element={<MeetingDetail />} />
            <Route
              path="/users"
              element={
                <RequireAdmin>
                  <Users />
                </RequireAdmin>
              }
            />
            <Route
              path="/teams"
              element={
                <RequireAdmin>
                  <Teams />
                </RequireAdmin>
              }
            />
            <Route
              path="/knowledge-base"
              element={
                <RequireAdmin>
                  <KnowledgeBase />
                </RequireAdmin>
              }
            />
            <Route
              path="/meetings"
              element={
                <RequireAdmin>
                  <Meetings />
                </RequireAdmin>
              }
            />
            <Route
              path="/email-setup"
              element={
                <RequireAdmin>
                  <EmailSetup />
                </RequireAdmin>
              }
            />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthContext.Provider>
    </Sentry.ErrorBoundary>
  );
}
