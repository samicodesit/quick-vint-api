export const HOMEPAGE_EXPERIMENT = {
  mobileOnly: true,
  id: "mobile-entry-v1",
  key: "autolister.home-entry.v1",
  start: Date.parse("2026-10-12T00:00:00Z"),
  enrollmentEnd: Date.parse("2026-11-02T00:00:00Z"),
  end: Date.parse("2026-11-09T00:00:00Z"),
};
type Experiment = Omit<typeof HOMEPAGE_EXPERIMENT, "end" | "enrollmentEnd"> & {
  end: number | null;
  enrollmentEnd: number | null;
  includeGoogleBlogEntry?: boolean;
};
export const LANDING_REDESIGN: Experiment = {
  id: "landing-redesign-v1",
  key: "autolister.landing-redesign.v1",
  mobileOnly: false,
  includeGoogleBlogEntry: true,
  // First production deployment with enrollment enabled, before the alias switched.
  start: Date.parse("2026-12-08T07:05:31.956Z"),
  enrollmentEnd: null,
  end: null,
};

/** Self-contained so Astro can inline this tiny function before the first paint. */
export function bootstrapHomepageExperiment(
  w: Window & typeof globalThis,
  config: Experiment = HOMEPAGE_EXPERIMENT,
): void {
  try {
    const now = w.Date.now();
    const path = w.location.pathname;
    const onHome = /^\/(?:fr\/?|de\/?|nl\/?|pl\/?|es\/?|it\/?|pt\/?)?$/.test(
      path,
    );
    const onBlog =
      config.includeGoogleBlogEntry &&
      /^\/(?:fr\/|de\/|nl\/)?blog(?:\/|$)/.test(path);
    if (
      now < config.start ||
      now >= (config.end ?? Infinity) ||
      (!onHome && !onBlog)
    )
      return;
    const storage = w.localStorage;
    let assignment;
    try {
      assignment = JSON.parse(storage.getItem(config.key) || "null");
    } catch {
      /* Corrupt storage falls back to a fresh assignment. */
    }
    if (
      !(
        assignment?.id === config.id &&
        ["a", "b"].includes(assignment.variant) &&
        Number.isFinite(assignment.enrolledAt) &&
        assignment.enrolledAt >= config.start &&
        assignment.enrolledAt < (config.enrollmentEnd ?? Infinity) &&
        assignment.enrolledAt <= now
      )
    )
      assignment = null;
    if (!assignment) {
      if (
        (config.mobileOnly && !w.matchMedia("(max-width: 767px)").matches) ||
        now >= (config.enrollmentEnd ?? Infinity)
      )
        return;
      if (onBlog) {
        const referrer = new URL(w.document.referrer);
        if (
          referrer.protocol !== "https:" ||
          !/^(?:www\.)?google\.(?:[a-z]{2,3}|(?:co|com)\.[a-z]{2})$/.test(
            referrer.hostname,
          )
        )
          return;
      }
      assignment = {
        id: config.id,
        variant:
          w.crypto.getRandomValues(new w.Uint32Array(1))[0] & 1 ? "b" : "a",
        enrolledAt: now,
        ...(onBlog ? { entry: "blog" } : {}),
      };
      storage.setItem(config.key, JSON.stringify(assignment));
    }
    w.document.documentElement.dataset[
      onBlog
        ? "blogRedesign"
        : config.mobileOnly
          ? "homeEntryVariant"
          : "homeRedesign"
    ] = assignment.variant;
  } catch {
    /* Control stays visible when storage or crypto is unavailable. */
  }
}

export function readHomepageAssignment(
  storage?: Pick<Storage, "getItem">,
  now = Date.now(),
  config: Experiment = HOMEPAGE_EXPERIMENT,
): { variant: "a" | "b"; entry?: "blog" } | null {
  try {
    if (now < config.start || now >= (config.end ?? Infinity)) return null;
    const value = JSON.parse(
      (storage || window.localStorage).getItem(config.key) || "null",
    );
    return value?.id === config.id &&
      ["a", "b"].includes(value.variant) &&
      Number.isFinite(value.enrolledAt) &&
      value.enrolledAt >= config.start &&
      value.enrolledAt < (config.enrollmentEnd ?? Infinity) &&
      value.enrolledAt <= now
      ? {
          variant: value.variant,
          ...(value.entry === "blog" ? { entry: "blog" } : {}),
        }
      : null;
  } catch {
    return null;
  }
}
