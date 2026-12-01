// Which pages a role may open, in navigation order. Plain data and a pure
// function, so the rule is tested without rendering anything.

export const NAV_LABELS = {
  overview: "Overview", sessions: "Sessions", review: "Manual Review",
  reports: "Reports", faceCompare: "Face Compare", onboarding: "Get started", settings: "Settings", webhooks: "Webhooks"
};

const ADMINS = ["tenant_admin", "super_admin"];
const REVIEWERS = ["super_admin", "tenant_admin", "compliance_reviewer"];

export const isAdminRole = (role) => ADMINS.includes(role);
export const canReviewRole = (role) => REVIEWERS.includes(role);

/** Page ids for a role. The server enforces the same rules; this only decides what the menu shows. */
export function pagesFor(role) {
  return [
    "overview",
    "sessions",
    ...(canReviewRole(role) ? ["review"] : []),
    ...(role !== "developer" ? ["reports", "faceCompare"] : []),
    ...(isAdminRole(role) ? ["onboarding", "settings"] : []),
    "webhooks"
  ];
}
