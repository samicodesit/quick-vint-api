const WEEK = 7 * 86_400_000;
const ARTICLE_PATH = /^\/(?:de\/|fr\/|nl\/)?blog\/[a-z0-9-]+$/;

type Activity = {
  user_id?: string;
  endpoint: string;
  created_at: string;
  full_request_body?: {
    source?: string;
    page?: string;
    occurredAt?: string;
    automatedTraffic?: boolean;
    context?: { analyticsClientId?: string };
    client?: string;
    analyticsClientId?: string;
    generationCommitted?: boolean;
    generationStartedAt?: string;
    requestId?: string;
  };
};

/** Match only server-committed first drafts from newly created accounts. */
export function buildBlogDraftStats(
  activity: Activity[],
  profiles: ReadonlyMap<string, { created_at?: string }>,
  start: number,
  end: number,
) {
  const clicks = new Map<string, { path: string; time: number }[]>();
  const articles = new Map<
    string,
    { browsers: Set<string>; firstDrafts: number }
  >();
  const firstDrafts = new Map<
    string,
    { browser?: string; client: string; time: number }
  >();

  for (const row of activity) {
    const body = row.full_request_body;
    if (!body) continue;
    if (
      row.endpoint === "/event/web_app_click" &&
      body.source === "website" &&
      body.automatedTraffic !== true
    ) {
      const browser = body.context?.analyticsClientId;
      const time = Date.parse(body.occurredAt || row.created_at);
      if (
        typeof browser !== "string" ||
        !browser ||
        !Number.isFinite(time) ||
        time < start ||
        time > end
      )
        continue;
      const path =
        typeof body.page === "string" ? body.page.replace(/\/$/, "") : "";
      const browserClicks = clicks.get(browser) ?? [];
      browserClicks.push({ path, time });
      clicks.set(browser, browserClicks);
      if (ARTICLE_PATH.test(path)) {
        const article = articles.get(path) ?? {
          browsers: new Set<string>(),
          firstDrafts: 0,
        };
        article.browsers.add(browser);
        articles.set(path, article);
      }
    }

    if (
      !row.user_id ||
      !["/api/generate", "/api/generation-result"].includes(row.endpoint) ||
      (body.client !== "mobile_web" && body.client !== "extension") ||
      body.generationCommitted !== true ||
      !body.requestId
    )
      continue;
    const time = Date.parse(body.generationStartedAt || row.created_at);
    if (
      !Number.isFinite(time) ||
      time < start ||
      time > end ||
      time >= (firstDrafts.get(row.user_id)?.time ?? Infinity)
    )
      continue;
    firstDrafts.set(row.user_id, {
      browser: body.analyticsClientId,
      client: body.client,
      time,
    });
  }

  for (const browserClicks of clicks.values())
    browserClicks.sort((a, b) => b.time - a.time);

  for (const [user, draft] of firstDrafts) {
    if (draft.client !== "mobile_web" || !draft.browser) continue;
    const signup = Date.parse(profiles.get(user)?.created_at || "");
    if (!Number.isFinite(signup) || signup > draft.time) continue;
    const click = clicks.get(draft.browser)?.find(({ time }) => time <= signup);
    if (!click || draft.time - click.time > WEEK) continue;
    const article = articles.get(click.path);
    if (article) article.firstDrafts++;
  }

  return [...articles]
    .map(([path, article]) => ({
      path,
      clickedBrowsers: article.browsers.size,
      firstDrafts: article.firstDrafts,
    }))
    .sort(
      (a, b) =>
        b.firstDrafts - a.firstDrafts || b.clickedBrowsers - a.clickedBrowsers,
    );
}
