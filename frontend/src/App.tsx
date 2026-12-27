import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ParlayProvider } from './context/ParlayContext';
import { BetsProvider } from './context/BetsContext';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { Dashboard } from './pages/Dashboard';
import { FrontPage } from './pages/FrontPage';
import { VerifyMagicLink } from './pages/VerifyMagicLink';
import { VerifyEmail } from './pages/VerifyEmail';
import { ForgotPassword } from './pages/ForgotPassword';
import { ResetPassword } from './pages/ResetPassword';
import { BetManagement } from './pages/admin/BetManagement';
import { Settings } from './pages/Settings';
import { Leaderboards } from './pages/Leaderboards';
import { returnTo } from './utils/returnTo';
import { NotFound } from './pages/NotFound';

/** `visitors` is shown to people who are not signed in; without it they go to the sign-in page. */
function PrivateRoute({ children, visitors }: { children: React.ReactNode; visitors?: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="text-center">
          <div className="text-4xl mb-4">🎮</div>
          <p className="text-slate-400">Loading...</p>
        </div>
      </div>
    );
  }

  return user ? <>{children}</> : visitors ? <>{visitors}</> : <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="text-center">
          <div className="text-4xl mb-4">🎮</div>
          <p className="text-slate-400">Loading...</p>
        </div>
      </div>
    );
  }

  return !user ? <>{children}</> : <Navigate to={returnTo(location)} replace />;
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ParlayProvider>
          <BetsProvider>
            <Routes>
          {/* The dashboard for players, the front page for visitors */}
          <Route
            path="/"
            element={
              <PrivateRoute visitors={<FrontPage />}>
                <Dashboard />
              </PrivateRoute>
            }
          />
          
          {/* Admin Routes */}
          <Route
            path="/admin/picks"
            element={
              <PrivateRoute>
                <BetManagement />
              </PrivateRoute>
            }
          />

          <Route path="/admin/bets" element={<Navigate to="/admin/picks" replace />} />

          {/* Settings Route */}
          <Route
            path="/settings"
            element={
              <PrivateRoute>
                <Settings />
              </PrivateRoute>
            }
          />

          {/* Open to everyone, signed in or not */}
          <Route path="/leaderboards" element={<Leaderboards />} />

          {/* Public Routes */}
          <Route
            path="/login"
            element={
              <PublicRoute>
                <Login />
              </PublicRoute>
            }
          />
          <Route
            path="/register"
            element={
              <PublicRoute>
                <Register />
              </PublicRoute>
            }
          />
          <Route path="/auth/verify" element={<VerifyMagicLink />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          
          {/* 404 Catch-all */}
          <Route path="*" element={<NotFound />} />
            </Routes>
          </BetsProvider>
        </ParlayProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;

