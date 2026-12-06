// The review build renders B directly and never enrolls review traffic.
export const reviewHomepage =
  process.env.VERCEL_ENV === "preview" &&
  import.meta.env.PUBLIC_HOME_REDESIGN_TEST === "preview";
export const includeHomepageRedesign =
  reviewHomepage || import.meta.env.PUBLIC_HOME_REDESIGN_TEST === "1";
