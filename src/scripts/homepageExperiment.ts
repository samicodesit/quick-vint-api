// Retained only for historical reporting. New visits have no experiment assignment.
export const HOMEPAGE_EXPERIMENT = {
  mobileOnly: true,
  id: "mobile-entry-v1",
  start: Date.parse("2026-10-12T00:00:00Z"),
  enrollmentEnd: Date.parse("2026-11-02T00:00:00Z"),
  end: Date.parse("2026-11-09T00:00:00Z"),
};
export const LANDING_REDESIGN = {
  id: "landing-redesign-v1",
  mobileOnly: false,
  // First production deployment with enrollment enabled, before the alias switched.
  start: Date.parse("2026-12-08T07:05:31.956Z"),
  // Freeze analysis at the decision snapshot. Do not mix in new pricing traffic.
  enrollmentEnd: Date.parse("2026-12-22T00:32:35.562Z"),
  end: Date.parse("2026-12-29T00:32:35.562Z"),
};
