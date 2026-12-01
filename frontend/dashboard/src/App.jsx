import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { api, setAuth, getToken } from "./api";
import { PRIMARY } from "./constants";
import { NAV_LABELS, pagesFor, isAdminRole, canReviewRole } from "./access";
import { DashboardProvider } from "./context/DashboardContext";
import ErrorBoundary from "./components/ErrorBoundary";
import { Spinner } from "./components/ui";
import Auth from "./Auth";

// One chunk per page: a developer who only opens Sessions never downloads Settings.
const PAGES = {
  overview: lazy(() => import("./pages/Overview")),
  sessions: lazy(() => import("./pages/Sessions")),
  review: lazy(() => import("./pages/ReviewQueue")),
  reports: lazy(() => import("./pages/Reports")),
  faceCompare: lazy(() => import("./pages/FaceCompare")),
  onboarding: lazy(() => import("./Onboarding")),
  settings: lazy(() => import("./pages/Settings")),
  webhooks: lazy(() => import("./pages/Webhooks"))
};
const SessionDetail = lazy(() => import("./components/SessionDetail"));

const loading = <div style={{ color: "#6B7280", fontSize: 14 }}><Spinner /> Loading…</div>;

function App() {
  const [user, setUser] = useState(null);
  const [view, setView] = useState("overview");
  const [selectedSession, setSelectedSession] = useState(null);
  // lazy initialisers: the stored token is read once, on mount, not on every render
  const [restoring, setRestoring] = useState(() => Boolean(getToken()));
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    if (!getToken()) return;
    let active = true;
    api("/v1/auth/me").then(u => { if (active) setUser(u); }).catch(e => {
      if (!active) return;
      if (e.status === 401 || e.status === 403) setAuth(null);
      else setAuthError(e.message);
    }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, []);

  const role = user?.role;
  const isAdmin = isAdminRole(role);
  useEffect(() => {
    if (!user || !isAdmin) return;
    let active = true;
    api("/v1/onboarding").then(d => { if (active && (!d.completedAt || !d.ready)) setView("onboarding"); }).catch(() => {});
    return () => { active = false; };
  }, [user, isAdmin]);

  const navigate = useCallback((page) => { setView(page); setSelectedSession(null); }, []);
  // stable identity: the panel's outside-click listener is not re-attached on every render of App
  const closeSession = useCallback(() => setSelectedSession(null), []);
  // Memoised so that pages reading the context re-render only when one of these values changes.
  const dashboard = useMemo(
    () => ({ user, isAdmin, canReview: canReviewRole(role), selectSession: setSelectedSession, navigate }),
    [user, isAdmin, role, navigate]
  );

  if (restoring) return <p role="status" style={{ padding: 32 }}>Restoring your workspace…</p>;
  if (authError) {
    return (
      <div className="vp-setup" style={{ padding: 32 }}>
        <p role="alert">{authError}</p>
        <button onClick={() => window.location.reload()}>Retry connection</button>
        <button onClick={() => { setAuth(null); setAuthError(""); }}>Sign in again</button>
      </div>
    );
  }
  if (!user) return <Auth onLogin={u => { setView("overview"); setSelectedSession(null); setUser(u); }} />;

  const pages = pagesFor(role);
  // derived, not stored: a view the role cannot open (stale after a role change) falls back to the first page
  const current = pages.includes(view) ? view : pages[0];
  const Page = PAGES[current];

  return (
    <DashboardProvider value={dashboard}>
      <div className="vp-dashboard-shell" style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, -apple-system, sans-serif" }}>
        <nav className="vp-dashboard-nav" aria-label="Dashboard" style={{ width: 200, background: "#111827", color: "#D1D5DB", padding: 16, flexShrink: 0 }}>
          <h3 style={{ color: "#fff", margin: "0 0 20px", fontSize: 16 }}>Verix</h3>
          {pages.map((page) => (
            <button key={page} type="button" aria-current={current === page ? "page" : undefined}
              onClick={() => navigate(page)}
              style={{
                padding: "8px 10px", border: 0, borderRadius: 6, marginBottom: 4, cursor: "pointer",
                background: current === page ? PRIMARY : "transparent",
                color: current === page ? "#fff" : "#D1D5DB"
              }}>
              {NAV_LABELS[page]}
            </button>
          ))}
          <div style={{ marginTop: 32, fontSize: 12 }}>
            {user.email}<br />
            <span style={{ color: "#9CA3AF" }}>{user.role}</span><br />
            <button onClick={() => { setAuth(null); setSelectedSession(null); setUser(null); }}
              style={{ marginTop: 8, background: "none", border: "1px solid #4B5563", color: "#D1D5DB", borderRadius: 4, padding: "4px 8px" }}>
              Sign out
            </button>
          </div>
        </nav>

        <main style={{ flex: 1, minWidth: 0, padding: 24, maxWidth: 1200, overflowY: "auto" }}>
          {/* key: leaving a crashed page clears its error; Suspense shows the fallback while a page chunk loads */}
          <ErrorBoundary key={current}>
            <Suspense fallback={loading}>
              <Page />
            </Suspense>
          </ErrorBoundary>
        </main>

        {selectedSession && (
          <ErrorBoundary key={selectedSession}>
            <Suspense fallback={null}>
              {/* key: a different session starts with fresh panel state */}
              <SessionDetail key={selectedSession} sessionId={selectedSession} onClose={closeSession} />
            </Suspense>
          </ErrorBoundary>
        )}
      </div>
    </DashboardProvider>
  );
}

export default App;
