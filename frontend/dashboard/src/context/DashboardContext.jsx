import { createContext, useContext } from "react";

// Who is signed in and how to move around the dashboard. Pages read this
// instead of receiving the same four props through every level.
const DashboardContext = createContext(null);

export const DashboardProvider = DashboardContext.Provider;

/** { user, isAdmin, canReview, selectSession(sessionId), navigate(pageId) } */
export function useDashboard() {
  const value = useContext(DashboardContext);
  if (!value) throw new Error("useDashboard must be used inside <DashboardProvider>");
  return value;
}
